// Upfront full-year annual leave entitlement with automatic early-exit recovery: when a leave year opens (including
// Year 1), the employee receives the full annual entitlement upfront. If they resign or leave early having taken more
// days than their completed service prorated to the exit date earned, the final payslip automatically recovers the
// excess days (`take_back: true`) and leaves the balance at zero.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { idOf } from '../../src/lib/reads.ts';
import { isJsonObject } from '../../src/lib/foundation.ts';
import { carriedFor, cents, closed, corrected, pay, run, signed, slip } from '../pay_kit.ts';
import {
	EMPLOYMENT,
	ENTITY,
	accountsIn,
	current,
	leaveCreate,
	lawWith,
	ledgerWhole,
	measureOf,
	pack,
	packTerms,
	syncAll,
	uuid,
	wholeDays,
	workspace
} from '../kit.ts';

const STINT = idOf('employment', EMPLOYMENT);
const LEAVE = 'ANNUAL_LEAVE';

const hiredPack = (
	grant: 'immediate' | 'qualifying',
	zone: string,
	monthly: number,
	hiredOn: string
) => {
	const base = lawWith(pack('ZZ', zone, packTerms(monthly), {}, [], []), {
		registered_rule: { ANNUAL_LEAVE_SERVICE: null },
		leave_catalog: {
			ANNUAL_LEAVE: {
				lookup: {
					window: 'SERVICE_YEAR',
					unit: 'DAY',
					days: grant === 'immediate' ? 8 : 7,
					minimum: grant === 'immediate' ? 0 : 3,
					entitlement: `const stint = ctx.subject.employment;
						const exit = get(stint, 'effective_range.to', null);
						if (exit === null) return ctx.lookup.days;
						const months = calendar_completed_months(stint.service_started_on, add_days(exit, 1));
						return months < ctx.lookup.minimum ? 0 : Math.round(months * ctx.lookup.days / 12);`
				}
			}
		}
	});
	return {
		...base,
		employment: (base.employment ?? []).map((row) => ({
			...row,
			service_started_on: hiredOn,
			effective_range: { from: hiredOn, to: null }
		})),
		contract_terms: (base.contract_terms ?? []).map((row) => ({
			...row,
			effective_from: hiredOn
		})),
		statutory_parameters: (base.statutory_parameters ?? []).map((row) => ({
			...row,
			effective_from: hiredOn
		}))
	};
};

const entitled = (t: Kit) =>
	accountsIn(t).pipe(Effect.map((accounts) => measureOf(accounts, 'leave', LEAVE, 'entitled')));

const remaining = (t: Kit) =>
	accountsIn(t).pipe(
		Effect.map(
			(accounts) =>
				measureOf(accounts, 'leave', LEAVE, 'entitled') -
				measureOf(accounts, 'leave', LEAVE, 'used')
		)
	);

const takeLeave = (t: Kit, dates: readonly string[]) =>
	Effect.gen(function* () {
		yield* (yield* t.as(t.admin)).create.leave_catalog_entry([
			leaveCreate({
				employment_id: STINT,
				catalog_code: LEAVE,
				days: wholeDays(...dates)
			})
		]);
		yield* t.run_due();
	});

/** HR keys the exit, and the sync prorates the year to it. */
const resignOn = (t: Kit, hiredOn: string, exitDate: string) =>
	Effect.gen(function* () {
		const target = yield* current(t.stored_query.employment, STINT);
		yield* (yield* t.as(t.admin)).update.employment([
			{
				target,
				set: {
					effective_range: {
						from: PlainDate.unsafe(hiredOn),
						to: PlainDate.unsafe(exitDate)
					},
					ending: {
						kind: 'exit',
						ground: 'RESIGNATION',
						encash_leave: true,
						reason: 'Resignation'
					}
				}
			}
		]);
		yield* t.run_due();
	});
