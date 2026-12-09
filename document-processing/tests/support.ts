import { fileURLToPath } from 'node:url';
import { Effect, Layer, Schema, Stream } from 'effect';
import { id_of, type Id, type Json, type ModelName } from '@norbital-ai/fuselage';
import { Ai, Convert, Port, type AiRequest, type AiResponse } from '@norbital-ai/fuselage/engine';
import type { FacilityFailure } from '@norbital-ai/fuselage/errors';
import {
	respond_system_1,
	type Caller,
	type Kit,
	type NativeActAnswer
} from '@norbital-ai/fuselage-cli/test';

export const root = fileURLToPath(new URL('..', import.meta.url));
const typeId = Schema.decodeUnknownSync(id_of('document_types'));
/** The published type of the test pack, and its draft. */
export const CLAIM = typeId('019c0005-0001-7000-8000-00000000000a');
export const UNFINISHED = typeId('019c0005-0001-7000-8000-00000000000b');

export const response = (content: Json, tool_calls: AiResponse['tool_calls'] = []) => ({
	_tag: 'Response' as const,
	response: {
		content,
		tool_calls,
		finish: tool_calls.length === 0 ? ('stop' as const) : ('tool' as const),
		usage: { input: 1, output: 1 }
	}
});

/** The reader, answering what the test last told it to, and the requests it got. */
export const reader = () => {
	const asked: AiRequest[] = [];
	let next: () => Stream.Stream<ReturnType<typeof response>, FacilityFailure> = () =>
		Stream.succeed(response(null));
	return {
		asked,
		answers: (content: Json) => {
			next = () => Stream.succeed(response(content));
		},
		fails: (failure: FacilityFailure) => {
			next = () => Stream.fail(failure);
		},
		ask: (request: AiRequest) =>
			Stream.suspend(() => {
				asked.push(request);
				return next();
			})
	};
};
export const aiPort = (infer: Ai['Service']['infer']) =>
	Layer.succeed(Ai, {
		ask: respond_system_1,
		maxChoices: undefined,
		models: ['default'],
		catalog: Port.unavailable('ai.catalog'),
		deciders: Port.unavailable('ai.deciders'),
		embed: () => Port.unavailable('ai.embed'),
		infer
	});

const PIXEL = Uint8Array.from(
	atob(
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4x8AAAAASUVORK5CYII='
	),
	(c) => c.charCodeAt(0)
);
const stats = (pages: number) => ({ stats: { pages, bytes: 1, cpuMs: 0, wallMs: 1 } });
/** A converter that opens any file as two pages of words, refuses one named `broken`, and keeps what it converts. */
export const converter = () => {
	const converted: { readonly to: string; readonly html: string }[] = [];
	const port = Layer.succeed(Convert, {
		targets: ['pdf', 'docx'],
		convert: (source, to) =>
			Effect.sync(() => {
				const html = 'html' in source ? source.html : '';
				converted.push({ to, html });
				return new TextEncoder().encode(html);
			}),
		ingest: (file, options) =>
			Effect.succeed(
				file.name.startsWith('broken')
					? { unsupported: `${file.name} is password-protected` }
					: {
							kind: 'document' as const,
							html:
								options.page === undefined
									? '<section data-page="1">\n<p>Claim C-7, total 120</p>\n</section>\n<section data-page="2">\n<p>No text on this page.</p>\n</section>'
									: '<p><img src="page.png"></p>',
							images:
								options.page === undefined
									? []
									: [{ name: 'page.png', mime: 'image/png', bytes: PIXEL }],
							meta: stats(2)
						}
			)
	});
	return { converted, port };
};

