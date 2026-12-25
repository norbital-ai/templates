// An entry missing what its form requires is refused, naming it: a case without its row's required inputs, a leave
// entry without a day, or one whose only day is deleted.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import type { JsonObject } from '../../src/lib/contracts.ts';
import { idOf } from '../../src/lib/reads.ts';
import { leaveCreate, pack, refusal, uuid, wholeDays, workspace, packTerms } from '../kit.ts';

const EMPLOYMENT = idOf('employment', uuid(6));
const seed = pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(5000), {}, [], []);
const CASE = 'WORKPLACE_ACCIDENT';
const LEAVE = 'NPL';
const live = workspace({ seed, now: '2026-06-20T02:00:00.000Z' });
const file = (t: Kit, inputs: JsonObject) =>
	t.as(t.admin).pipe(
		Effect.andThen((admin) =>
			admin.create.workplace_case_catalog_entry([
				{
					catalog_code: CASE,
					employment_id: EMPLOYMENT,
					opened_on: PlainDate.make('2026-06-10'),
					inputs
				}
			])
		)
	);

describe('a case', () => {
	it.live(
		'filed without what its form requires is refused naming it, and filed with it stands',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const refused = yield* refusal(file(t, {}));
				assert.equal(refused.key, 'errors.workplace_case_missing_inputs');
				assert.deepEqual(refused.values, { inputs: 'accident_type' });
				assert.equal((yield* file(t, { accident_type: 'INDUSTRIAL' })).kind, 'committed');
			}).pipe(Effect.provide(live))
	);
});

describe('a leave entry', () => {
	it.live('without a day is refused', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const refused = yield* refusal(
				admin.create.leave_catalog_entry([{ employment_id: EMPLOYMENT, catalog_code: LEAVE }])
			);
			assert.equal(refused.key, 'errors.leave_entry_needs_day');
		}).pipe(Effect.provide(live))
	);
	it.live('cannot have its only day deleted', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			yield* admin.create.leave_catalog_entry([
				leaveCreate({
					employment_id: EMPLOYMENT,
					catalog_code: LEAVE,
					days: wholeDays('2026-06-01')
				})
			]);
			const [entry] = (yield* t.stored_query.leave_catalog_entry({ name: 'row', limit: 1 })).rows;
			assert.ok(entry !== undefined);
			const leave_catalog_entry_day = yield* t.stored_query.leave_catalog_entry_day({
				name: 'row',
				where: { leave_entry_id: { eq: entry.id } },
				limit: 10
			});
			const refused = yield* refusal(
				admin.update.leave_catalog_entry([
					{
						target: entry,
						set: { leave_catalog_entry_day: { delete: leave_catalog_entry_day.rows } }
					}
				])
			);
			assert.equal(refused.key, 'errors.leave_entry_needs_day');
		}).pipe(Effect.provide(live))
	);
});
