// A PDF page drawn where boxes can sit on it, and the words on it. pdf.js comes from its public CDN at a fixed version.
import type { Json } from '@norbital-ai/fuselage';
import { Effect, Schema, Stream } from 'effect';
import * as Predicate from 'effect/Predicate';
import type { Place } from '../../../lib/reading.js';
import type { Box } from './places.js';

const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build';

type Transform = readonly number[];
interface Viewport {
	readonly width: number;
	readonly height: number;
	readonly transform: Transform;
}
interface PdfPage {
	getViewport(options: { readonly scale: number }): Viewport;
	render(options: {
		readonly canvasContext: CanvasRenderingContext2D;
		readonly viewport: Viewport;
	}): { readonly promise: Promise<void>; cancel(): void };
	getTextContent(): Promise<{
		readonly items: readonly object[];
		readonly styles: { readonly [font: string]: { readonly fontFamily: string } };
	}>;
}
export interface Pdf {
	readonly numPages: number;
	getPage(number: number): Promise<PdfPage>;
	destroy(): Promise<void>;
}
interface PdfJs {
	readonly GlobalWorkerOptions: { workerSrc: string };
	getDocument(source: { readonly data: Uint8Array }): { readonly promise: Promise<Pdf> };
}
const isPdfJs = (value: unknown): value is PdfJs =>
	Predicate.hasProperty(value, 'GlobalWorkerOptions') &&
	Predicate.isFunction(value.GlobalWorkerOptions) &&
	Predicate.hasProperty(value, 'getDocument') &&
	Predicate.isFunction(value.getDocument);

export class PdfFailed extends Schema.TaggedError<PdfFailed>()('PdfFailed', {
	message: Schema.String
}) {}
const attempt = <A>(run: () => Promise<A>) =>
	Effect.tryPromise({
		try: run,
		catch: (cause) =>
			new PdfFailed({ message: cause instanceof Error ? cause.message : String(cause) })
	});

const pdfjs = attempt(async () => {
	const url: string = `${PDFJS}/pdf.min.mjs`;
	const loaded: unknown = await import(/* @vite-ignore */ url);
	return loaded;
}).pipe(
	Effect.flatMap((loaded) => {
		if (!isPdfJs(loaded)) return new PdfFailed({ message: 'pdf.js did not load.' });
		loaded.GlobalWorkerOptions.workerSrc = `${PDFJS}/pdf.worker.min.mjs`;
		return Effect.succeed(loaded);
	})
);

/** The PDF in `bytes`, open for as long as the stream is read. */
export const pdfStream = <E>(bytes: Effect.Effect<Uint8Array, E>) =>
	Stream.fromEffect(
		Effect.acquireRelease(
			Effect.all([pdfjs, bytes], { concurrency: 2 }).pipe(
				Effect.flatMap(([library, data]) => attempt(() => library.getDocument({ data }).promise))
			),
			(pdf) =>
				attempt(() => pdf.destroy()).pipe(
					Effect.catch((error) => Effect.logWarning('A PDF did not close.', error))
				)
		)
	).pipe(Stream.concat(Stream.never), Stream.scoped);

const Item = Schema.Struct({
	str: Schema.String,
	fontName: Schema.String,
	transform: Schema.Array(Schema.Number),
	width: Schema.Number
});
const isItem = Schema.is(Item);
/** Words printed together; `edges` is where each letter begins and the last one ends, as fractions of the box. */
export type Word = { readonly text: string; readonly box: Box; readonly edges: readonly number[] };

/** `a` applied after `b`, as PDF matrices are. */
const times = (a: Transform, b: Transform) => {
	const [a0 = 1, a1 = 0, a2 = 0, a3 = 1, a4 = 0, a5 = 0] = a;
	const [b0 = 1, b1 = 0, b2 = 0, b3 = 1, b4 = 0, b5 = 0] = b;
	return {
		height: Math.hypot(a0 * b2 + a2 * b3, a1 * b2 + a3 * b3),
		x: a0 * b4 + a2 * b5 + a4,
		y: a1 * b4 + a3 * b5 + a5,
		along: [a0 * b0 + a2 * b1, a1 * b0 + a3 * b1] as const
	};
};

