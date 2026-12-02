// Regression tests for Singapore WORKING_DAYS cross-cutoff unpaid-leave divisor (MOM EA s.20A):
// a prior-month walk-in unpaid-leave day carried across a mid-month cutoff must be divided by
// the working days of the calendar month the leave occurred in (e.g. Oct /22), not the run month (Nov /21).
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { idOf, objectValue } from '../../src/lib/reads.ts';
import { carriedFor, ownLines, pay, slip } from '../amendment_kit.ts';
import { verify } from '../integrity_oracle.ts';
import {
	ENTITY,
	leaveCreate,
	pack,
	packTerms,
	storedQuery,
	storedReader,
	syncAll,
	uuid,
	wholeDays,
	workspace
} from '../kit.ts';

const EMPLOYMENT = idOf('employment', uuid(6));
type Seed = ReturnType<typeof pack>;

const withCutoff = (base: Seed, pay_cutoff_day: number): Seed => ({
	...base,
	pay_group: (base.pay_group ?? []).map((row) => ({
		...row,
		payment_schedule: { ...objectValue(row.payment_schedule), pay_cutoff_day }
	}))
});

const withExit = (base: Seed, to: string, encash_leave = false): Seed => ({
	...base,
	employment: (base.employment ?? []).map((row) => ({
		...row,
		effective_range: { ...objectValue(row.effective_range), to },
		encash_leave,
		exit_ground: 'RESIGNATION'
	}))
});

const fileLeave = (t: Kit, days: readonly { date: string; part: 'AM' | 'PM' }[]) =>
	t.as(t.admin).pipe(
		Effect.andThen((caller) =>
			caller.act({
				'leave_catalog_entry.create': [
					leaveCreate({
						entity_id: ENTITY,
						employment_id: EMPLOYMENT,
						catalog_code: 'NPL',
						days
					})
				]
			})
		),
		Effect.andThen(t.run_due())
	);

const assertCleanOracle = (t: Kit, today: string) =>
	Effect.gen(function* () {
		yield* syncAll(t);
		const found = yield* verify(storedReader(t), today);
		const hard = found.filter((f) => f.invariant.startsWith('H'));
		assert.deepEqual(hard, []);
	});

const sgSeed = (salary: number, exitOn?: string): Seed => {
	const base = withCutoff(
		pack(
			'SG',
			'Asia/Singapore',
			{
				...packTerms(salary),
				residency_status: 'FOREIGNER',
				work_authorisation_category: 'EMPLOYMENT_PASS'
			},
			{ nationality: 'MY' },
			[],
			[]
		),
		21
	);
	return exitOn === undefined ? base : withExit(base, exitOn, false);
};

describe('Singapore WORKING_DAYS cross-cutoff unpaid-leave divisor (MOM EA s.20A)', () => {
	it.live(
		'prices prior-month walk-in NPL at its own calendar month working days (Oct /22 + Nov /21 = 372.30)',
		() => {
			const seed = sgSeed(4000, '2026-11-18');
			return Effect.gen(function* () {
				// Oct 2026 has 22 Mon-Fri working days; Nov 2026 has 21 Mon-Fri working days.
				// S$4,000/mo leaver exiting 18 Nov (13 worked / 8 unworked -> basic 2,476.19):
				// 23 Oct walk-in keyed after Oct paid (1/22 * 4000 = 181.82) + 6 Nov (1/21 * 4000 = 190.48) = 372.30.
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-10');

				// Walk-in 23 Oct keyed after October is PAID, plus 6 Nov in November
				yield* fileLeave(t, wholeDays('2026-10-23'));
				yield* fileLeave(t, wholeDays('2026-11-06'));

				yield* pay(t, '2026-11');
				const own = yield* ownLines(t, '2026-11');
				// 1/22 * 4000 = 181.82 + 1/21 * 4000 = 190.48 -> -372.30 (NOT 2/21 * 4000 = -380.95)
				assert.equal(own['NPL/EMPLOYEE'], -372.3);
				const nov = yield* slip(t, '2026-11');
				// Prorated basic 4000 - (8/21)*4000 = 2476.19; net = 2476.19 - 372.30 = 2103.89
				assert.equal(nov.net, 2103.89);
				const sdl = nov.breakdown.statutory.find((row) => row.code === 'SDL');
				assert.equal(sdl?.employer, 5.26); // round(0.0025 * 2103.89) = 5.26

				yield* assertCleanOracle(t, '2026-11-30');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-11-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'prices Feb (20 workdays) walk-in half-day carried into Mar (22 workdays) at Feb /20 and amends cleanly on delete',
		() => {
			const seed = sgSeed(4000);
			return Effect.gen(function* () {
				// Feb 2026 has 20 Mon-Fri working days (4000/20 = 200/day -> 0.5d = 100.00).
				// Mar 2026 has 22 Mon-Fri working days (4000/22 = 181.818... -> 0.5d = 90.91).
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-02');

				// Walk-in 0.5d on 24 Feb keyed after Feb is PAID + 0.5d on 4 Mar
				yield* fileLeave(t, [{ date: '2026-02-24', part: 'AM' }]);
				yield* fileLeave(t, [{ date: '2026-03-04', part: 'PM' }]);

				yield* pay(t, '2026-03');
				const own = yield* ownLines(t, '2026-03');
				assert.equal(own['NPL/EMPLOYEE'], -190.91); // -(100.00 Feb 0.5/20 + 90.91 Mar 0.5/22)

				// Delete the 24 Feb walk-in entry after March is PAID -> April refunds exact +100.00
				const found = yield* storedQuery(t, {
					leave_catalog_entry: {
						where: { employment_id: { eq: EMPLOYMENT } },
						limit: 50
					},
					leave_catalog_entry_day: { limit: 50 }
				});
				const febSlot = found.leave_catalog_entry_day.rows.find(
					(d) => d.incurred_on === '2026-02-24'
				);
				assert.ok(febSlot !== undefined);
				const febEntry = found.leave_catalog_entry.rows.find(
					(e) => e.id === febSlot.leave_entry_id
				);
				assert.ok(febEntry !== undefined);
				yield* (yield* t.as(t.admin)).act({
					'leave_catalog_entry.delete': [{ target: febEntry }]
				});
				yield* t.run_due();

				yield* pay(t, '2026-04');
				const carried = yield* carriedFor(t, '2026-04', '2026-03');
				assert.equal(carried['NPL/EMPLOYEE'], 100);
				yield* assertCleanOracle(t, '2026-04-30');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-04-25T02:00:00.000Z' })));
		}
	);
});