/** An off-cycle run for the leaver, closed. */
const offCycle = (t: Kit) =>
	corrected(t, '2026-05', uuid(4)).pipe(Effect.flatMap((draft) => closed(t, draft)));
/** What each payslip of a period pays. */
const paidIn = (t: Kit, period: string) =>
	t.stored_query
		.payslip({
			name: 'facts',
			where: { payroll_run_id: { is: { period: { eq: period } } } },
			limit: 10
		})
		.pipe(Effect.map((payslip) => payslip.rows.map((row) => Number(row.net_pay))));
/** The tasks that name what a leaver still owes. */
const recoveries = (t: Kit) =>
	t.stored_query
		.obligation({ name: 'row', limit: 500 })
		.pipe(
			Effect.map(
				(obligation) =>
					obligation.rows.filter((row) => row.occurrence_key.startsWith('recovery:')).length
			)
		);

describe('upfront full-year annual leave and early-exit recovery', () => {
	it.live(
		'Three-month minimum, year 1 newcomer receives full 7 days upfront; leaving before 3 months prorates to 0 and recovers all taken days on final payslip',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				// Day 1 of Year 1: full 7 days granted upfront
				assert.equal(yield* entitled(t), 7);
				assert.equal(yield* remaining(t), 7);

				// Takes 5 days in February
				yield* takeLeave(t, ['2026-02-02', '2026-02-03', '2026-02-04', '2026-02-05', '2026-02-06']);
				assert.equal(yield* remaining(t), 2);

				// Resigns effective 2026-02-28 (2 completed months < 3 -> 0 statutory entitlement -> -5 days)
				yield* resignOn(t, '2026-01-01', '2026-02-28');
				assert.equal(yield* entitled(t), 0);
				assert.equal(yield* remaining(t), -5);

				yield* pay(t, '2026-02');
				const finalSlip = yield* slip(t, '2026-02');
				const leavePay = cents(
					finalSlip.breakdown.lines
						.filter((line) => line.code === LEAVE && line.period === undefined)
						.reduce((sum, line) => sum + signed(line), 0)
				);
				assert.ok(
					leavePay < 0,
					`expected negative leave recovery on final payslip, got ${leavePay}`
				);
				assert.deepEqual(
					(finalSlip.breakdown.cash_out ?? []).map((row) => [row.code, row.amount]),
					[[LEAVE, -5]]
				);
				assert.equal(yield* remaining(t), 0);
				yield* ledgerWhole(t);
			}).pipe(
				Effect.provide(
					workspace({
						seed: hiredPack('qualifying', 'Asia/Singapore', 3600, '2026-01-01'),
						now: '2026-01-15T02:00:00.000Z'
					})
				)
			)
	);

	it.live(
		'Three-month minimum, year 1 newcomer resigning at 6 months prorates to 4 days and recovers 1 excess day on final payslip',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				assert.equal(yield* entitled(t), 7);

				// Takes 5 days in February
				yield* takeLeave(t, ['2026-02-02', '2026-02-03', '2026-02-04', '2026-02-05', '2026-02-06']);
				// Resigns at 6 completed months -> Math.round(7 * 6 / 12) = 4 days earned -> -1 day over-taken
				yield* resignOn(t, '2026-01-01', '2026-06-30');
				assert.equal(yield* entitled(t), 4);
				assert.equal(yield* remaining(t), -1);

				yield* pay(t, '2026-06');
				const finalSlip = yield* slip(t, '2026-06');
				assert.deepEqual(
					(finalSlip.breakdown.cash_out ?? []).map((row) => [row.code, row.amount]),
					[[LEAVE, -1]]
				);
				assert.equal(yield* remaining(t), 0);
				yield* ledgerWhole(t);
			}).pipe(
				Effect.provide(
					workspace({
						seed: hiredPack('qualifying', 'Asia/Singapore', 3600, '2026-01-01'),
						now: '2026-01-15T02:00:00.000Z'
					})
				)
			)
	);
});

