// Late leave uses the original month's working days and contributions. The next run carries the difference.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf, objectValue } from '../../src/lib/reads.ts';
import { carriedFor, cents, ownLines, pay, signed, slip } from '../pay_kit.ts';
import { verify } from '../integrity_oracle.ts';
import {
	ENTITY,
	lawWith,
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
		ending: { kind: 'exit', ground: 'RESIGNATION', encash_leave }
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

/** What was paid for each month, on its own payslip or carried by a later one, signed, by code and party. */
const paidByMonth = (t: Kit) =>
	storedQuery(t, { payslip: { limit: 12 } }).pipe(
		Effect.map(({ payslip }) => {
			const totals = new Map<string, number>();
			for (const row of payslip.rows)
				for (const line of Schema.decodeUnknownSync(PayslipBreakdown)(row.breakdown).lines) {
					const key = `${line.period ?? row.period}/${line.code}/${line.party}`;
					totals.set(key, cents((totals.get(key) ?? 0) + signed(line)));
				}
			return Object.fromEntries([...totals].filter(([, value]) => value !== 0));
		})
	);

const assertCleanOracle = (t: Kit, today: string) =>
	Effect.gen(function* () {
		yield* syncAll(t);
		const found = yield* verify(storedReader(t), today);
		const hard = found.filter((f) => f.invariant.startsWith('H'));
		assert.deepEqual(hard, []);
	});

const workingSeed = (salary: number, exitOn?: string, employeeShare = false): Seed => {
	const base = withCutoff(
		lawWith(pack('ZW', 'Asia/Singapore', packTerms(salary), {}, [], []), {
			statutory_contribution_catalog: {
				TAX: null,
				FUND: {
					lookup: { rate: 0.037 },
					employee_amount: employeeShare
						? 'return ctx.subtotals.ORDINARY_WAGES * 0.04;'
						: 'return 0;'
				}
			}
		}),
		21
	);
	return exitOn === undefined ? base : withExit(base, exitOn, false);
};

describe('Working-day no-pay leave past the attendance cutoff', () => {
	it.live(
		'counts a late October no-pay day in October: its divisor, its employer share, and a line tagged October',
		() => {
			const seed = workingSeed(4000, '2026-11-18');
			return Effect.gen(function* () {
				// Oct 2026 has 22 Mon-Fri working days; Nov 2026 has 21 Mon-Fri working days.
				// 4,000/mo leaver exiting 18 Nov (13 worked / 8 unworked -> basic 2,476.19):
				// 23 Oct keyed after Oct is closed (1/22 * 4000 = 181.82, October's) and 6 Nov (1/21 * 4000 = 190.48).
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-10');

				// 23 Oct keyed after October is closed, plus 6 Nov in November
				yield* fileLeave(t, wholeDays('2026-10-23'));
				yield* fileLeave(t, wholeDays('2026-11-06'));

				yield* pay(t, '2026-11');
				assert.equal((yield* ownLines(t, '2026-11'))['NPL/EMPLOYEE'], -190.48);
				// Employer share falls from 148 to 141.27 at the fictional 3.7% rate.
				assert.deepEqual(yield* carriedFor(t, '2026-11', '2026-10'), {
					'NPL/EMPLOYEE': -181.82,
					'FUND_EMPLOYER/EMPLOYER': -6.73
				});
				const nov = yield* slip(t, '2026-11');
				// Prorated basic 4000 - (8/21)*4000 = 2476.19; net = 2476.19 - 190.48 - 181.82 = 2103.89
				assert.equal(nov.net, 2103.89);
				const fund = nov.breakdown.statutory.find((row) => row.code === 'FUND');
				assert.equal(fund?.employer, 84.57); // 3.7% of November's 2,285.71

				yield* assertCleanOracle(t, '2026-11-30');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-11-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'prices a late February half-day at Feb /20, carries it in March and refunds it as February when deleted',
		() => {
			const seed = workingSeed(4000);
			return Effect.gen(function* () {
				// Feb 2026 has 20 Mon-Fri working days (4000/20 = 200/day -> 0.5d = 100.00).
				// Mar 2026 has 22 Mon-Fri working days (4000/22 = 181.818... -> 0.5d = 90.91).
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-02');

				// 0.5d on 24 Feb keyed after Feb is closed + 0.5d on 4 Mar
				yield* fileLeave(t, [{ date: '2026-02-24', part: 'AM' }]);
				yield* fileLeave(t, [{ date: '2026-03-04', part: 'PM' }]);

				yield* pay(t, '2026-03');
				assert.equal((yield* ownLines(t, '2026-03'))['NPL/EMPLOYEE'], -90.91); // Mar 0.5/22
				assert.equal((yield* carriedFor(t, '2026-03', '2026-02'))['NPL/EMPLOYEE'], -100); // Feb 0.5/20

				// the 24 Feb entry deleted after March is closed: April gives back exactly 100.00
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

	it.live(
		'leaves every month with the wages and contributions the same day on record would',
		() => {
			const months = (keyed: 'on record' | 'late') =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					if (keyed === 'on record') yield* fileLeave(t, wholeDays('2026-10-23'));
					yield* pay(t, '2026-10');
					if (keyed === 'late') yield* fileLeave(t, wholeDays('2026-10-23'));
					yield* pay(t, '2026-11');
					yield* assertCleanOracle(t, '2026-11-30');
					return yield* paidByMonth(t);
				}).pipe(
					Effect.provide(
						workspace({ seed: workingSeed(4000, undefined, true), now: '2026-11-25T02:00:00.000Z' })
					)
				);
			return Effect.gen(function* () {
				const onRecord = yield* months('on record');
				assert.notEqual(Object.keys(onRecord).filter((key) => key.includes('FUND')).length, 0);
				assert.deepEqual(yield* months('late'), onRecord);
			});
		}
	);
});
