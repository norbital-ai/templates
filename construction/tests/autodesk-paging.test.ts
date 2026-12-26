import { Effect, Schema } from 'effect';
import { fileURLToPath } from 'node:url';
import {
	committed,
	expect,
	it,
	TestWorkspace,
	type TestOptions
} from '@norbital-ai/fuselage-cli/test';
import { accPage, alreadySeenAtWatermark } from '../src/integration/autodesk_acc/paging.js';
import { fixtureId } from './test-runtime.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const PATH = '/construction/sheets/v1/projects/acc-paging/sheets';
const SCHED_PATH = '/construction/schedule/v1/projects/acc-paging/activities';

const Asked = Schema.Struct({
	method: Schema.optional(Schema.String),
	path: Schema.String,
	query: Schema.optional(
		Schema.Struct({
			limit: Schema.optional(Schema.NumberFromString),
			offset: Schema.optional(Schema.NumberFromString),
			updatedSince: Schema.optional(Schema.String)
		})
	)
});

const sheet = (i: number, updatedAt = '2026-06-01T02:00:00.000Z') => ({
	id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
	number: `A-${String(i).padStart(4, '0')}`,
	versionSet: {
		id: '00000000-0000-4000-9000-000000000001',
		name: 'Tender Set',
		issuanceDate: '2026-06-01',
		deleted: false
	},
	createdAt: '2026-06-01T02:00:00.000Z',
	createdBy: 'SYN1',
	createdByName: 'Synthetic Author',
	updatedAt,
	updatedBy: 'SYN1',
	updatedByName: 'Synthetic Author',
	title: `Synthetic sheet ${i}`,
	uploadFileName: 'synthetic.pdf',
	uploadId: '00000000-0000-4000-a000-000000000001',
	tags: [],
	paperSize: [3024, 2160],
	isCurrent: true,
	deleted: false,
	deletedAt: null,
	deletedBy: null,
	deletedByName: null,
	viewable: { urn: 'urn:adsk.viewing:fs.file:synthetic', guid: '00000000-synthetic' },
	collection: null
});

const answer = (total: number, limit: number, offset: number) => {
	if (!Number.isInteger(limit) || limit < 1 || limit > 100)
		return { status: 400, body: { title: 'ERR_BAD_INPUT', detail: 'limit must be 1 to 100' } };
	const page = Array.from({ length: total }, (_, i) => sheet(i + 1)).slice(offset, offset + limit);
	const url = (at: number) =>
		`https://developer.api.autodesk.com${PATH}?limit=${limit}&offset=${at}`;
	return {
		status: 200,
		body: {
			results: page,
			pagination: {
				limit,
				offset,
				previousUrl: offset === 0 ? null : url(Math.max(0, offset - limit)),
				nextUrl: offset + page.length < total ? url(offset + limit) : null,
				totalResults: total
			}
		}
	};
};

const fakeHttp: NonNullable<TestOptions['providers']>[number] = {
	driver: 'http',
	id: 'fake-http',
	label: 'Fake HTTP',
	setup: { kind: 'form', steps: [], fields: [] },
	async open(ctx) {
		return {
			async pair() {
				await ctx.credentials.write(new Map([['credential', { access_token: 'syn-acc-token' }]]));
				await ctx.status({ state: 'connected' });
			},
			async close() {}
		};
	}
};

it.effect(
	'accPage deduplicates same-watermark siblings and skips local project lookup when local_unchanged is true',
	() =>
		Effect.gen(function* () {
			const pid = fixtureId('projects', '019f0100-0001-7000-8000-000000000001');
			expect(
				alreadySeenAtWatermark(
					'item-1',
					'2026-06-01T02:00:00.000Z',
					'2026-06-01T02:00:00.000Z',
					new Set(['item-1'])
				)
			).toBe(true);
			expect(
				alreadySeenAtWatermark(
					'item-2',
					'2026-06-01T02:00:00.000Z',
					'2026-06-01T02:00:00.000Z',
					new Set(['item-1'])
				)
			).toBe(false);

			let linkedCalls = 0;
			const linked = Effect.sync(() => {
				linkedCalls += 1;
				return [{ id: pid, acc: 'acc-1' }];
			});

			const rows = [
				{ $id: 'item-1', $version: '2026-06-01T02:00:00.000Z' },
				{ $id: 'item-2', $version: '2026-06-01T02:00:00.000Z' }
			];
			const first = yield* accPage({ cursor: null, local_unchanged: false }, linked, () =>
				Effect.succeed({ rows, count: 2, more: false, newest: '2026-06-01T02:00:00.000Z' })
			);
			expect(linkedCalls).toBe(1);
			expect(first.rows.map((r) => r.$id)).toEqual(['item-1', 'item-2']);

			const second = yield* accPage({ cursor: first.cursor, local_unchanged: true }, linked, () =>
				Effect.succeed({ rows, count: 2, more: false, newest: '2026-06-01T02:00:00.000Z' })
			);
			expect(linkedCalls).toBe(1);
			expect(second.rows).toEqual([]);
		})
);

