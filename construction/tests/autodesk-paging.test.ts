// Autodesk's Sheets API, as documented (aps.autodesk.com, ACC `sheets-sheets-GET`): `limit` takes 1 to 100, `offset` counts
// items, and the answer carries `pagination: { limit, offset, previousUrl, nextUrl, totalResults }` beside `results`.
// The sync asked for 200 a page, which Autodesk refuses, and took any page short of 200 for the last one.
import { Effect, Schema } from 'effect';
import { fileURLToPath } from 'node:url';
import { expect, it } from '@effect/vitest';
import type { TestOptions } from '@norbital-ai/fuselage-cli/test';
import { recordOf, rowsOf, workspace as acquireWorkspace } from './test-runtime.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const PATH = '/construction/sheets/v1/projects/acc-paging/sheets';
const Asked = Schema.Struct({
	path: Schema.String,
	query: Schema.Struct({
		limit: Schema.NumberFromString,
		offset: Schema.NumberFromString,
		updatedSince: Schema.optional(Schema.String)
	})
});
/** One sheet in the documented shape. */
const sheet = (i: number) => ({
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
	updatedAt: '2026-06-01T02:00:00.000Z',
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
/** The listing's answer to one request over `total` sheets. */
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

it.effect('reads an Autodesk listing to its last page, within the limit Autodesk takes', () =>
	Effect.gen(function* () {
		const t = yield* acquireWorkspace({
			root,
			now: '2026-06-15T06:00:00.000Z',
			providers: [fakeHttp]
		});
		const admin = yield* t.as(t.admin);
		const setup = yield* admin.act({
			'projects.create': [
				{
					project_name: 'Synthetic Paging Tower',
					project_number: 'SPT-001',
					project_role: 'main_contractor',
					autodesk_project_id: 'acc-paging',
					currency: 'SGD'
				}
			],
			'sys_integration.create': [{ integration: 'autodesk_acc', name: 'Autodesk ACC', owner: null }]
		});
		if (setup.kind !== 'committed') throw new Error('Setup failed');
		const acc = recordOf(setup.records, 'sys_integration').id;

		// two full pages and no more: only `pagination` tells the second is the last
		let total = 200;
		let asked: { readonly limit: number; readonly offset: number; readonly since: boolean }[] = [];
		t.fakes.links.answer = (_instance, raw) => {
			const request = Schema.decodeUnknownOption(Asked)(raw);
			if (request._tag === 'None' || request.value.path !== PATH)
				return Effect.succeed({ status: 200, body: { data: [] } });
			const { limit, offset, updatedSince } = request.value.query;
			asked.push({ limit, offset, since: updatedSince !== undefined });
			return Effect.succeed(answer(total, limit, offset));
		};
		yield* t.integrations.pair(acc, { access_token: 'syn-acc-token' });
		const read = () => {
			asked = [];
			return t.syncs.read('project_files.sync.autodesk_files', { instance: acc });
		};

		yield* read();
		expect(asked).toEqual([
			{ limit: 100, offset: 0, since: false },
			{ limit: 100, offset: 100, since: false }
		]);
		const files = () =>
			admin
				.query({ project_files: { fields: ['document_number', 'current_version'], limit: 1000 } })
				.pipe(Effect.map((page) => rowsOf(page, 'project_files')));
		const first = yield* files();
		expect(first).toHaveLength(200);
		expect(new Set(first.map((row) => row['current_version']))).toEqual(new Set(['Tender Set']));

		// the next listing starts over at the first item, from the newest change read, and takes a short last page
		total = 250;
		yield* read();
		expect(asked).toEqual([
			{ limit: 100, offset: 0, since: true },
			{ limit: 100, offset: 100, since: true },
			{ limit: 100, offset: 200, since: true }
		]);
		expect(yield* files()).toHaveLength(250);
	}).pipe(Effect.scoped)
);
