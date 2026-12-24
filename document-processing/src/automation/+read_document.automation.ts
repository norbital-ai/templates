import { automation, msg, type AutomationCtx, type FileRef } from '@norbital-ai/fuselage';
import { Effect, Result } from 'effect';
import {
	answerSchema,
	decodeAnswer,
	keptPlaces,
	prompt,
	READER,
	reading,
	titleOf,
	type ReadFile
} from '../lib/reading.js';

/** A PDF this long is read from its words alone, but for the pages that have none. */
const PICTURED_PAGES = 12;
/** What one reading may hold, in characters. */
const WORDS = 400_000;

/** Failures that say something about the files themselves. */
const UNREADABLE = new Set(['invalid', 'unsupported']);

/** `1–3, 9` as page numbers; a list cut short (`…`) is every page. */
const pagesIn = (ranges: string, last: number) =>
	ranges.includes('…')
		? Array.from({ length: last }, (_, index) => index + 1)
		: ranges.split(', ').flatMap((range) => {
				const [from = 1, to = from] = range.split('–').map(Number);
				return Array.from({ length: to - from + 1 }, (_, index) => from + index);
			});

/** One file as the reader takes it: its words, and pictures of the pages that need to be seen. */
function* opened(file: FileRef, ctx: Pick<AutomationCtx, 'files' | 'convert'>) {
	if (file.mime.startsWith('image/')) {
		const smaller = yield* ctx.files.image(file, { jpeg: { max_edge: 2048 } }).pipe(
			Effect.tapError((error) => Effect.logWarning(`${file.name} is read full size`, error)),
			Effect.orElseSucceed(() => file)
		);
		return { text: null, pictured: [1], pictures: [smaller] };
	}
	if (file.mime.startsWith('text/'))
		return {
			text: new TextDecoder().decode(yield* ctx.files.get(file)),
			pictured: [],
			pictures: []
		};
	const read = yield* ctx.convert.ingest(file, { pictures: false });
	if (read.kind === 'data') return { text: JSON.stringify(read.json), pictured: [], pictures: [] };
	const { pages, no_text } = read.index;
	const seen =
		pages <= PICTURED_PAGES
			? Array.from({ length: pages }, (_, index) => index + 1)
			: no_text === undefined
				? []
				: pagesIn(no_text, pages);
	const pictured: number[] = [];
	const pictures: FileRef[] = [];
	for (const page of file.mime === 'application/pdf' ? seen : []) {
		const picture = yield* ctx.convert.ingest(file, { page, for: 'read_document' });
		const [image] = picture.images ?? [];
		if (image === undefined) continue;
		pictured.push(page);
		pictures.push(image);
	}
	return { text: read.html, pictured, pictures };
}

/**
 * Reads a document: opens its files, reads the values its type asks for and where each one is, and answers its
 * semantic checks. The model calculates every other check as the values are saved. Starts on its own when files are
 * added; a person starts it again. What a person corrected or marked stays.
 */
export default automation({
	description: 'automations.read_document.description',
	input: { document: { kind: 'ref', to: 'documents', optional: true } },
	on: [{ model: 'source_files', verbs: ['create'] }],
	policies: ['reading'],
	concurrency: { max: 8 },
	run: function* ({ document }, ctx) {
		if (document == null) {
			const trigger = ctx.trigger;
			if (trigger.kind !== 'system' || trigger.cause !== 'write') return;
			const ids = trigger.changes.map(({ id }) => id);
			const { source_files } = yield* ctx.query({
				source_files: { where: { id: { in: ids } }, fields: ['document_id'], limit: ids.length }
			});
			for (const id of new Set(source_files.rows.map((row) => row.document_id)))
				yield* ctx.schedule('read_document', { document: id }, { key: `read:${id}` });
			return;
		}
		const held = () =>
			ctx.query({
				documents: {
					where: { id: { eq: document } },
					fields: ['revision', 'doc_no', 'title', 'status', 'corrections', 'places', 'created_by'],
					document_type_id: {
						fields: [
							'title',
							'sections',
							'named_by',
							'guidance',
							'rules',
							'lookups',
							'semantic_checks'
						]
					},
					sources: { fields: ['title', 'file'] },
					limit: 1
				}
			});
		const [start] = (yield* held()).documents.rows;
		const type = start?.document_type_id;
		if (start === undefined || type == null) return;
		if (start.status === 'approved' || start.status === 'rejected')
			return yield* ctx.refuse('errors.document_closed');
		if (start.sources.length === 0) return yield* ctx.refuse('errors.no_files');
		if (start.status !== 'reading')
			yield* ctx.act({
				'documents.update': [{ target: start, set: { status: 'reading', read_error: null } }]
			});

		const read = yield* Effect.gen(function* () {
			const files: ReadFile[] = [];
			const pictures: FileRef[] = [];
			for (const [index, { id, title, file }] of start.sources.entries()) {
				yield* ctx.progress({ ratio: (0.3 * index) / start.sources.length, text: title });
				const { pictures: seen, ...open } = yield* opened(file, ctx);
				files.push({ id, title, ...open });
				pictures.push(...seen);
			}
			if (files.reduce((size, file) => size + (file.text?.length ?? 0), 0) > WORDS)
				return yield* ctx.refuse('errors.too_long');
			yield* ctx.progress({ ratio: 0.35 });
			const answer = yield* ctx.ai.sys_2
				.infer({
					mode: 'multi',
					label: type.title,
					system: READER,
					prompt: prompt(type.title, type, files, start.corrections ?? []),
					files: pictures,
					output: { json_schema: answerSchema(type) }
				})
				.pipe(Effect.flatMap(decodeAnswer));
			return { files, ...reading(answer, type, files) };
		}).pipe(Effect.result);

		yield* ctx.progress({ ratio: 0.9 });
		// a person may have corrected, marked or added something while it was read
		const [now] = (yield* held()).documents.rows;
		if (now === undefined) return;
		if (Result.isFailure(read)) {
			const { failure } = read;
			// the files are their uploader's to mend; a service that is down or used up is the administrator's
			const theirs =
				failure._tag !== 'Unavailable' &&
				(failure._tag !== 'FacilityFailure' || UNREADABLE.has(failure.kind));
			yield* ctx.act({
				'documents.update': [
					{ target: now, set: { status: 'failed', read_error: theirs ? failure.message : null } }
				]
			});
			if (now.created_by !== null)
				yield* ctx.notify({
					title: msg('notify.read_failed_title', { doc_no: now.doc_no }),
					...(theirs
						? { description: msg('notify.read_failed_detail', { reason: failure.message }) }
						: {}),
					to: [{ user: now.created_by }],
					link: { model: 'documents', id: document },
					once: `unread:${ctx.trigger.id}`
				});
			return theirs ? undefined : yield* Effect.fail(failure);
		}
		const { files, values, places, checks } = read.success;
		yield* ctx.act({
			'documents.update': [
				{
					target: now,
					set: {
						status: 'needs_review',
						read_error: null,
						title: now.title ?? titleOf(type, values, files),
						extracted: values,
						places: keptPlaces(places, now.places, files),
						checks
					}
				}
			]
		});
	}
});
