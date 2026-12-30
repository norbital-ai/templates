import {
	automation,
	id_of,
	msg,
	type AutomationCtx,
	type FileRef,
	type Id
} from '@norbital-ai/fuselage';
import { Effect, Option, Result, Schema } from 'effect';
import {
	answerSchema,
	isUserReadableFailure,
	keptPlaces,
	prompt,
	READER,
	reading,
	selectPagesToPicture,
	titleOf,
	type ReadFile
} from '../service/reading/+service.js';

const Spot = {
	file: Schema.optionalKey(Schema.Number),
	page: Schema.optionalKey(Schema.Number),
	quote: Schema.optionalKey(Schema.String),
	box: Schema.optionalKey(
		Schema.Struct({ x: Schema.Number, y: Schema.Number, w: Schema.Number, h: Schema.Number })
	)
};
const Answer = Schema.Struct({
	values: Schema.Record(Schema.String, Schema.Json),
	places: Schema.Array(Schema.Struct({ path: Schema.String, ...Spot })),
	answers: Schema.optionalKey(
		Schema.Array(
			Schema.Struct({
				name: Schema.String,
				answer: Schema.Literals(['yes', 'no', 'unsure']),
				finding: Schema.String,
				...Spot
			})
		)
	),
	unreadable: Schema.optionalKey(
		Schema.Array(
			Schema.Struct({
				file: Schema.Number,
				page: Schema.optionalKey(Schema.Number),
				reason: Schema.String
			})
		)
	)
});
const decodeAnswer = Schema.decodeUnknownEffect(Answer);

const PICTURED_PAGES = 12;
const MAX_PICTURES = 24;
const WORDS = 400_000;
const INFER_STEPS = 4;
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
	if (read.kind !== 'document')
		return {
			pages: 1,
			text: JSON.stringify(read.kind === 'sheets' ? read.sheets : read.json),
			pictured: [],
			pictures: [],
			noTextPages: new Set<number>()
		};
	const pages = Math.max(1, read.index.pages);
	const noTextPages = new Set(read.index.no_text);
	const pictured: number[] = [];
	const pictures: FileRef[] = [];
	for (const page of selectPagesToPicture(
		file.mime,
		pages,
		read.index.no_text,
		budget,
		PICTURED_PAGES
	)) {
		const picture = yield* ctx.convert.ingest(file, { page, for: 'read_document' });
		const [image] = picture.images ?? [];
		if (image === undefined) continue;
		pictured.push(page);
		pictures.push(image);
	}
	return { pages, text: read.html, pictured, pictures, noTextPages };
}

const scheduleChangedDocuments = Effect.fnUntraced(function* (
	changes: readonly {
		readonly verb: 'create' | 'delete';
		readonly id: Id<'source_files'>;
		readonly refs?: Readonly<Record<string, string>>;
	}[],
	ctx: Pick<AutomationCtx, 'query' | 'schedule'>
) {
	const createdIds = changes
		.filter((change) => change.verb === 'create')
		.map((change) => change.id);
	const deletedDocIds = changes.flatMap((change) =>
		change.verb === 'delete' ? Option.toArray(decodeDocumentId(change.refs?.['document_id'])) : []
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
});

const recordReadFailure = Effect.fnUntraced(function* (
	document: Id<'documents'>,
	now: {
		readonly id: Id<'documents'>;
		readonly revision: number;
		readonly doc_no: string;
		readonly created_by: Id<'sys_user'> | null;
	},
	readError: string | null,
	notifyDescription: 'errors.too_long' | ReturnType<typeof msg> | undefined,
	triggerId: string,
	ctx: Pick<AutomationCtx, 'update' | 'notify'>
) {
	yield* ctx.update.documents([{ target: now, set: { status: 'failed', read_error: readError } }]);
	if (now.created_by !== null)
		yield* ctx.notify({
			title: msg('notify.read_failed_title', { doc_no: now.doc_no }),
			...(notifyDescription === undefined ? {} : { description: notifyDescription }),
			to: [{ user: now.created_by }],
			link: { model: 'documents', id: document },
			once: `unread:${triggerId}`
		});
});

export default automation({
	description: 'automations.read_document.description',
	input: { document: { kind: 'ref', to: 'documents', optional: true } },
	on: [{ model: 'source_files', verbs: ['create', 'delete'] }],
	batch: '1s',
	policies: ['reading'],
	starters: ['document_processing', 'document_review'],
	concurrency: { max: 8 },
	run: function* ({ document }, ctx) {
		if (document == null) {
			const trigger = ctx.trigger;
			if (trigger.kind === 'system' && trigger.cause === 'write') {
				yield* scheduleChangedDocuments(trigger.changes, ctx);
			}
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
			const theirs = isUserReadableFailure(
				failure._tag,
				failure._tag === 'FacilityFailure' ? failure.kind : undefined
			);
			yield* recordReadFailure(
				document,
				now,
				theirs ? failure.message : null,
				theirs ? msg('notify.read_failed_detail', { reason: failure.message }) : undefined,
				ctx.trigger.id,
				ctx
			);
			return theirs ? undefined : yield* Effect.fail(failure);
		}

		if (read.success.kind === 'too_long') {
			yield* recordReadFailure(
				document,
				now,
				'errors.too_long',
				'errors.too_long',
				ctx.trigger.id,
				ctx
			);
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
