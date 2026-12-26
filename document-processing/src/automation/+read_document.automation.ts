import { automation, id_of, msg, type AutomationCtx, type FileRef } from '@norbital-ai/fuselage';
import { Effect, Option, Result, Schema } from 'effect';
import {
	answerSchema,
	decodeAnswer,
	keptPlaces,
	pagesIn,
	prompt,
	READER,
	reading,
	titleOf,
	type ReadFile
} from '../lib/reading.js';

const PICTURED_PAGES = 12;
const MAX_PICTURES = 24;
const WORDS = 400_000;
const INFER_STEPS = 4;
const UNREADABLE = new Set(['invalid', 'unsupported']);
const decodeDocumentId = Schema.decodeUnknownOption(id_of('documents'));

function* opened(file: FileRef, ctx: Pick<AutomationCtx, 'files' | 'convert'>, budget: number) {
	if (file.mime.startsWith('image/')) {
		const smaller = yield* ctx.files.image(file, { jpeg: { max_edge: 2048 } }).pipe(
			Effect.tapError((error) => Effect.logWarning(`${file.name} is read full size`, error)),
			Effect.orElseSucceed(() => file)
		);
		return {
			pages: 1,
			text: null,
			pictured: budget > 0 ? [1] : [],
			pictures: budget > 0 ? [smaller] : [],
			noTextPages: new Set([1])
		};
	}
	if (file.mime.startsWith('text/'))
		return {
			pages: 1,
			text: new TextDecoder().decode(yield* ctx.files.get(file)),
			pictured: [],
			pictures: [],
			noTextPages: new Set<number>()
		};
	const read = yield* ctx.convert.ingest(file, { pictures: false });
	if (read.kind === 'data')
		return {
			pages: 1,
			text: JSON.stringify(read.json),
			pictured: [],
			pictures: [],
			noTextPages: new Set<number>()
		};
	const pages = Math.max(1, read.index.pages);
	const noTextList = read.index.no_text === undefined ? [] : pagesIn(read.index.no_text, pages);
	const noTextPages = new Set(noTextList);
	const seen =
		pages <= PICTURED_PAGES ? Array.from({ length: pages }, (_, index) => index + 1) : noTextList;
	const pictured: number[] = [];
	const pictures: FileRef[] = [];
	for (const page of file.mime === 'application/pdf' ? seen.slice(0, budget) : []) {
		const picture = yield* ctx.convert.ingest(file, { page, for: 'read_document' });
		const [image] = picture.images ?? [];
		if (image === undefined) continue;
		pictured.push(page);
		pictures.push(image);
	}
	return { pages, text: read.html, pictured, pictures, noTextPages };
}

export default automation({
	description: 'automations.read_document.description',
	input: { document: { kind: 'ref', to: 'documents', optional: true } },
	on: [{ model: 'source_files', verbs: ['create', 'delete'] }],
	batch: '1s',
	policies: ['reading'],
	concurrency: { max: 8 },
	run: function* ({ document }, ctx) {
		if (document == null) {
			const trigger = ctx.trigger;
			if (trigger.kind !== 'system' || trigger.cause !== 'write') return;
			const createdIds = trigger.changes
				.filter((change) => change.verb === 'create')
				.map((change) => change.id);
			const deletedDocIds = trigger.changes.flatMap((change) =>
				change.verb === 'delete'
					? Option.toArray(decodeDocumentId(change.refs?.['document_id']))
					: []
			);
			const createdDocIds =
				createdIds.length === 0
					? []
					: (yield* ctx.query.source_files({
							name: 'default',
							where: { id: { in: createdIds } },
							omit: ['title', 'file'],
							limit: createdIds.length
						})).rows.map((row) => row.document_id);
			const candidateIds = [...new Set([...createdDocIds, ...deletedDocIds])];
			if (candidateIds.length === 0) return;
			const documents = yield* ctx.query.documents({
				name: 'row',
				where: {
					id: { in: candidateIds },
					status: { in: ['reading', 'failed', 'needs_review'] }
				},
				omit: ['extracted', 'corrections', 'places', 'checks'],
				limit: candidateIds.length
			});
			for (const row of documents.rows)
				yield* ctx.schedule(
					'read_document',
					{ document: row.id },
					{ key: `read:${row.id}`, conflict: 'replace' }
				);
			return;
		}
		const held = () =>
			ctx.query.documents({
				name: 'reading',
				where: { id: { eq: document } },
				limit: 1
			});
		const [start] = (yield* held()).rows;
		const type = start?.document_type_id;
		if (start === undefined || type == null) return;
		if (start.status === 'approved' || start.status === 'rejected')
			return yield* ctx.refuse('errors.document_closed');
		if (start.sources.length === 0) return yield* ctx.refuse('errors.no_files');
		if (start.status !== 'reading')
			yield* ctx.update.documents([
				{ target: start, set: { status: 'reading', read_error: null } }
			]);

		const read = yield* Effect.gen(function* () {
			const files: ReadFile[] = [];
			const pictures: FileRef[] = [];
			for (const [index, { id, title, file }] of start.sources.entries()) {
				yield* ctx.progress({ ratio: (0.3 * index) / start.sources.length, text: title });
				const { pictures: seen, ...open } = yield* opened(
					file,
					ctx,
					Math.max(0, MAX_PICTURES - pictures.length)
				);
				files.push({ id, title, ...open });
				pictures.push(...seen);
			}
			if (files.reduce((size, file) => size + (file.text?.length ?? 0), 0) > WORDS)
				return { kind: 'too_long' as const };
			yield* ctx.progress({ ratio: 0.35 });
			const answer = yield* ctx.ai.sys_2
				.infer({
					mode: 'multi',
					steps: INFER_STEPS,
					label: type.title,
					system: READER,
					prompt: prompt(type.title, type, files, start.corrections ?? []),
					files: pictures,
					output: { json_schema: answerSchema(type) }
				})
				.pipe(Effect.flatMap(decodeAnswer));
			return { kind: 'ok' as const, files, ...reading(answer, type, files) };
		}).pipe(Effect.result);

		yield* ctx.progress({ ratio: 0.9 });
		const [now] = (yield* held()).rows;
		if (now === undefined || now.status === 'approved' || now.status === 'rejected') return;

		if (Result.isFailure(read)) {
			const { failure } = read;
			const theirs =
				failure._tag !== 'Unavailable' &&
				(failure._tag !== 'FacilityFailure' || UNREADABLE.has(failure.kind));
			yield* ctx.update.documents([
				{ target: now, set: { status: 'failed', read_error: theirs ? failure.message : null } }
			]);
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

		if (read.success.kind === 'too_long') {
			yield* ctx.update.documents([
				{ target: now, set: { status: 'failed', read_error: 'errors.too_long' } }
			]);
			if (now.created_by !== null)
				yield* ctx.notify({
					title: msg('notify.read_failed_title', { doc_no: now.doc_no }),
					description: 'errors.too_long',
					to: [{ user: now.created_by }],
					link: { model: 'documents', id: document },
					once: `unread:${ctx.trigger.id}`
				});
			return;
		}

		const { files, values, places, checks } = read.success;
		yield* ctx.update.documents([
			{
				target: now,
				set: {
					status: 'needs_review',
					read_error: null,
					title: now.title ?? titleOf(type, values, files),
					extracted: values,
					places: keptPlaces(places, now.places, now.sources),
					checks
				}
			}
		]);
	}
});
