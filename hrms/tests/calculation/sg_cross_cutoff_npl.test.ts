// A no-pay day counts in the month it was taken, however late it is keyed (CPF Board: wages of a calendar month are less
// the no-pay leave taken in that month): its divisor is that month's working days (MOM EA s.20A, e.g. Oct /22, not
// Nov /21), and its CPF and SDL are that month's. The next run carries the difference.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { idOf, objectValue } from '../../src/lib/reads.ts';
import { carriedFor, monthTotals, ownLines, pay, slip } from '../amendment_kit.ts';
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

const sgSeed = (salary: number, exitOn?: string, status = 'FOREIGNER'): Seed => {
	const base = withCutoff(
		pack(
			'SG',
			'Asia/Singapore',
			{
				...packTerms(salary),
				residency_status: status,
				...(status === 'FOREIGNER' ? { work_authorisation_category: 'EMPLOYMENT_PASS' } : {})
			},
			{ nationality: status === 'FOREIGNER' ? 'MY' : 'SG' },
			[],
			[]
		),
		21
	);
	return exitOn === undefined ? base : withExit(base, exitOn, false);
};

describe('Singapore no-pay leave past the attendance cutoff', () => {
	it.live(
		'counts a late October no-pay day in October: its divisor, its SDL, and a line tagged October',
		() => {
			const seed = sgSeed(4000, '2026-11-18');
			return Effect.gen(function* () {
				// Oct 2026 has 22 Mon-Fri working days; Nov 2026 has 21 Mon-Fri working days.
				// S$4,000/mo leaver exiting 18 Nov (13 worked / 8 unworked -> basic 2,476.19):
				// 23 Oct keyed after Oct is paid (1/22 * 4000 = 181.82, October's) and 6 Nov (1/21 * 4000 = 190.48).
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-10');

				// 23 Oct keyed after October is PAID, plus 6 Nov in November
				yield* fileLeave(t, wholeDays('2026-10-23'));
				yield* fileLeave(t, wholeDays('2026-11-06'));

				yield* pay(t, '2026-11');
				assert.equal((yield* ownLines(t, '2026-11'))['NPL/EMPLOYEE'], -190.48);
				// October's SDL: 0.25% of 4,000 paid, 0.25% of 3,818.18 due
				assert.deepEqual(yield* carriedFor(t, '2026-11', '2026-10'), {
					'NPL/EMPLOYEE': -181.82,
					'SDL_EMPLOYER/EMPLOYER': -0.45
				});
				const nov = yield* slip(t, '2026-11');
				// Prorated basic 4000 - (8/21)*4000 = 2476.19; net = 2476.19 - 190.48 - 181.82 = 2103.89
				assert.equal(nov.net, 2103.89);
				const sdl = nov.breakdown.statutory.find((row) => row.code === 'SDL');
				assert.equal(sdl?.employer, 5.71); // November's own: 0.25% of 2,285.71

				yield* assertCleanOracle(t, '2026-11-30');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-11-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'prices a late February half-day at Feb /20, carries it in March and refunds it as February when deleted',
		() => {
			const seed = sgSeed(4000);
			return Effect.gen(function* () {
				// Feb 2026 has 20 Mon-Fri working days (4000/20 = 200/day -> 0.5d = 100.00).
				// Mar 2026 has 22 Mon-Fri working days (4000/22 = 181.818... -> 0.5d = 90.91).
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-02');

				// 0.5d on 24 Feb keyed after Feb is PAID + 0.5d on 4 Mar
				yield* fileLeave(t, [{ date: '2026-02-24', part: 'AM' }]);
				yield* fileLeave(t, [{ date: '2026-03-04', part: 'PM' }]);

				yield* pay(t, '2026-03');
				assert.equal((yield* ownLines(t, '2026-03'))['NPL/EMPLOYEE'], -90.91); // Mar 0.5/22
				assert.equal((yield* carriedFor(t, '2026-03', '2026-02'))['NPL/EMPLOYEE'], -100); // Feb 0.5/20

				// Delete the 24 Feb entry after March is PAID -> April refunds exact +100.00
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
				assert.equal((yield* carriedFor(t, '2026-04', '2026-02'))['NPL/EMPLOYEE'], 100);
				assert.deepEqual(yield* carriedFor(t, '2026-04', '2026-03'), {});
				yield* assertCleanOracle(t, '2026-04-30');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-04-25T02:00:00.000Z' })));
		}
	);

	it.live('leaves every month with the wages, CPF and SDL the same day on record would', () => {
		const months = (keyed: 'on record' | 'late') =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				if (keyed === 'on record') yield* fileLeave(t, wholeDays('2026-10-23'));
				yield* pay(t, '2026-10');
				if (keyed === 'late') yield* fileLeave(t, wholeDays('2026-10-23'));
				yield* pay(t, '2026-11');
				yield* assertCleanOracle(t, '2026-11-30');
				return yield* monthTotals(t);
			}).pipe(
				Effect.provide(
					workspace({ seed: sgSeed(4000, undefined, 'CITIZEN'), now: '2026-11-25T02:00:00.000Z' })
				)
			);
		return Effect.gen(function* () {
			const onRecord = yield* months('on record');
			assert.notEqual(Object.keys(onRecord).filter((key) => key.includes('CPF')).length, 0);
			assert.deepEqual(yield* months('late'), onRecord);
		});
	});
});
