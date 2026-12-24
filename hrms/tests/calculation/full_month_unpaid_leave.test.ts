// A wholly unpaid month across proration bases (CALENDAR_DAYS, DAY_RATE, WORKING_DAYS) and behind an attendance cutoff:
// it takes its own days, leaves the days before it to the next month with pay and keeps overtime already earned; over
// several months, at an exit, and when days are deleted or keyed after the month is closed.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import type { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf, objectValue } from '../../src/lib/reads.ts';
import { carriedFor, dates, ownLines, pay, run, slip } from '../pay_kit.ts';
import {
	RESIGNED,
	ENTITY,
	WORK,
	leaveCreate,
	pack,
	packTerms,
	storedQuery,
	syncAll,
	uuid,
	wholeDays,
	workspace
} from '../kit.ts';

const EMPLOYMENT = idOf('employment', uuid(6));
const SALARY = 3100;
const ALLOWANCE = 300;
type Seed = ReturnType<typeof pack>;

const weekdays = (month: string, exclude: readonly string[] = []) =>
	dates(month).filter(
		(date) => ![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay()) && !exclude.includes(date)
	);

const withCutoff = (base: Seed, pay_cutoff_day: number): Seed => ({
	...base,
	pay_group: (base.pay_group ?? []).map((row) => ({
		...row,
		payment_schedule: { ...objectValue(row.payment_schedule), pay_cutoff_day }
	}))
});

const fileLeave = (t: Kit, catalog_code: string, days: readonly string[]) =>
	t.as(t.admin).pipe(
		Effect.andThen((caller) =>
			caller.act({
				'leave_catalog_entry.create': [
					leaveCreate({
						entity_id: ENTITY,
						employment_id: EMPLOYMENT,
						catalog_code,
						days: wholeDays(...days)
					})
				]
			})
		),
		Effect.andThen(t.run_due())
	);

const checkpoint = (breakdown: PayslipBreakdown, code: string) =>
	breakdown.checkpoints.find((row) => row.code === code)?.value ?? Number.NaN;