/** Draws one page on `canvas`, `width` CSS pixels wide, and answers the words on it. */
export const drawPage = (pdf: Pdf, number: number, canvas: HTMLCanvasElement, width: number) =>
	Effect.gen(function* () {
		const page = yield* attempt(() => pdf.getPage(number));
		const whole = page.getViewport({ scale: 1 });
		const scale = (width / whole.width) * Math.min(window.devicePixelRatio || 1, 2);
		const viewport = page.getViewport({ scale });
		// drawn aside, then copied over: a page being redrawn never blanks the one shown
		const sheet = document.createElement('canvas');
		sheet.width = Math.round(viewport.width);
		sheet.height = Math.round(viewport.height);
		const context = sheet.getContext('2d');
		if (context === null) return yield* new PdfFailed({ message: 'This browser cannot draw.' });
		const drawing = page.render({ canvasContext: context, viewport });
		yield* attempt(() => drawing.promise).pipe(
			Effect.onInterrupt(() => Effect.sync(() => drawing.cancel()))
		);
		canvas.width = sheet.width;
		canvas.height = sheet.height;
		canvas.getContext('2d')?.drawImage(sheet, 0, 0);
		const content = yield* attempt(() => page.getTextContent());
		return content.items.filter(isItem).flatMap((item): Word[] => {
			if (item.str.trim() === '') return [];
			const at = times(whole.transform, item.transform);
			context.font = `100px "${item.fontName}", ${content.styles[item.fontName]?.fontFamily ?? 'sans-serif'}`;
			const reach = (length: number) => context.measureText(item.str.slice(0, length)).width;
			const full = reach(item.str.length) || 1;
			return [
				{
					text: item.str,
					edges: Array.from({ length: item.str.length + 1 }, (_, length) => reach(length) / full),
					box: {
						x: at.x / whole.width,
						y: (at.y - at.height) / whole.height,
						w: item.width / whole.width,
						h: (at.height * 1.2) / whole.height
					}
				}
			];
		});
	});

const letter = /[\p{L}\p{N}]/u;
/** The letters of `words`, each with the run of print it is in and whether it begins a word. */
const lettersOf = (words: readonly Word[]) =>
	words.flatMap((word) =>
		[...word.text.matchAll(/\S+/g)].flatMap((run) =>
			[...run[0]].flatMap((character, offset) =>
				letter.test(character)
					? [
							{
								character: character.toLowerCase(),
								begins: !letter.test(run[0][offset - 1] ?? ''),
								word,
								run,
								at: run.index + offset
							}
						]
					: []
			)
		)
	);
const bare = (text: string) =>
	[...text]
		.filter((character) => letter.test(character))
		.join('')
		.toLowerCase();
/** Whether `printed` is `value` and nothing else. */
const says = (printed: string, value: Json) =>
	typeof value === 'number'
		? /\d/.test(printed) && Number(printed.replace(/[^\d.-]/g, '')) === value
		: typeof value === 'string' && bare(printed) === bare(value);

/** The box around `quote` among the page's words, or around `value` where the quote holds it once. */
export function boxOf(words: readonly Word[], quote: string, value: Json = null): Box | null {
	const wanted = bare(quote);
	if (wanted === '') return null;
	const letters = lettersOf(words);
	const page = letters.map(({ character }) => character).join('');
	const found: number[] = [];
	for (let from = page.indexOf(wanted); from >= 0; from = page.indexOf(wanted, from + 1))
		found.push(from);
	const whole = (from: number) =>
		letters[from]?.begins === true && letters[from + wanted.length]?.begins !== false;
	const from = found.find(whole) ?? found[0];
	if (from === undefined) return null;
	const quoted = letters.slice(from, from + wanted.length);
	const own = [...Map.groupBy(quoted, ({ run }) => run)].filter(([run]) => says(run[0], value));
	const held = own.length === 1 && own[0] !== undefined ? own[0][1] : quoted;
	const left = Math.min(
		...held.map(({ word, at }) => word.box.x + word.box.w * (word.edges[at] ?? 0))
	);
	const right = Math.max(
		...held.map(({ word, at }) => word.box.x + word.box.w * (word.edges[at + 1] ?? 1))
	);
	const top = Math.min(...held.map(({ word }) => word.box.y));
	const bottom = Math.max(...held.map(({ word }) => word.box.y + word.box.h));
	return { x: left, y: top, w: right - left, h: bottom - top };
}

/**
 * Where a place is on its page: as a person marked it, else where the page's own words hold its quote, else, on a page
 * with no such words (a scan), as the reader saw it.
 */
export const placed = (
	{ by, box, quote }: Pick<Place, 'by' | 'box' | 'quote'>,
	words: readonly Word[],
	value?: Json
): Box | null =>
	(by === 'person' ? box : undefined) ?? (quote ? boxOf(words, quote, value) : null) ?? box ?? null;
