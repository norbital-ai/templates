// A pay group after it has paid: a period the old group paid is worked out on that group and carried by the new one,
// and a pay day corrected after a closed run moves only the cycles still to come.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { idOf } from '../../src/lib/reads.ts';
import { carriedFor, overtimeKeyed, pay, rosteredNeutral as rostered, run } from '../pay_kit.ts';
import { EMPLOYMENT, PAY_GROUP, current, storedQuery, uuid, workspace } from '../kit.ts';

const GROUP_B = uuid(908);

describe('a change of pay group', () => {
	/** The company pays monthly on group A to February, and on a second group from the first of March. */
	const movedGroup = () => {
		const seed = rostered(['2026-02', '2026-03']);
		const [group] = seed.pay_group ?? [];
		assert.ok(group !== undefined);
		return {
			...seed,
			pay_group: [group, { ...group, id: GROUP_B, name: 'Monthly, from March' }],
			// the move is a change of terms from the first of March: one row holding the new group
			contract_terms: [
				...(seed.contract_terms ?? []),
				{
					id: uuid(907),
					employment_id: EMPLOYMENT,
					effective_from: '2026-03-01',
					pay_group_id: GROUP_B
				}
			]
		};
	};

	it.live(
		'a period the old group paid is worked out on that group, and the new group carries it',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-02', PAY_GROUP);
				yield* overtimeKeyed(t, '2026-02-10');
				yield* run(t, '2026-03', GROUP_B);
				assert.ok(((yield* carriedFor(t, '2026-03', '2026-02'))['OVERTIME/EMPLOYEE'] ?? 0) > 0);
			}).pipe(Effect.provide(workspace({ seed: movedGroup(), now: '2026-03-20T02:00:00.000Z' })))
	);
});

describe('a pay group with a wrong pay day', () => {
	it.live(
		'corrected after a closed run: that run keeps its pay date and coverage, and the next cycle follows the corrected schedule',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-08');
				yield* (yield* t.as(t.admin)).act({
					'pay_group.update': [
						{
							target: yield* current(t, 'pay_group', idOf('pay_group', PAY_GROUP)),
							set: {
								payment_schedule: {
									frequency: 'MONTHLY',
									business_day: 'PREVIOUS',
									non_working_weekdays: [0, 6],
									short_month: 'LAST_DAY',
									pay_cutoff_day: 1,
									pay_days: [28]
								}
							}
						}
					]
				});
				yield* run(t, '2026-09');
				const { payroll_run } = yield* storedQuery(t, {
					payroll_run: { order_by: { period: 'asc' }, limit: 10 }
				});
				// no day is paid twice and none is skipped
				assert.deepEqual(
					payroll_run.rows.map((row) => [
						String(row.pay_date),
						String(row.salary_coverage.from),
						String(row.salary_coverage.to)
					]),
					[
						['2026-08-25', '2026-08-01', '2026-08-31'],
						['2026-09-28', '2026-09-01', '2026-09-30']
					]
				);
			}).pipe(Effect.provide(workspace({ seed: rostered([]), now: '2026-11-20T02:00:00.000Z' })))
	);
});