// HR keys an exit when they learn of it, often after the last day. The sync answers a stint no longer covering today on
// its last day, so the proration and the final payslip are the same whenever the exit is keyed.
const FEBRUARY = [
	'2026-02-02',
	'2026-02-03',
	'2026-02-04',
	'2026-02-05',
	'2026-02-06',
	'2026-02-09'
];
const LAST_DAY = '2026-04-30';
/** Three days of a month's 3,120 over 26. */
const TAKEN_BACK = -360;
const newcomer = () =>
	workspace({
		seed: hiredPack('immediate', 'Asia/Kuala_Lumpur', 3120, '2026-01-01'),
		now: '2026-01-15T02:00:00.000Z'
	});
/** The newcomer takes six February days and leaves on the last day of April, keyed at `keyedAt`; then April is paid. */
const exitKeyedAt = (keyedAt: string) =>
	Effect.gen(function* () {
		const t = yield* TestWorkspace;
		yield* syncAll(t);
		// the whole year's eight days, granted on the first
		assert.deepEqual([yield* entitled(t), yield* remaining(t)], [8, 8]);
		yield* takeLeave(t, FEBRUARY);
		assert.equal(yield* remaining(t), 2);
		t.clock.set(keyedAt);
		yield* t.run_due();
		yield* resignOn(t, '2026-01-01', LAST_DAY);
		const held = { entitled: yield* entitled(t), remaining: yield* remaining(t) };
		yield* pay(t, '2026-04');
		const last = yield* slip(t, '2026-04');
		const settled = {
			...held,
			net: last.net,
			// the leave lines it prices of its own period, signed
			leave: cents(
				last.breakdown.lines
					.filter((line) => line.code === LEAVE && line.period === undefined)
					.reduce((sum, line) => sum + signed(line), 0)
			),
			cash_out: (last.breakdown.cash_out ?? []).map((row) => [row.code, row.amount]),
			left: yield* remaining(t)
		};
		yield* ledgerWhole(t);
		return settled;
	}).pipe(Effect.provide(newcomer()));

describe('an exit keyed after its last day', () => {
	it.live('prorates the year and takes back the over-taken days as one keyed in time', () =>
		Effect.gen(function* () {
			const inTime = yield* exitKeyedAt('2026-04-20T02:00:00.000Z');
			// four months of twelve: round(8 × 4 / 12) = 3 days earned, 6 taken
			assert.deepEqual(
				[inTime.entitled, inTime.remaining, inTime.cash_out, inTime.leave, inTime.left],
				[3, -3, [[LEAVE, -3]], TAKEN_BACK, 0]
			);
			assert.deepEqual(yield* exitKeyedAt('2026-05-06T02:00:00.000Z'), inTime);
		})
	);

	it.live(
		'after its last month is closed: an off-cycle run carries the take-back, and what it cannot take is one task',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				yield* takeLeave(t, FEBRUARY);
				yield* pay(t, '2026-04');
				assert.deepEqual((yield* slip(t, '2026-04')).breakdown.cash_out ?? [], []);
				t.clock.set('2026-05-06T02:00:00.000Z');
				yield* t.run_due();
				yield* resignOn(t, '2026-01-01', LAST_DAY);
				assert.deepEqual([yield* entitled(t), yield* remaining(t)], [3, -3]);
				yield* offCycle(t);
				assert.equal((yield* carriedFor(t, '2026-05', '2026-04'))[`${LEAVE}/EMPLOYEE`], TAKEN_BACK);
				assert.equal(yield* remaining(t), 0);
				assert.equal(yield* recoveries(t), 1);
				yield* ledgerWhole(t);
			}).pipe(Effect.provide(newcomer()))
	);
});

