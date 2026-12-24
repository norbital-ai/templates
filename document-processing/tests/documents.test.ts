/** A document from its files to its approval: read, checked, corrected, read again, decided and exported. */
import { expect, layer } from '@effect/vitest';
import { Effect, Layer, Schema } from 'effect';
import { id_of } from '@norbital-ai/fuselage';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import { JobResult, TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import {
	added,
	aiPort,
	claim,
	CLAIM,
	converter,
	created,
	documentOf,
	problems,
	reader,
	root,
	UNFINISHED,
	uploaded
} from './support.js';

const ai = reader();
const convert = converter();
const ports = Layer.mergeAll(
	aiPort((request) => ai.ask(request)),
	convert.port
);
const unreadable = new FacilityFailure({ kind: 'invalid', message: 'The pages are blank.' });
/** The lines of the sheet an export run wrote. */
const exported = Effect.fnUntraced(function* (t: Kit, run: string) {
	const { file } = yield* t.db.value(
		Schema.Struct({ file: Schema.Struct({ id: Schema.String }) }),
		{ text: 'SELECT output FROM sys_run WHERE id = $1', params: [run] }
	);
	const key = yield* t.db.value(Schema.String, {
		text: 'SELECT key FROM sys_file WHERE id = $1',
		params: [file.id]
	});
	return new TextDecoder().decode(t.fakes.files.blobs.get(key)).trim().split(/\r?\n/);
});

layer(TestWorkspace.layer({ root, ports }), { excludeTestServices: true })('a document', (it) => {
	const people = Effect.gen(function* () {
		const t = yield* TestWorkspace;
		return {
			t,
			admin: yield* t.as(t.admin),
			processor: yield* t.as(t.member(['document_processing'])),
			reviewer: yield* t.as(t.member(['document_processing', 'document_review']))
		};
	});

	it.effect('is read from its files, checked, and waits for review', () =>
		Effect.gen(function* () {
			const { t, processor } = yield* people;
			ai.answers(claim());
			ai.asked.length = 0;
			const id = yield* added(t, processor, 'claim.pdf', 'photo.pdf');
			// both files at once, with a picture of every page
			expect(ai.asked).toHaveLength(1);
			expect(ai.asked[0]?.files).toHaveLength(4);
			const document = yield* documentOf(processor, id);
			expect(document).toMatchObject({ status: 'needs_review', title: 'C-7', issues: 0 });
			expect(document.checks?.map((check) => check.name)).toEqual([
				'Within the limit',
				'Within the agreed price',
				'Signed'
			]);
			expect(document.places?.map((place) => place.path)).toEqual([
				'claim.number',
				'claim.total',
				'check:Signed'
			]);
		})
	);

	it.effect('shows what is missing or wrong instead of passing it', () =>
		Effect.gen(function* () {
			const { t, processor } = yield* people;
			ai.answers(
				claim({ claim: { number: 'C-8', limit: 50 }, items: [{ code: 'A-1', price: 11 }] })
			);
			const document = yield* documentOf(processor, yield* added(t, processor, 'claim.pdf'));
			expect(problems(document)).toEqual({
				'Claim · Total': ['fail', 'no_value'],
				'Within the limit': ['fail', 'no_value'],
				'Within the agreed price': ['fail', 'too_high']
			});
			expect(document.issues).toBe(3);
		})
	);

	it.effect('that cannot be read keeps its files, says why, and tells who added it', () =>
		Effect.gen(function* () {
			const { t, processor } = yield* people;
			ai.answers(claim());
			const locked = yield* added(t, processor, 'broken.pdf');
			expect(yield* documentOf(processor, locked)).toMatchObject({
				status: 'failed',
				read_error: 'broken.pdf is password-protected'
			});
			ai.fails(unreadable);
			const blank = yield* added(t, processor, 'blank.pdf');
			expect(yield* documentOf(processor, blank)).toMatchObject({
				status: 'failed',
				read_error: 'The pages are blank.'
			});
			const [notices] = yield* t.db.read([
				{
					text: "SELECT title FROM sys_notification WHERE title LIKE '%could not be read'",
					params: []
				}
			]);
			expect(notices?.rows).toHaveLength(2);
			// nothing to upload again
			ai.answers(claim());
			yield* processor.run('read_document', { document: blank }, JobResult);
			yield* t.run_due();
			expect(yield* documentOf(processor, blank)).toMatchObject({
				status: 'needs_review',
				read_error: null
			});
		})
	);

	it.effect('keeps a person’s corrections and marks when it is read again', () =>
		Effect.gen(function* () {
			const { t, processor } = yield* people;
			ai.answers(
				claim({
					claim: { number: 'C-9', total: 300, limit: 200 },
					items: [{ code: 'A-1', price: 9 }]
				})
			);
			const id = yield* added(t, processor, 'claim.pdf');
			const before = yield* documentOf(processor, id);
			expect(problems(before)).toEqual({ 'Within the limit': ['fail', 'broken'] });
			const file = before.places?.[0]?.file ?? '';
			const mark = {
				path: 'claim.total',
				file,
				page: 1,
				box: { x: 0.1, y: 0.2, w: 0.3, h: 0.1 },
				by: 'person' as const
			};
			yield* processor.act({
				'documents.update': [
					{
						target: before,
						set: { corrections: [{ path: 'claim.total', value: 130 }], places: [mark] }
					}
				]
			});
			// checked again at once, without the reader
			expect(problems(yield* documentOf(processor, id))).toEqual({});

			yield* processor.run('read_document', { document: id }, JobResult);
			yield* t.run_due();
			const after = yield* documentOf(processor, id);
			expect(after).toMatchObject({ status: 'needs_review', issues: 0 });
			expect(after.extracted).toMatchObject({ claim: { total: 300 } });
			expect(after.corrections).toEqual([{ path: 'claim.total', value: 130 }]);
			expect(after.places).toContainEqual(mark);
			expect(after.places?.filter((place) => place.path === 'claim.total')).toHaveLength(1);

			expect(
				yield* processor
					.act({
						'documents.update': [
							{ target: after, set: { corrections: [{ path: 'claim.total', value: 'a lot' }] } }
						]
					})
					.pipe(Effect.flip)
			).toMatchObject({ _tag: 'ActRefused', field: 'corrections' });
		})
	);

	it.effect('takes a file that arrives late', () =>
		Effect.gen(function* () {
			const { t, processor } = yield* people;
			ai.answers(claim());
			const id = yield* added(t, processor, 'claim.pdf');
			ai.asked.length = 0;
			const file = yield* uploaded(processor, 'late.pdf');
			yield* processor.act({
				'source_files.create': [{ document_id: id, title: 'late.pdf', file }]
			});
			yield* t.run_due();
			expect(ai.asked).toHaveLength(1);
			expect(ai.asked[0]?.files).toHaveLength(4);
		})
	);

	it.effect(
		'is approved by a reviewer, with a note when a check failed, and then stays as it is',
		() =>
			Effect.gen(function* () {
				const { t, processor, reviewer } = yield* people;
				ai.answers(
					claim({
						claim: { number: 'C-10', total: 9, limit: 1 },
						items: [{ code: 'A-1', price: 1 }]
					})
				);
				const id = yield* added(t, processor, 'claim.pdf');
				const approve = (target: { id: typeof id; revision: number }, review_note?: string) => ({
					'documents.update': [
						{
							target,
							set: {
								status: 'approved' as const,
								...(review_note === undefined ? {} : { review_note })
							}
						}
					]
				});
				const waiting = yield* documentOf(reviewer, id);
				expect(yield* processor.act(approve(waiting)).pipe(Effect.flip)).toMatchObject({
					_tag: 'ActRefused'
				});
				expect(yield* reviewer.act(approve(waiting)).pipe(Effect.flip)).toMatchObject({
					_tag: 'ActRefused',
					field: 'review_note'
				});
				yield* reviewer.act(approve(waiting, 'The limit was raised.'));
				const approved = yield* documentOf(reviewer, id);
				expect(approved.status).toBe('approved');
				expect(approved.reviewed_by).not.toBeNull();

				expect(
					yield* processor
						.act({
							'documents.update': [
								{ target: approved, set: { corrections: [{ path: 'claim.total', value: 1 }] } }
							]
						})
						.pipe(Effect.flip)
				).toMatchObject({ _tag: 'ActRefused' });
				const file = yield* uploaded(processor, 'more.pdf');
				expect(
					yield* processor
						.act({ 'source_files.create': [{ document_id: id, title: 'more.pdf', file }] })
						.pipe(Effect.flip)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.document_closed' });

				yield* reviewer.act({
					'documents.update': [{ target: approved, set: { status: 'needs_review' } }]
				});
				expect(yield* documentOf(reviewer, id)).toMatchObject({
					status: 'needs_review',
					reviewed_by: null
				});
			})
	);

	it.effect('is exported as a sheet of values, and printed with its checks', () =>
		Effect.gen(function* () {
			const { t, processor } = yield* people;
			ai.answers(claim());
			const id = yield* added(t, processor, 'claim.pdf');
			convert.converted.length = 0;
			const runs = [
				yield* processor.sync_control('documents', 'values', {
					mode: 'export',
					to: 'csv',
					context: { documents: [id] }
				}),
				yield* processor.sync_control('documents', 'report', {
					mode: 'export',
					to: 'pdf',
					context: { document: id, language: 'zh' }
				})
			];
			yield* t.run_due();
			for (const run of runs) {
				if (run.kind !== 'committed') throw new Error(run.kind);
				const [row] = yield* t.db.read([
					{ text: 'SELECT state, error FROM sys_run WHERE id = $1', params: [run.output.id] }
				]);
				expect(row?.rows[0]).toEqual({ state: 'succeeded', error: null });
			}
			// one row a value, as the sync writes them
			const [sheet] = runs;
			if (sheet?.kind !== 'committed') throw new Error(sheet?.kind);
			const [header, ...values] = yield* exported(t, sheet.output.id);
			expect(header).toBe(
				'Document,Document name,Status,Document type,Group,Line,Value name,Value,Unit,Corrected,File,Page'
			);
			expect(values.map((line) => line.replace(/^DOC-\d+-\d+,/, ''))).toEqual([
				'C-7,needs_review,Claim v1,Claim,,Claim number,C-7,,false,claim.pdf,1',
				'C-7,needs_review,Claim v1,Claim,,Total,120,,false,claim.pdf,1',
				'C-7,needs_review,Claim v1,Claim,,Limit,200,,false,,',
				'C-7,needs_review,Claim v1,Items,1,Code,A-1,,false,,',
				'C-7,needs_review,Claim v1,Items,1,Price,9,,false,,'
			]);
			expect(convert.converted).toHaveLength(1);
			const html = convert.converted[0]?.html ?? '';
			expect(html).toContain('C-7');
			expect(html).toContain('检查');
			// named once: the converter prints the page's `<title>` as its heading
			expect(html.match(/DOC-\d+-\d+/g)).toHaveLength(1);
		})
	);

	it.effect('needs files and a published type', () =>
		Effect.gen(function* () {
			const { processor } = yield* people;
			const file = yield* uploaded(processor, 'claim.pdf');
			const create = (document_type_id: typeof CLAIM, files: readonly (typeof file)[]) =>
				processor
					.act({
						'documents.create': [
							{ document_type_id, sources: files.map((one) => ({ title: one.name, file: one })) }
						]
					})
					.pipe(Effect.flip);
			expect(yield* create(CLAIM, [])).toMatchObject({ key: 'errors.no_files' });
			expect(yield* create(UNFINISHED, [file])).toMatchObject({ key: 'errors.type_unpublished' });
		})
	);

	it.effect('type is set up by a configurator and checked when it is published', () =>
		Effect.gen(function* () {
			const { t, processor } = yield* people;
			const configurator = yield* t.as(t.member(['configuration']));
			const sections = [{ title: 'Note', fields: [{ title: 'Total', type: 'number' as const }] }];
			const draft = { 'document_types.create': [{ key: 'note', name: 'Note', sections }] };
			expect(yield* processor.act(draft).pipe(Effect.flip)).toMatchObject({ _tag: 'ActRefused' });
			const type = yield* created(yield* configurator.act(draft), 'document_types');
			const set = (more: object) =>
				configurator.act({
					'document_types.update': [
						{ target: type, set: { status: 'published' as const, ...more } }
					]
				});
			expect(
				yield* set({ rules: [{ name: 'R', formula: 'nowhere > 1', severity: 'error' }] }).pipe(
					Effect.flip
				)
			).toMatchObject({ _tag: 'ActRefused', key: 'errors.type_rule', field: 'rules' });
			expect(
				(yield* set({ rules: [{ name: 'R', formula: 'note.total > 1.0', severity: 'error' }] }))
					.kind
			).toBe('committed');
			expect(
				yield* configurator.query({ documents: { limit: 1 } }).pipe(Effect.flip)
			).toBeDefined();
		})
	);

	it.effect('is checked against entries imported from a sheet', () =>
		Effect.gen(function* () {
			const { t, admin } = yield* people;
			const { lookup_tables } = yield* admin
				.query({ lookup_tables: { where: { key: { eq: 'prices' } }, limit: 1 } })
				.pipe(
					Effect.flatMap(
						Schema.decodeUnknownEffect(
							Schema.Struct({
								lookup_tables: Schema.Struct({
									rows: Schema.Array(Schema.Struct({ id: id_of('lookup_tables') }))
								})
							})
						)
					)
				);
			const [table] = lookup_tables.rows;
			if (table === undefined) throw new Error('no such table');
			const load = Effect.fnUntraced(function* (csv: string) {
				const upload = yield* admin.upload('lookup_entries.$import.entries', {
					name: 'prices.csv',
					mime: 'text/csv',
					bytes: new TextEncoder().encode(csv)
				});
				if (upload.kind !== 'committed') throw new Error(upload.kind);
				yield* admin.sync_control('lookup_entries', 'entries', {
					mode: 'import',
					file: upload.output.id,
					context: { table_id: table.id }
				});
				yield* t.run_due();
				const [rows] = yield* t.db.read([
					{
						text: "SELECT code, attributes FROM lookup_entries WHERE code LIKE 'B-%' ORDER BY code",
						params: []
					}
				]);
				return rows?.rows;
			});
			expect(yield* load('code,label,attributes\nB-1,Second,most\n')).toEqual([]);
			expect(yield* load('code,label,attributes\nB-1,Second,most=4.5; currency=SGD\n')).toEqual([
				{ code: 'B-1', attributes: { most: 4.5, currency: 'SGD' } }
			]);
			// the table goes out as it came in: its figures as name=value
			const out = yield* admin.sync_control('lookup_entries', 'entries', {
				mode: 'export',
				to: 'csv',
				context: { table_id: table.id }
			});
			if (out.kind !== 'committed') throw new Error(out.kind);
			yield* t.run_due();
			expect(yield* exported(t, out.output.id)).toEqual([
				'Code,Name,Figures',
				'A-1,First,most=10',
				'B-1,Second,most=4.5; currency=SGD'
			]);
		})
	);
});
