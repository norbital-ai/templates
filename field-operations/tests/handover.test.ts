import { Effect, Layer, Schema } from 'effect';
import { Files, Port } from '@norbital-ai/fuselage/engine';
import { createHash } from 'node:crypto';
import { expect, it } from '@effect/vitest';
import { committed, JobResult } from '@norbital-ai/fuselage-cli/test';
import { PlainDate } from '@norbital-ai/fuselage';
import { JOB_CSV_COLUMNS, PHOTO_CSV_COLUMNS } from '../src/lib/handover.js';
import { CONTROLLER, filePhoto, rows, siteWithJob, TestAi, workspace } from './kit.ts';

it.live(
	'bundles multiple selected sites with photos, headered empty CSVs, and distinct filenames',
	() =>
		Effect.gen(function* () {
			const put = new Map<string, string>();
			const blobs = new Map<string, Uint8Array>();
			const t = yield* workspace({
				ports: Layer.merge(
					TestAi,
					Layer.succeed(Files, {
						put: (bytes, meta) =>
							Effect.sync(() => {
								const key = crypto.randomUUID();
								blobs.set(key, bytes);
								put.set(meta.name, new TextDecoder().decode(bytes));
								return {
									key,
									bytes: bytes.byteLength,
									mime: meta.mime,
									sha256: createHash('sha256').update(bytes).digest('hex')
								};
							}),
						get: (key) =>
							Effect.suspend(() => {
								const bytes = blobs.get(key);
								return bytes === undefined
									? Port.unavailable('files', `Missing fixture blob ${key}`)
									: Effect.succeed(bytes);
							}),
						url: (key) => Effect.succeed(`memory://${key}`),
						remove: (key) =>
							Effect.sync(() => {
								blobs.delete(key);
							}),
						download: () => Port.unavailable('files', 'the handover downloads nothing')
					})
				)
			});
			const as = yield* t.as(t.member(CONTROLLER));
			const first = yield* siteWithJob(t);
			committed(yield* filePhoto(as, first.job));
			const secondSite = committed(
				yield* as.create.sites([
					{
						location: { lat: 1.34, lng: 103.77 },
						address: '12 Sample Avenue, Singapore 500001',
						unit_number: '#08-10'
					}
				])
			).of('sites').id;
			committed(
				yield* as.create.job_assignments([
					{
						site_id: secondSite,
						title: 'Handover check — unit 08-10',
						scheduled_for: PlainDate.make('2026-09-26'),
						description: 'Final inspection'
					}
				])
			);

			const outcome = yield* as.run('site_handover', { ids: [first.site, secondSite] }, JobResult);
			expect(outcome.kind).toBe('committed');
			yield* t.run_due();
			const [run] = yield* rows(
				t,
				`SELECT state, output, error FROM sys_run WHERE automation = 'site_handover'`
			);
			expect(run).toMatchObject({ state: 'succeeded', error: null });
			const files = Schema.decodeUnknownSync(
				Schema.Struct({
					files: Schema.Array(
						Schema.Struct({ name: Schema.String, id: Schema.String, mime: Schema.String })
					)
				})
			)(run?.output).files;
			expect(files).toHaveLength(6);
			expect(new Set(files.map((f) => f.name)).size).toBe(6);

			const photoCsvs = [...put.entries()].filter(([name]) => name.endsWith('_photo_evidence.csv'));
			expect(photoCsvs).toHaveLength(2);
			for (const [, content] of photoCsvs) {
				expect(content.split('\r\n')[0]).toBe(PHOTO_CSV_COLUMNS.join(','));
			}
			const populatedPhotoCsv = photoCsvs.find(([, content]) => content.includes('\r\n'));
			const emptyPhotoCsv = photoCsvs.find(([, content]) => !content.includes('\r\n'));
			expect(populatedPhotoCsv).toBeDefined();
			expect(emptyPhotoCsv?.[1]).toBe(PHOTO_CSV_COLUMNS.join(','));

			const jobCsvs = [...put.entries()].filter(([name]) => name.endsWith('_job_assignments.csv'));
			for (const [, content] of jobCsvs) {
				expect(content.split('\r\n')[0]).toBe(JOB_CSV_COLUMNS.join(','));
			}

			const jsons = [...put.entries()].filter(([name]) => name.endsWith('.json'));
			expect(jsons).toHaveLength(2);
			const parsed = jsons.map(([, raw]) =>
				Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(raw)
			);
			expect(parsed).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						schema: 'norbital.field_operations.interoperability.v2',
						job_assignments: [expect.objectContaining({ title: 'Installation — Sample Avenue' })]
					})
				])
			);
		})
);