// HR's hand may still move the balance an exit settled, after its payslip is closed: the next run settles the
// difference, whichever run comes first, and once.
describe('leave an exit settled, adjusted by hand after its payslip is closed', () => {
	/** The newcomer's exit settled on April's payslip, then one entitled day given or taken by HR. */
	const adjusted = (t: Kit, operation: 'ADD' | 'DEDUCT') =>
		Effect.gen(function* () {
			yield* syncAll(t);
			yield* takeLeave(t, FEBRUARY);
			yield* resignOn(t, '2026-01-01', LAST_DAY);
			yield* pay(t, '2026-04');
			assert.equal(yield* remaining(t), 0);
			t.clock.set('2026-05-06T02:00:00.000Z');
			const employee_balance = yield* t.stored_query.employee_balance({ name: 'row', limit: 1 });
			const [balance] = employee_balance.rows;
			assert.ok(balance !== undefined);
			yield* (yield* t.as(t.member(['hr_controller']))).create.ledger_entry([
				{
					balance_id: balance.id,
					operation,
					account: 'leave',
					code: LEAVE,
					measure: 'entitled',
					amount: '1',
					unit: 'DAY',
					effective_on: PlainDate.make('2026-04-20'),
					note: 'a day HR counted again'
				}
			]);
			assert.equal(yield* remaining(t), operation === 'ADD' ? 1 : -1);
		});

	it.live(
		'a day taken away: the next regular run takes it back, and one task names what it cannot',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* adjusted(t, 'DEDUCT');
				yield* pay(t, '2026-05');
				const { net, breakdown } = yield* slip(t, '2026-05');
				assert.equal(net, 0);
				assert.deepEqual(
					(breakdown.cash_out ?? []).map((row) => [row.code, row.amount]),
					[[LEAVE, -1]]
				);
				assert.equal(yield* remaining(t), 0);
				assert.equal(yield* recoveries(t), 1);
				// the task has it now: no run takes it again
				yield* run(t, '2026-06');
				assert.deepEqual(yield* paidIn(t, '2026-06'), []);
				yield* ledgerWhole(t);
			}).pipe(Effect.provide(newcomer()))
	);

	it.live('a day given: an off-cycle run pays it', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* adjusted(t, 'ADD');
			yield* offCycle(t);
			const [owed = 0, ...more] = yield* paidIn(t, '2026-05');
			assert.ok(owed > 0);
			assert.deepEqual(more, []);
			assert.equal(yield* remaining(t), 0);
			yield* run(t, '2026-06');
			assert.deepEqual(yield* paidIn(t, '2026-06'), []);
			yield* ledgerWhole(t);
		}).pipe(Effect.provide(newcomer()))
	);

	it.live(
		'a day given, in two drafts at once: the run closed first pays it, the other lets it go',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* adjusted(t, 'ADD');
				const regular = yield* run(t, '2026-05');
				const [owed = 0] = yield* paidIn(t, '2026-05');
				assert.ok(owed > 0);
				yield* offCycle(t);
				assert.deepEqual(yield* paidIn(t, '2026-05'), [owed]);
				yield* closed(t, regular);
				assert.deepEqual(yield* paidIn(t, '2026-05'), [owed]);
				yield* ledgerWhole(t);
			}).pipe(Effect.provide(newcomer()))
	);
});