/** A reading of one claim, as the reader answers it. */
export const claim = (
	values: Json = {
		claim: { number: 'C-7', total: 120, limit: 200 },
		items: [{ code: 'A-1', price: 9 }]
	}
): Json => ({
	values,
	places: [
		{
			path: 'claim.number',
			file: 1,
			page: 1,
			quote: 'C-7',
			box: { x: 0.1, y: 0.1, w: 0.2, h: 0.05 }
		},
		{ path: 'claim.total', file: 1, page: 1, quote: 'total 120' },
		{ path: 'claim.nothing', file: 1, page: 1, quote: 'no such value' }
	],
	answers: [
		{ name: 'Signed', answer: 'yes', finding: 'Signed below.', file: 1, page: 2, quote: 'signed' }
	]
});

export const uploaded = Effect.fnUntraced(function* (
	who: Caller,
	name: string,
	mime = 'application/pdf'
) {
	const upload = yield* who.upload('source_files.file', {
		name,
		mime,
		bytes: new TextEncoder().encode(name)
	});
	if (upload.kind !== 'committed') return yield* Effect.die(new Error(upload.kind));
	return upload.output;
});

export const created = Effect.fnUntraced(function* <C extends ModelName>(
	outcome: NativeActAnswer,
	model: C
) {
	if (outcome.kind !== 'committed') return yield* Effect.die(new Error(outcome.kind));
	const row = outcome.records.find((record) => record.model === model);
	if (row === undefined) return yield* Effect.die(new Error(`no ${model} was created`));
	return { id: yield* Schema.decodeUnknownEffect(id_of(model))(row.id), revision: row.revision };
});

const Document = Schema.Struct({
	documents: Schema.Struct({
		rows: Schema.Array(
			Schema.Struct({
				id: id_of('documents'),
				revision: Schema.Int,
				title: Schema.NullOr(Schema.String),
				status: Schema.String,
				read_error: Schema.NullOr(Schema.String),
				extracted: Schema.Unknown,
				corrections: Schema.NullOr(
					Schema.Array(Schema.Struct({ path: Schema.String, value: Schema.Json }))
				),
				places: Schema.NullOr(
					Schema.Array(
						Schema.Struct({
							path: Schema.String,
							file: Schema.String,
							page: Schema.Int,
							quote: Schema.optionalKey(Schema.String),
							box: Schema.optionalKey(
								Schema.Struct({
									x: Schema.Number,
									y: Schema.Number,
									w: Schema.Number,
									h: Schema.Number
								})
							),
							by: Schema.Literals(['reader', 'person'])
						})
					)
				),
				checks: Schema.NullOr(
					Schema.Array(
						Schema.StructWithRest(Schema.Struct({ name: Schema.String, status: Schema.String }), [
							Schema.Record(Schema.String, Schema.Unknown)
						])
					)
				),
				issues: Schema.Int,
				reviewed_by: Schema.NullOr(Schema.String)
			})
		)
	})
});
export const documentOf = Effect.fnUntraced(function* (who: Caller, id: Id<'documents'>) {
	const answer = yield* who.query({ documents: { where: { id: { eq: id } }, limit: 1 } });
	const [row] = (yield* Schema.decodeUnknownEffect(Document)(answer)).documents.rows;
	if (row === undefined) return yield* Effect.die(new Error('no such document'));
	return row;
});
/** The checks that did not pass, by name. */
export const problems = (document: Effect.Success<ReturnType<typeof documentOf>>) =>
	Object.fromEntries(
		(document.checks ?? []).flatMap((check) =>
			check.status === 'pass' ? [] : [[check.name, [check.status, check['problem']]]]
		)
	);

/** A document added from files, and read. */
export const added = Effect.fnUntraced(function* (t: Kit, who: Caller, ...names: string[]) {
	const files = yield* Effect.forEach(names, (name) => uploaded(who, name));
	const { id } = yield* created(
		yield* who.act({
			'documents.create': [
				{
					document_type_id: CLAIM,
					sources: files.map((file, index) => ({ title: names[index] ?? '', file }))
				}
			]
		}),
		'documents'
	);
	yield* t.run_due();
	return id;
});
