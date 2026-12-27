import { expect, layer } from '@effect/vitest';
import { Effect, Layer, Schema } from 'effect';
import { id_of } from '@norbital-ai/fuselage';
import { FacilityFailure, Unavailable } from '@norbital-ai/fuselage/errors';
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

const ShowSourceOutput = Schema.Struct({ html: Schema.String });

layer(TestWorkspace.layer({ root, ports }), { excludeTestServices: true })(
	'document processing workspace',
	(it) => {
		const people = Effect.gen(function* () {
			const t = yield* TestWorkspace;
			return {
				t,
				admin: yield* t.as(t.admin),
				processor: yield* t.as(t.member(['document_processing'])),
				reviewerOnly: yield* t.as(t.member(['document_review'])),
				reviewer: yield* t.as(t.member(['document_processing', 'document_review'])),
				configurator: yield* t.as(t.member(['configuration'])),
				intake: yield* t.as(t.member(['intake']))
			};
		});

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

		it.effect(
			'reads files, tracks corrections, repeating rows, marks, late files, and last-file deletion',
			() =>
				Effect.gen(function* () {
					const { t, processor } = yield* people;
					ai.answers(
						claim({
							claim: { number: 'C-7', total: 300, limit: 200 },
							items: [{ code: 'A-1', price: 9 }]
						})
					);
					ai.asked.length = 0;
					const id = yield* added(t, processor, 'claim.pdf', 'photo.pdf');
					expect(ai.asked).toHaveLength(1);
					expect(ai.asked[0]?.files).toHaveLength(4);

					const before = yield* documentOf(processor, id);
					expect(before).toMatchObject({ status: 'needs_review', title: 'C-7', issues: 1 });
					expect(before.checks?.map((check) => check.name)).toEqual([
						'Within the limit',
						'Within the agreed price',
						'Signed'
					]);
					expect(before.places?.map((place) => place.path)).toEqual([
						'claim.number',
						'claim.total',
						'check:Signed'
					]);
					expect(problems(before)).toEqual({ 'Within the limit': ['fail', 'broken'] });

					const file = before.places?.[0]?.file ?? '';
					const mark = {
						path: 'claim.total',
						file,
						page: 1,
						box: { x: 0.1, y: 0.2, w: 0.3, h: 0.1 },
						by: 'person' as const
					};
					yield* processor.update.documents([
						{
							target: before,
							set: {
								corrections: [
									{ path: 'claim.total', value: 130 },
									{
										path: 'items',
										value: [
											{ code: 'A-1', price: 9 },
											{ code: 'A-1', price: 8 }
										]
									}
								],
								places: [mark]
							}
						}
					]);
					expect(problems(yield* documentOf(processor, id))).toEqual({});

					const current = yield* documentOf(processor, id);
					expect(
						yield* processor.update
							.documents([
								{
									target: current,
									set: { corrections: [{ path: 'claim.total', value: 'a lot' }] }
								}
							])
							.pipe(Effect.flip)
					).toMatchObject({ _tag: 'ActRefused', field: 'corrections' });
					expect(
						yield* processor.update
							.documents([
								{ target: current, set: { corrections: [{ path: 'unknown.field', value: 1 }] } }
							])
							.pipe(Effect.flip)
					).toMatchObject({ _tag: 'ActRefused', field: 'corrections' });

					yield* processor.run('read_document', { document: id }, JobResult);
					yield* t.run_due();
					const after = yield* documentOf(processor, id);
					expect(after).toMatchObject({ status: 'needs_review', issues: 0 });
					expect(after.extracted).toMatchObject({ claim: { total: 300 } });
					expect(after.corrections).toEqual([
						{ path: 'claim.total', value: 130 },
						{
							path: 'items',
							value: [
								{ code: 'A-1', price: 9 },
								{ code: 'A-1', price: 8 }
							]
						}
					]);
					expect(after.places).toContainEqual(mark);
					expect(after.places?.filter((place) => place.path === 'claim.total')).toHaveLength(1);

					const [firstFile, secondFile] = (yield* processor.query.source_files({
						name: 'default',
						where: { document_id: { eq: id } },
						order_by: { id: 'asc' },
						limit: 10
					})).rows;
					if (!firstFile || !secondFile) throw new Error('expected two files');
					ai.asked.length = 0;
					yield* processor.delete.source_files([{ target: secondFile }]);
					t.clock.advance('2s');
					yield* t.run_due();
					expect(ai.asked).toHaveLength(1);
					expect(ai.asked[0]?.files).toHaveLength(2);

					expect(
						yield* processor.delete.source_files([{ target: firstFile }]).pipe(Effect.flip)
					).toMatchObject({ _tag: 'ActRefused', key: 'errors.last_file' });

					ai.asked.length = 0;
					const late = yield* uploaded(processor, 'late.pdf');
					yield* processor.create.source_files([
						{ document_id: id, title: 'late.pdf', file: late }
					]);
					t.clock.advance('2s');
					yield* t.run_due();
					expect(ai.asked).toHaveLength(1);
					expect(ai.asked[0]?.files).toHaveLength(4);
				})
		);

		it.effect(
			'rechecks open documents when lookup entries change, guards stale approval, and blocks deleting referenced tables',
			() =>
				Effect.gen(function* () {
					const { t, admin, processor, reviewer, configurator } = yield* people;
					ai.answers(claim());
					const id = yield* added(t, processor, 'lookup-test.pdf');
					expect(yield* documentOf(processor, id)).toMatchObject({
						status: 'needs_review',
						issues: 0
					});

					const [table] = (yield* admin.query.lookup_tables({
						name: 'default',
						where: { key: { eq: 'prices' } },
						limit: 1
					})).rows;
					const [entry] = (yield* admin.query.lookup_entries({
						name: 'default',
						where: { code: { eq: 'A-1' } },
						limit: 1
					})).rows;
					if (!table || !entry) throw new Error('missing seeded lookup');

					expect(
						yield* configurator.delete.lookup_tables([{ target: table }]).pipe(Effect.flip)
					).toMatchObject({ _tag: 'ActRefused', key: 'errors.table_in_use' });

					yield* configurator.update.lookup_entries([
						{ target: entry, set: { attributes: { most: 5 } } }
					]);
					t.clock.advance('3s');
					yield* t.run_due();
					const recheckedDoc = yield* documentOf(processor, id);
					expect(recheckedDoc.issues).toBe(1);
					expect(problems(recheckedDoc)).toEqual({
						'Within the agreed price': ['fail', 'too_high']
					});

					const entryTarget = Effect.fnUntraced(function* () {
						const [row] = (yield* configurator.query.lookup_entries({
							name: 'default',
							where: { id: { eq: entry.id } },
							limit: 1
						})).rows;
						if (row === undefined) return yield* Effect.die(new Error('missing entry'));
						return row;
					});

					yield* configurator.update.lookup_entries([
						{ target: yield* entryTarget(), set: { attributes: { most: 10 } } }
					]);
					t.clock.advance('3s');
					yield* t.run_due();
					const passingDoc = yield* documentOf(reviewer, id);
					expect(passingDoc.issues).toBe(0);

					yield* configurator.update.lookup_entries([
						{ target: yield* entryTarget(), set: { attributes: { most: 4 } } }
					]);
					expect(
						yield* reviewer.update
							.documents([{ target: passingDoc, set: { status: 'approved' } }])
							.pipe(Effect.flip)
					).toMatchObject({ _tag: 'ActRefused', key: 'errors.note_needed', field: 'review_note' });

					yield* configurator.update.lookup_entries([
						{ target: yield* entryTarget(), set: { attributes: { most: 10 } } }
					]);
					t.clock.advance('3s');
					yield* t.run_due();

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
					expect(yield* load('code,label,attributes\n ,Second,most=5\n')).toEqual([]);
					expect(yield* load('code,label,attributes\nB-1,Second,most=4.5; currency=SGD\n')).toEqual(
						[{ code: 'B-1', attributes: { most: 4.5, currency: 'SGD' } }]
					);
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

		it.effect(
			'enforces approved & rejected locks, review rules, and per-policy authority boundaries',
			() =>
				Effect.gen(function* () {
					const { t, processor, reviewerOnly, reviewer, configurator, intake } = yield* people;
					ai.answers(
						claim({
							claim: { number: 'C-10', total: 9, limit: 1 },
							items: [{ code: 'A-1', price: 1 }]
						})
					);
					const id = yield* added(t, processor, 'decision.pdf');
					const waiting = yield* documentOf(reviewer, id);
					const [src] = (yield* processor.query.source_files({
						name: 'default',
						where: { document_id: { eq: id } },
						limit: 1
					})).rows;
					if (!src) throw new Error('missing source file');

					expect(
						yield* processor.update
							.documents([{ target: waiting, set: { status: 'approved' } }])
							.pipe(Effect.flip)
					).toMatchObject({ _tag: 'ActRefused' });
					expect(
						yield* reviewerOnly.update
							.documents([
								{ target: waiting, set: { corrections: [{ path: 'claim.total', value: 1 }] } }
							])
							.pipe(Effect.flip)
					).toMatchObject({ _tag: 'ActRefused' });
					expect(
						yield* intake.update
							.documents([{ target: waiting, set: { title: 'Nope' } }])
							.pipe(Effect.flip)
					).toMatchObject({ _tag: 'ActRefused' });
					expect(
						yield* intake.delete.documents([{ target: waiting }]).pipe(Effect.flip)
					).toMatchObject({ _tag: 'ActRefused' });

					expect(
						yield* reviewerOnly.update
							.documents([{ target: waiting, set: { status: 'approved' } }])
							.pipe(Effect.flip)
					).toMatchObject({ _tag: 'ActRefused', field: 'review_note' });

					yield* reviewerOnly.update.documents([
						{ target: waiting, set: { status: 'approved', review_note: 'Limit raised.' } }
					]);
					const approved = yield* documentOf(reviewer, id);
					expect(approved.status).toBe('approved');
					expect(approved.reviewed_by).not.toBeNull();

					expect(
						yield* processor.update
							.documents([
								{ target: approved, set: { corrections: [{ path: 'claim.total', value: 1 }] } }
							])
							.pipe(Effect.flip)
					).toMatchObject({ _tag: 'ActRefused', key: 'errors.document_closed' });
					expect(
						yield* processor.delete.documents([{ target: approved }]).pipe(Effect.flip)
					).toMatchObject({ _tag: 'ActRefused', key: 'errors.document_closed' });
					const extraFile = yield* uploaded(processor, 'more.pdf');
					expect(
						yield* processor.create
							.source_files([{ document_id: id, title: 'more.pdf', file: extraFile }])
							.pipe(Effect.flip)
					).toMatchObject({ _tag: 'ActRefused', key: 'errors.document_closed' });

					yield* reviewerOnly.update.documents([
						{ target: approved, set: { status: 'needs_review' } }
					]);
					const reopened = yield* documentOf(reviewer, id);
					expect(reopened).toMatchObject({ status: 'needs_review', reviewed_by: null });

					yield* reviewerOnly.update.documents([
						{ target: reopened, set: { status: 'rejected', review_note: 'Wrong invoice.' } }
					]);
					const rejected = yield* documentOf(reviewer, id);
					expect(rejected.status).toBe('rejected');

					expect(
						yield* processor.update
							.documents([{ target: rejected, set: { title: 'Mutated' } }])
							.pipe(Effect.flip)
					).toMatchObject({ _tag: 'ActRefused', key: 'errors.document_closed' });
					expect(
						yield* processor.update
							.source_files([{ target: src, set: { title: 'Renamed' } }])
							.pipe(Effect.flip)
					).toMatchObject({ _tag: 'ActRefused', key: 'errors.document_closed' });
					expect(
						yield* processor.delete.documents([{ target: rejected }]).pipe(Effect.flip)
					).toMatchObject({ _tag: 'ActRefused', key: 'errors.document_closed' });

					expect(
						yield* processor.create
							.documents([{ document_type_id: CLAIM, sources: [] }])
							.pipe(Effect.flip)
					).toMatchObject({ key: 'errors.no_files' });
					expect(
						yield* processor.create
							.documents([
								{
									document_type_id: UNFINISHED,
									sources: [{ title: 'more.pdf', file: extraFile }]
								}
							])
							.pipe(Effect.flip)
					).toMatchObject({ key: 'errors.type_unpublished' });

					const sections = [
						{ title: 'Note', fields: [{ title: 'Total', type: 'number' as const }] }
					];
					expect(
						yield* processor.create
							.document_types([{ key: 'note', name: 'Note', sections }])
							.pipe(Effect.flip)
					).toMatchObject({ _tag: 'ActRefused' });
					expect(
						yield* configurator.create
							.document_types([{ key: 'Bad-Key', name: 'Note', sections }])
							.pipe(Effect.flip)
					).toMatchObject({ _tag: 'ActRefused', key: 'errors.type_key', field: 'key' });
					const typeV1 = yield* created(
						yield* configurator.create.document_types([{ key: 'note', name: 'Note', sections }]),
						'document_types'
					);
					expect(
						yield* configurator.update
							.document_types([
								{
									target: typeV1,
									set: {
										status: 'published',
										rules: [{ name: 'R', formula: 'nowhere > 1', severity: 'error' }]
									}
								}
							])
							.pipe(Effect.flip)
					).toMatchObject({ _tag: 'ActRefused', key: 'errors.type_rule', field: 'rules' });
					yield* configurator.update.document_types([
						{
							target: typeV1,
							set: {
								status: 'published',
								rules: [{ name: 'R', formula: 'note.total > 1.0', severity: 'error' }]
							}
						}
					]);
					expect(
						yield* configurator.update
							.document_types([
								{
									target: { id: typeV1.id, revision: typeV1.revision + 1 },
									set: { name: 'Edited' }
								}
							])
							.pipe(Effect.flip)
					).toMatchObject({ _tag: 'ActRefused' });
					const typeV2 = yield* created(
						yield* configurator.create.document_types([{ key: 'note', name: 'Note', sections }]),
						'document_types'
					);
					const [v2Row] = yield* t.db.read([
						{ text: 'SELECT version FROM document_types WHERE id = $1', params: [typeV2.id] }
					]);
					expect(v2Row?.rows[0]).toEqual({ version: 2 });
					expect(
						yield* configurator.query.documents({ name: 'default', limit: 1 }).pipe(Effect.flip)
					).toBeDefined();
				})
		);

		it.effect('handles unreadable files cleanly and rethrows transient AI outages', () =>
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

				ai.answers(claim());
				yield* processor.run('read_document', { document: blank }, JobResult);
				yield* t.run_due();
				expect(yield* documentOf(processor, blank)).toMatchObject({
					status: 'needs_review',
					read_error: null
				});

				ai.fails(new Unavailable({ facility: 'ai', reason: 'Quota exceeded' }));
				yield* processor.run('read_document', { document: blank }, JobResult);
				const failedRun = yield* t.run_due().pipe(Effect.flip);
				expect(failedRun._tag).toBe('RunsFailed');
				expect(yield* documentOf(processor, blank)).toMatchObject({
					status: 'failed',
					read_error: null
				});

				const huge = yield* uploaded(processor, 'huge.txt', 'text/plain', 'x'.repeat(400_005));
				const { id: hugeId } = yield* created(
					yield* processor.create.documents([
						{ document_type_id: CLAIM, sources: [{ title: 'huge.txt', file: huge }] }
					]),
					'documents'
				);
				t.clock.advance('2s');
				yield* t.run_due();
				expect(yield* documentOf(processor, hugeId)).toMatchObject({
					status: 'failed',
					read_error: 'errors.too_long'
				});
			})
		);

		it.effect(
			'serves show_source natively for text, via converter for CSV and Office, and exports values & reports',
			() =>
				Effect.gen(function* () {
					const { t, processor, reviewerOnly, intake, configurator } = yield* people;
					ai.answers(claim());
					const txtFile = yield* uploaded(processor, 'notes.txt', 'text/plain', 'Line <1> & 2');
					const csvFile = yield* uploaded(
						processor,
						'items.csv',
						'text/csv',
						'Item,Price\nA-1,9\n'
					);
					const docxFile = yield* uploaded(
						processor,
						'memo.docx',
						'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
						'docx-bytes'
					);
					const xlsxFile = yield* uploaded(
						processor,
						'sheet.xlsx',
						'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
						'xlsx-bytes'
					);
					const { id } = yield* created(
						yield* processor.create.documents([
							{
								document_type_id: CLAIM,
								sources: [
									{ title: 'notes.txt', file: txtFile },
									{ title: 'items.csv', file: csvFile },
									{ title: 'memo.docx', file: docxFile },
									{ title: 'sheet.xlsx', file: xlsxFile }
								]
							}
						]),
						'documents'
					);
					t.clock.advance('2s');
					yield* t.run_due();

					const sourcesRead = yield* processor.query.source_files({
						name: 'default',
						where: { document_id: { eq: id } },
						order_by: { id: 'asc' },
						limit: 10
					});
					const byTitle = new Map(sourcesRead.rows.map((r) => [r.title, r.id]));
					const idFor = (name: string) => {
						const found = byTitle.get(name);
						if (found === undefined) throw new Error(`missing source ${name}`);
						return found;
					};

					convert.ingested.length = 0;
					const shownTxt = yield* processor.run(
						'show_source',
						{ source: idFor('notes.txt') },
						ShowSourceOutput
					);
					expect(shownTxt.html).toBe('<pre>Line &lt;1&gt; &amp; 2</pre>');
					expect(convert.ingested).toEqual([]);
					const shownCsv = yield* reviewerOnly.run(
						'show_source',
						{ source: idFor('items.csv') },
						ShowSourceOutput
					);
					expect(shownCsv.html).toBe(
						'<h3>items</h3><table><tr><th>Item</th><th>Price</th></tr><tr><td>A-1</td><td>9</td></tr></table>'
					);

					const shownDocx = yield* processor.run(
						'show_source',
						{ source: idFor('memo.docx') },
						ShowSourceOutput
					);
					expect(shownDocx.html).toBe('<p>Claim C-7 Word copy</p>');
					const shownXlsx = yield* processor.run(
						'show_source',
						{ source: idFor('sheet.xlsx') },
						ShowSourceOutput
					);
					expect(shownXlsx.html).toContain('<h3>Prices</h3><table><tr><th>Code</th>');
					expect(convert.ingested).toEqual(['items.csv', 'memo.docx', 'sheet.xlsx']);

					const bogusId = Schema.decodeUnknownSync(id_of('source_files'))(
						'019c0007-0001-7000-8000-000000009999'
					);
					expect(
						yield* processor
							.run('show_source', { source: bogusId }, ShowSourceOutput)
							.pipe(Effect.flip)
					).toMatchObject({ _tag: 'ActRefused', code: 'not_found', field: 'source' });
					expect(
						yield* intake
							.run('show_source', { source: idFor('notes.txt') }, ShowSourceOutput)
							.pipe(Effect.flip)
					).toBeDefined();
					expect(
						yield* configurator
							.run('show_source', { source: idFor('notes.txt') }, ShowSourceOutput)
							.pipe(Effect.flip)
					).toBeDefined();

					const printed = yield* added(t, processor, 'claim.pdf');
					convert.converted.length = 0;
					const runs = [
						yield* processor.sync_control('documents', 'values', {
							mode: 'export',
							to: 'csv',
							context: { documents: [printed] }
						}),
						yield* processor.sync_control('documents', 'report', {
							mode: 'export',
							to: 'pdf',
							context: { document: printed, language: 'zh' }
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
					const [sheet] = runs;
					if (sheet?.kind !== 'committed') throw new Error(sheet?.kind);
					const [header, ...valueRows] = yield* exported(t, sheet.output.id);
					expect(header).toBe(
						'Document,Document name,Status,Document type,Group,Line,Value name,Value,Unit,Corrected,File,Page'
					);
					expect(valueRows.map((line) => line.replace(/^DOC-\d+-\d+,/, ''))).toEqual([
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
					expect(html.match(/DOC-\d+-\d+/g)).toHaveLength(1);

					const badImport = yield* processor.upload('documents.$import.values', {
						name: 'values.csv',
						mime: 'text/csv',
						bytes: new TextEncoder().encode(
							'Document,Status,Document type,Group,Value name,Corrected\nDOC-1,needs_review,Claim v1,Claim,Code,false\n'
						)
					});
					if (badImport.kind !== 'committed') throw new Error(badImport.kind);
					const importRun = yield* processor.sync_control('documents', 'values', {
						mode: 'import',
						file: badImport.output.id,
						context: { documents: [id] }
					});
					if (importRun.kind !== 'committed') throw new Error(importRun.kind);
					yield* t.run_due();
					const [failedImport] = yield* t.db.read([
						{
							text: 'SELECT state, output FROM sys_run WHERE id = $1',
							params: [importRun.output.id]
						}
					]);
					expect(failedImport?.rows[0]).toMatchObject({
						state: 'succeeded',
						output: {
							findings: [
								expect.objectContaining({
									severity: 'refuse',
									message: 'Documents are added from their files, not from a sheet.'
								})
							]
						}
					});
				})
		);

		it.effect('creates and reads a document sent to a WhatsApp intake envoy', () =>
			Effect.gen(function* () {
				const { t, admin } = yield* people;
				const envoyDocId = Schema.decodeUnknownSync(id_of('documents'))(
					'019c0006-0001-7000-8000-00000000000a'
				);
				const phone = '6590000000';
				const pdfBytes = new TextEncoder().encode('%PDF-1.4 claim');
				ai.answers(claim());
				yield* t.db.write({
					text: "INSERT INTO sys_user (id, email, name, kind, admin, team, phone) VALUES ('op1', 'op1@example.test', 'Operator', 'staff', false, 'processing', $1)",
					params: [phone]
				});
				const desk = yield* created(
					yield* admin.create.sys_envoy([
						{
							name: 'Intake desk',
							audience: 'private',
							policies: ['intake'],
							task: 'Add a document for each set of files someone sends.',
							delegation: 'disabled',
							triage: true,
							group_messages: 'mention_or_reply',
							dm: 'union'
						}
					]),
					'sys_envoy'
				);
				const chat = yield* created(
					yield* admin.create.sys_integration([{ integration: 'whatsapp', name: 'Intake' }]),
					'sys_integration'
				);
				yield* t.db.write({
					text: `UPDATE sys_integration SET status = '{"state":"connected"}'::jsonb WHERE id = $1`,
					params: [chat.id]
				});
				yield* admin.create.sys_envoy_channel([{ envoy: desk.id, integration: chat.id }]);

				const jid = `${phone}@s.whatsapp.net`;
				yield* t.receive(
					chat.id,
					{
						id: 'M1',
						thread: jid,
						sent_at: t.clock.now(),
						from: { handle: jid, name: 'Operator' },
						group: false,
						text: `create ${JSON.stringify([
							{
								id: envoyDocId,
								document_type_id: CLAIM,
								sources: [
									{
										title: 'claim.pdf',
										file: { id: '$FILE', name: 'claim.pdf', mime: 'application/pdf' }
									}
								]
							}
						])}`,
						invocation: 'direct',
						attachments: [
							{ name: 'claim.pdf', mime: 'application/pdf', bytes: pdfBytes.byteLength, bin: 0 }
						]
					},
					{ bins: [pdfBytes] }
				);
				yield* t.run_due();
				yield* t.settled();
				t.clock.advance('2s');
				yield* t.run_due();
				yield* t.settled();
				t.clock.advance('2s');
				yield* t.run_due();

				expect(yield* documentOf(admin, envoyDocId)).toMatchObject({
					status: 'needs_review',
					title: 'C-7'
				});
			})
		);
	}
);