describe('full-period 0-eligible-day unpaid leave', () => {
	it.live(
		'clears 100% of basic pay and prorated allowances on CALENDAR_DAYS (with weekends), preserves protected public holidays on approved full-month NPL, and keeps partial months prorated by missed days',
		() => {
			const MAY_HOLIDAYS = ['2026-05-01', '2026-05-27'];
			const seed = pack(
				'ZH',
				'Asia/Kuala_Lumpur',
				{ ...packTerms(SALARY, 'MANUAL_LABOUR'), allowances: { SUA: { amount: ALLOWANCE } } },
				{},
				[],
				MAY_HOLIDAYS.map((date) => ({ date, kind: 'PUBLIC_HOLIDAY' as const }))
			);
			const fullApr = weekdays('2026-04');
			const fullMay = weekdays('2026-05', MAY_HOLIDAYS);
			return Effect.gen(function* () {
				// Holiday-free month: full-month NPL clears all weekdays + weekends and prorated allowances to 0
				const noHolidayFull = yield* Effect.gen(function* () {
					const t = yield* TestWorkspace;
					yield* fileLeave(t, 'NPL', fullApr);
					yield* run(t, '2026-04');
					return yield* slip(t, '2026-04');
				}).pipe(Effect.provide(workspace({ seed, now: '2026-04-25T02:00:00.000Z' })));
				assert.equal(checkpoint(noHolidayFull.breakdown, 'PAID_BASIC'), 0);
				assert.equal(
					noHolidayFull.breakdown.lines.find((line) => line.code === 'SUA'),
					undefined
				);
				assert.equal(noHolidayFull.net, 0);

				// Full-month approved NPL with two protected holidays: clears weekends, preserves 2 PH days
				const full = yield* Effect.gen(function* () {
					const t = yield* TestWorkspace;
					yield* fileLeave(t, 'NPL', fullMay);
					yield* run(t, '2026-05');
					return yield* slip(t, '2026-05');
				}).pipe(Effect.provide(workspace({ seed, now: '2026-05-25T02:00:00.000Z' })));
				assert.equal(checkpoint(full.breakdown, 'PAID_BASIC'), 200);
				assert.ok(full.net > 0);

				// Partial month: 18 NPL days + 1 paid ANNUAL_LEAVE day does NOT zero weekends
				const partial = yield* Effect.gen(function* () {
					const t = yield* TestWorkspace;
					yield* syncAll(t);
					yield* fileLeave(t, 'NPL', fullMay.slice(0, -1));
					yield* fileLeave(t, 'ANNUAL_LEAVE', fullMay.slice(-1));
					yield* run(t, '2026-05');
					return yield* slip(t, '2026-05');
				}).pipe(Effect.provide(workspace({ seed, now: '2026-05-25T02:00:00.000Z' })));
				assert.ok(
					checkpoint(partial.breakdown, 'PAID_BASIC') > 200,
					`1 paid day keeps weekend pay beyond 2 PHs: ${checkpoint(partial.breakdown, 'PAID_BASIC')}`
				);
				assert.ok((partial.breakdown.lines.find((line) => line.code === 'SUA')?.amount ?? 0) > 0);
			});
		}
	);

	it.live('clears 100% of basic pay on DAY_RATE and WORKING_DAYS jurisdictions too', () =>
		Effect.gen(function* () {
			const dailySeed = pack('ZD', 'Asia/Jakarta', packTerms(10_000_000), {}, [], []);
			const dailySlip = yield* Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* fileLeave(t, 'NPL', weekdays('2026-04'));
				yield* run(t, '2026-04');
				return yield* slip(t, '2026-04');
			}).pipe(Effect.provide(workspace({ seed: dailySeed, now: '2026-04-25T02:00:00.000Z' })));
			assert.equal(checkpoint(dailySlip.breakdown, 'PAID_BASIC'), 0);

			const workingSeed = pack('ZW', 'Asia/Singapore', packTerms(4000), {}, [], []);
			const workingSlip = yield* Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* fileLeave(t, 'NPL', weekdays('2026-04'));
				yield* run(t, '2026-04');
				return yield* slip(t, '2026-04');
			}).pipe(Effect.provide(workspace({ seed: workingSeed, now: '2026-04-25T02:00:00.000Z' })));
			assert.equal(checkpoint(workingSlip.breakdown, 'PAID_BASIC'), 0);
		})
	);

	it.live(
		'with a 21st cutoff: May takes 1–31 May and pays the overtime earned on 22 Apr, and June takes the Apr 23–30 days May could not',
		() => {
			const MAY_HOLIDAYS = ['2026-05-01', '2026-05-27'];
			const seed = withCutoff(
				pack(
					'ZH',
					'Asia/Kuala_Lumpur',
					packTerms(SALARY, 'MANUAL_LABOUR'),
					{},
					[{ date: '2026-04-22', shift: WORK, hours: 10, overtime: 2 }],
					MAY_HOLIDAYS.map((date) => ({ date, kind: 'PUBLIC_HOLIDAY' as const }))
				),
				21
			);
			const aprTail = weekdays('2026-04').filter((date) => date >= '2026-04-23');
			const fullMay = weekdays('2026-05', MAY_HOLIDAYS);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				// the system's first run is May: Apr 23–30 has no April run of its own to count in
				yield* fileLeave(t, 'NPL', [...aprTail, ...fullMay]);
				yield* pay(t, '2026-05');
				const maySlip = yield* slip(t, '2026-05');
				// May basic preserves only the 2 protected public holidays (2 × RM100), and earned Apr 22 overtime stays payable
				assert.equal(checkpoint(maySlip.breakdown, 'PAID_BASIC'), 200);
				assert.ok(
					(maySlip.breakdown.lines.find((line) => line.code === 'OVERTIME')?.amount ?? 0) > 0,
					'prior-window earned OT must stay payable'
				);
				assert.ok(maySlip.net > 0);

				// June takes Apr 23–30 alone, and never May 21–31 again
				yield* pay(t, '2026-06');
				const junOwn = yield* ownLines(t, '2026-06');
				const aprDayRate = Number((SALARY / 30).toFixed(2));
				assert.equal(junOwn['NPL/EMPLOYEE'], -Number((aprTail.length * aprDayRate).toFixed(2)));
				assert.deepEqual(yield* carriedFor(t, '2026-06', '2026-05'), {});
			}).pipe(Effect.provide(workspace({ seed, now: '2026-06-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'defers prior-window unpaid slots across two consecutive full-unpaid months (Feb + Mar) into April',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			const janTail = weekdays('2026-01').filter((date) => date >= '2026-01-21');
			const fullFeb = weekdays('2026-02');
			const fullMar = weekdays('2026-03');
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				// the system's first run is February: Jan 21–31 has no January run of its own to count in
				yield* fileLeave(t, 'NPL', [...janTail, ...fullFeb, ...fullMar]);
				yield* pay(t, '2026-02');
				yield* pay(t, '2026-03');
				assert.equal(checkpoint((yield* slip(t, '2026-02')).breakdown, 'PAID_BASIC'), 0);
				assert.equal(checkpoint((yield* slip(t, '2026-03')).breakdown, 'PAID_BASIC'), 0);
				// April picks up Jan 21–31 at Jan's ÷31 rate; Feb 21–28 and Mar 21–31 were their own months'
				yield* pay(t, '2026-04');
				const aprOwn = yield* ownLines(t, '2026-04');
				assert.equal(aprOwn['NPL/EMPLOYEE'], -Number((janTail.length * (SALARY / 31)).toFixed(2)));
			}).pipe(Effect.provide(workspace({ seed, now: '2026-04-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'an early return after a wholly unpaid May is closed: 21–22 May stay May’s, and June gives back 25–29 May',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			const fullMay = weekdays('2026-05');
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-04');
				yield* fileLeave(t, 'NPL', fullMay);
				yield* pay(t, '2026-05');
				assert.equal(checkpoint((yield* slip(t, '2026-05')).breakdown, 'PAID_BASIC'), 0);

				// Delete 25–29 May slots (employee returned early): May is no longer full-unpaid
				const { leave_catalog_entry, leave_catalog_entry_day } = yield* storedQuery(t, {
					leave_catalog_entry: { limit: 1 },
					leave_catalog_entry_day: { limit: 200 }
				});
				const entry = leave_catalog_entry.rows[0];
				assert.ok(entry !== undefined);
				const toDelete = leave_catalog_entry_day.rows.filter(
					(row) => row.incurred_on >= '2026-05-25'
				);
				yield* (yield* t.as(t.admin)).act({
					'leave_catalog_entry.update': [
						{
							target: entry,
							set: {
								leave_catalog_entry_day: {
									delete: toDelete.map(({ id, revision }) => ({ id, revision }))
								}
							}
						}
					]
				});
				yield* t.run_due();

				// June carries what May gives back, 25–29 May and the weekends, and does not take 21–22 May again
				yield* pay(t, '2026-06');
				const mayCarried = yield* carriedFor(t, '2026-06', '2026-05');
				const keptDays = fullMay.filter((d) => d < '2026-05-25');
				const expectedMayNpl = Number((keptDays.length * (SALARY / 31)).toFixed(2));
				assert.equal(
					Number((mayCarried['NPL/EMPLOYEE'] ?? 0).toFixed(2)),
					Number((SALARY - expectedMayNpl).toFixed(2))
				);
				const junOwn = yield* ownLines(t, '2026-06');
				assert.equal(junOwn['NPL/EMPLOYEE'], undefined);
			}).pipe(Effect.provide(workspace({ seed, now: '2026-06-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'21–31 May NPL keyed after May is closed leaves May wholly unpaid, and June takes the Apr 21–30 days May gives back',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			const aprTail = weekdays('2026-04').filter((date) => date >= '2026-04-21');
			const mayFirst = weekdays('2026-05').filter((date) => date <= '2026-05-20');
			const mayTail = weekdays('2026-05').filter((date) => date >= '2026-05-21');
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				// the system's first run is May: Apr 21–30 has no April run of its own to count in
				yield* fileLeave(t, 'NPL', [...aprTail, ...mayFirst]);
				yield* pay(t, '2026-05');
				// Originally May was partial (deducted Apr 21–30 + May 1–20)
				assert.ok(checkpoint((yield* slip(t, '2026-05')).breakdown, 'PAID_BASIC') > 0);

				// Late entry of May 21–31 NPL after May is closed
				yield* fileLeave(t, 'NPL', mayTail);

				// June recalculates May to PAID_BASIC = 0 (carrying remaining May NPL) and takes released Apr 21–30 in June
				yield* pay(t, '2026-06');
				const junOwn = yield* ownLines(t, '2026-06');
				const aprDayRate = Number((SALARY / 30).toFixed(2));
				assert.equal(junOwn['NPL/EMPLOYEE'], -Number((aprTail.length * aprDayRate).toFixed(2)));
				// Net total NPL across May own + Jun carried(May) + Jun own = full May (3100) + Apr tail!
				const mayOwn = yield* ownLines(t, '2026-05');
				const mayCarried = yield* carriedFor(t, '2026-06', '2026-05');
				const totalMayNpl = Number(
					((mayOwn['NPL/EMPLOYEE'] ?? 0) + (mayCarried['NPL/EMPLOYEE'] ?? 0)).toFixed(2)
				);
				assert.equal(totalMayNpl, -SALARY);
			}).pipe(Effect.provide(workspace({ seed, now: '2026-06-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'the last payslip of someone whose last month is wholly unpaid takes every day left: April’s late ones as April’s, and May',
		() => {
			const base = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			const seed: Seed = {
				...base,
				employment: (base.employment ?? []).map((row) => ({
					...row,
					effective_range: { from: '2025-01-01', to: '2026-05-31' },
					ending: RESIGNED
				}))
			};
			const aprTail = weekdays('2026-04').filter((date) => date >= '2026-04-21');
			const fullMay = weekdays('2026-05');
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-04');
				yield* fileLeave(t, 'NPL', [...aprTail, ...fullMay]);
				yield* pay(t, '2026-05');
				assert.equal(checkpoint((yield* slip(t, '2026-05')).breakdown, 'PAID_BASIC'), 0);
				assert.equal((yield* ownLines(t, '2026-05'))['NPL/EMPLOYEE'], -SALARY);
				const aprDayRate = Number((SALARY / 30).toFixed(2));
				assert.equal(
					(yield* carriedFor(t, '2026-05', '2026-04'))['NPL/EMPLOYEE'],
					-Number((aprTail.length * aprDayRate).toFixed(2))
				);
			}).pipe(Effect.provide(workspace({ seed, now: '2026-06-05T02:00:00.000Z' })));
		}
	);
});