it.layer(
	TestWorkspace.layer({
		root,
		now: '2026-06-15T06:00:00.000Z',
		providers: [fakeHttp]
	})
)('autodesk paging and sync resilience', (it) => {
	it.effect(
		'pages within Autodesk limits, deduplicates quiet polls, and pushes schedule progress with If-Match',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const setup = yield* admin.transaction([
					admin.create.projects([
						{
							project_name: 'Synthetic Paging Tower',
							project_number: 'SPT-001',
							project_role: 'main_contractor',
							autodesk_project_id: 'acc-paging',
							currency: 'SGD'
						}
					]),
					admin.create.sys_integration([
						{ integration: 'autodesk_acc', name: 'Autodesk ACC', owner: null }
					])
				]);
				const acc = committed(setup).of('sys_integration').id;

				let total = 200;
				let remotePercent = 30;
				let asked: { readonly limit: number; readonly offset: number; readonly since: boolean }[] =
					[];
				const scheduleMethods: string[] = [];

				t.fakes.links.answer = (_instance, raw) => {
					const request = Schema.decodeUnknownOption(Asked)(raw);
					if (request._tag === 'None') return Effect.succeed({ status: 200, body: { data: [] } });
					const { path, method, query } = request.value;
					if (path === PATH) {
						const limit = query?.limit ?? 100;
						const offset = query?.offset ?? 0;
						asked.push({ limit, offset, since: query?.updatedSince !== undefined });
						return Effect.succeed(answer(total, limit, offset));
					}
					if (path === SCHED_PATH) {
						return Effect.succeed({
							status: 200,
							body: {
								results: [
									{
										id: 'acc-act-99',
										code: 'ACC-99',
										name: 'Roof Framing',
										startDate: '2026-06-20',
										finishDate: '2026-07-05',
										percentComplete: remotePercent,
										updatedAt: '2026-06-15T04:00:00.000Z'
									}
								]
							}
						});
					}
					if (path === `${SCHED_PATH}/acc-act-99`) {
						scheduleMethods.push(method ?? 'GET');
						if (method === 'PATCH') {
							remotePercent = 80;
							return Effect.succeed({
								status: 200,
								body: { id: 'acc-act-99', percentComplete: 80 }
							});
						}
						return Effect.succeed({
							status: 200,
							body: { id: 'acc-act-99', percentComplete: remotePercent }
						});
					}
					return Effect.succeed({ status: 200, body: { data: [] } });
				};

				yield* t.integrations.pair(acc, { access_token: 'syn-acc-token' });
				const readSheets = () => {
					asked = [];
					return t.syncs.read('project_files.sync.autodesk_files', { instance: acc });
				};

				yield* readSheets();
				expect(asked).toEqual([
					{ limit: 100, offset: 0, since: false },
					{ limit: 100, offset: 100, since: false }
				]);
				const files = () =>
					admin.query
						.project_files({ name: 'default', limit: 500 })
						.pipe(Effect.map((page) => page.rows));
				const first = yield* files();
				expect(first).toHaveLength(200);
				expect(new Set(first.map((row) => row['current_version']))).toEqual(
					new Set(['Tender Set'])
				);

				const revisionsBeforeQuiet = new Map(first.map((r) => [r.id, r.revision] as const));
				yield* readSheets();
				const afterQuiet = yield* files();
				expect(afterQuiet).toHaveLength(200);
				expect(afterQuiet.every((r) => revisionsBeforeQuiet.get(r.id) === r.revision)).toBe(true);

				total = 250;
				yield* readSheets();
				expect(asked).toEqual([
					{ limit: 100, offset: 0, since: true },
					{ limit: 100, offset: 100, since: true },
					{ limit: 100, offset: 200, since: true }
				]);
				expect(yield* files()).toHaveLength(250);

				yield* t.syncs.read('tasks.sync.autodesk_schedule', { instance: acc });
				const syncedTask = (yield* admin.query.tasks({
					name: 'row',
					where: { task_code: { eq: 'ACC-99' } },
					limit: 1
				})).rows[0];
				if (!syncedTask) throw new Error('Expected synced ACC-99 task');
				expect(syncedTask.progress_pct).toBe('30');

				const updated = yield* admin.update.tasks([
					{
						target: { id: syncedTask.id, revision: syncedTask.revision },
						set: { progress_pct: '80' }
					}
				]);
				expect(updated.kind).toBe('committed');
				yield* t.syncs.deliver();
				expect(scheduleMethods).toContain('PATCH');
			})
	);
});