const calendarPack = (monthly: number, hiredOn: string) => {
	const base = lawWith(pack('ZZ', 'Asia/Singapore', packTerms(monthly), {}, [], []), {
		registered_rule: { ANNUAL_LEAVE_SERVICE: null },
		leave_catalog: {
			ANNUAL_LEAVE: {
				lookup: {
					window: null,
					unit: 'DAY',
					first_year_days: 7,
					eligibility_months: 3,
					carry: { windows: 1 },
					entitlement: `const stint = ctx.subject.employment;
						const started = get(stint, 'service_started_on', get(stint, 'effective_range.from', ctx.as_of));
						const exit = get(stint, 'effective_range.to', null);
						const year = Number(ctx.as_of.slice(0, 4));
						const yearStart = String(year) + '-01-01';
						const yearEnd = String(year) + '-12-31';
						const spanStart = started > yearStart ? started : yearStart;
						const spanEnd = exit !== null && exit < yearEnd ? exit : yearEnd;
						if (spanEnd < spanStart) return 0;
						const exitServed = exit === null ? null : calendar_completed_months(started, add_days(exit, 1));
						if (exit !== null && exitServed < ctx.lookup.eligibility_months) return 0;
						const full = ctx.lookup.first_year_days;
						return spanStart === yearStart && spanEnd === yearEnd
							? full
							: round((full * calendar_completed_months(spanStart, add_days(spanEnd, 1))) / 12, 1, 'HALF_UP');`
				}
			}
		}
	});
	return {
		...base,
		employment: (base.employment ?? []).map((row) => ({
			...row,
			service_started_on: hiredOn,
			effective_range: { from: hiredOn, to: null }
		})),
		contract_terms: (base.contract_terms ?? []).map((row) => ({
			...row,
			effective_from: hiredOn
		})),
		statutory_parameters: (base.statutory_parameters ?? []).map((row) => ({
			...row,
			effective_from: hiredOn
		}))
	};
};

describe('late joiner under a calendar-year annual leave window', () => {
	it.live(
		'December joiner gets only the prorated remainder for the joining calendar year, full upfront grant on 1 January, and early-exit recovery through the same mechanism',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const windowOf = (period: string) =>
					accountsIn(t).pipe(
						Effect.map((accounts) => {
							const leave = isJsonObject(accounts.leave) ? accounts.leave : {};
							const item = isJsonObject(leave[LEAVE]) ? leave[LEAVE] : {};
							const row = isJsonObject(item[period]) ? item[period] : {};
							return {
								entitled: Number(row.entitled ?? 0),
								carried: Number(row.carried ?? 0),
								used: Number(row.used ?? 0),
								left: Number(row.entitled ?? 0) + Number(row.carried ?? 0) - Number(row.used ?? 0)
							};
						})
					);

				yield* syncAll(t);
				// Joined 2026-12-01 (1 completed month left in 2026): round(7 * 1 / 12) = 1 day, not full 7
				assert.deepEqual(yield* windowOf('ZZ.Y.2026-01-01'), {
					entitled: 1,
					carried: 0,
					used: 0,
					left: 1
				});

				// Takes the 1 prorated day in December 2026
				yield* takeLeave(t, ['2026-12-18']);
				assert.equal((yield* windowOf('ZZ.Y.2026-01-01')).left, 0);

				// On 1 January 2027, the new calendar year opens with the full 7 days upfront
				t.clock.set('2027-01-05T02:00:00.000Z');
				yield* syncAll(t);
				assert.deepEqual(yield* windowOf('ZZ.Y.2027-01-01'), {
					entitled: 7,
					carried: 0,
					used: 0,
					left: 7
				});

				// Takes 3 days in January 2027, then resigns effective 2027-01-31 (2 completed months total < 3 -> 0 earned)
				yield* takeLeave(t, ['2027-01-11', '2027-01-12', '2027-01-13']);
				yield* resignOn(t, '2026-12-01', '2027-01-31');
				assert.equal((yield* windowOf('ZZ.Y.2026-01-01')).entitled, 0);
				assert.deepEqual(yield* windowOf('ZZ.Y.2027-01-01'), {
					entitled: 0,
					carried: 0,
					used: 3,
					left: -3
				});

				yield* pay(t, '2027-01');
				const finalSlip = yield* slip(t, '2027-01');
				assert.deepEqual(
					(finalSlip.breakdown.cash_out ?? []).map((row) => [row.code, row.amount]),
					[[LEAVE, -3]]
				);
				assert.equal((yield* windowOf('ZZ.Y.2027-01-01')).left, 0);
				yield* ledgerWhole(t);
			}).pipe(
				Effect.provide(
					workspace({
						seed: calendarPack(3600, '2026-12-01'),
						now: '2026-12-05T02:00:00.000Z'
					})
				)
			)
	);
});
