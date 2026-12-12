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
import {
	amendments,
	carriedFor,
	carriedOffCycle,
	cents,
	pay,
	signed,
	slip
} from '../amendment_kit.ts';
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
	storedQuery,
	syncAll,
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
		yield* (yield* t.as(t.admin)).act({
			'leave_catalog_entry.create': [
				leaveCreate({
					entity_id: ENTITY,
					employment_id: STINT,
					catalog_code: LEAVE,
					days: wholeDays(...dates)
				})
			]
		});
		yield* t.run_due();
	});

/** HR keys the exit: what it queues is the caller's to run. */
const keyExit = (t: Kit, hiredOn: string, exitDate: string) =>
	Effect.gen(function* () {
		const target = yield* current(t, 'employment', STINT);
		yield* (yield* t.as(t.admin)).act({
			'employment.update': [
				{
					target,
					set: {
						effective_range: {
							from: PlainDate.unsafe(hiredOn),
							to: PlainDate.unsafe(exitDate)
						},
						reason: 'Resignation'
					}
				}
			]
		});
	});
const resignOn = (t: Kit, hiredOn: string, exitDate: string) =>
	keyExit(t, hiredOn, exitDate).pipe(Effect.andThen(t.run_due()));

describe('upfront full-year annual leave and early-exit recovery', () => {
	it.live(
		'Immediate grant, year 1 newcomer receives full 8 days upfront; taking 6 days and resigning after 4 months recovers 3 excess days on final payslip',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				// Day 1 of Year 1: full 8 days granted upfront
				assert.equal(yield* entitled(t), 8);
				assert.equal(yield* remaining(t), 8);

				// Employee takes 6 days of annual leave in February (6 working days Mon-Sat)
				yield* takeLeave(t, [
					'2026-02-02',
					'2026-02-03',
					'2026-02-04',
					'2026-02-05',
					'2026-02-06',
					'2026-02-09'
				]);
				assert.equal(yield* remaining(t), 2);

				// Resigns effective 2026-04-30 (4 completed months -> round(8 * 4 / 12) = 3 days earned; 6 taken -> -3 days)
				yield* resignOn(t, '2026-01-01', '2026-04-30');
				assert.equal(yield* entitled(t), 3);
				assert.equal(yield* remaining(t), -3);

				// Final payslip (2026-04) automatically takes back the 3 over-taken days and zeroes the balance
				yield* pay(t, '2026-04');
				const finalSlip = yield* slip(t, '2026-04');
				const leaveLines = finalSlip.breakdown.lines.filter(
					(line) => line.code === LEAVE && line.period === undefined
				);
				const netLeave = cents(leaveLines.reduce((sum, line) => sum + signed(line), 0));
				assert.ok(
					netLeave < 0,
					`expected negative leave recovery on final payslip, got ${netLeave}`
				);
				assert.deepEqual(
					(finalSlip.breakdown.cash_out ?? []).map((row) => [row.code, row.amount]),
					[[LEAVE, -3]]
				);
				assert.equal(yield* remaining(t), 0);
				yield* ledgerWhole(t);
			}).pipe(
				Effect.provide(
					workspace({
						seed: hiredPack('immediate', 'Asia/Kuala_Lumpur', 3120, '2026-01-01'),
						now: '2026-01-15T02:00:00.000Z'
					})
				)
			)
	);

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
		yield* takeLeave(t, FEBRUARY);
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
			assert.deepEqual(
				[inTime.entitled, inTime.remaining, inTime.cash_out, inTime.left],
				[3, -3, [[LEAVE, -3]], 0]
			);
			assert.ok(inTime.leave < 0);
			assert.deepEqual(yield* exitKeyedAt('2026-05-06T02:00:00.000Z'), inTime);
		})
	);

	it.live(
		'after its last month is paid: the next run carries the take-back, and what no run can take is one task',
		() =>
			Effect.gen(function* () {
				const inTime = yield* exitKeyedAt('2026-04-20T02:00:00.000Z');
				yield* Effect.gen(function* () {
					const t = yield* TestWorkspace;
					yield* syncAll(t);
					yield* takeLeave(t, FEBRUARY);
					yield* pay(t, '2026-04');
					assert.deepEqual((yield* slip(t, '2026-04')).breakdown.cash_out ?? [], []);
					t.clock.set('2026-05-06T02:00:00.000Z');
					yield* t.run_due();
					yield* resignOn(t, '2026-01-01', LAST_DAY);
					assert.deepEqual(
						(yield* amendments(t)).map((row) => [row.period, row.payroll_run_id]),
						[['2026-04', null]]
					);
					assert.deepEqual(
						[yield* entitled(t), yield* remaining(t)],
						[inTime.entitled, inTime.remaining]
					);
					// no on-cycle run pays them any more: an off-cycle run carries April as it should have settled
					yield* carriedOffCycle(t, '2026-05');
					yield* t.run_due();
					assert.equal(
						(yield* carriedFor(t, '2026-05', '2026-04'))[`${LEAVE}/EMPLOYEE`],
						inTime.leave
					);
					assert.equal(yield* remaining(t), 0);
					const { obligation } = yield* storedQuery(t, { obligation: { limit: 500 } });
					assert.equal(
						obligation.rows.filter((row) => row.occurrence_key.startsWith('recovery:')).length,
						1
					);
					yield* ledgerWhole(t);
				}).pipe(Effect.provide(newcomer()));
			})
	);
});

/** The open amendment rows: a person's paid periods waiting for a run to work out again. */
const waiting = (t: Kit) =>
	amendments(t).pipe(
		Effect.map((rows) => rows.filter((row) => row.payroll_run_id === null).map((row) => row.period))
	);
/** The off-cycle run of a period, marked paid. */
const paidOffCycle = (t: Kit, period: string) =>
	Effect.gen(function* () {
		yield* carriedOffCycle(t, period);
		const { payroll_run } = yield* storedQuery(t, {
			payroll_run: { where: { kind: { eq: 'OFF_CYCLE' } }, limit: 10 }
		});
		const target = payroll_run.rows.find((row) => row.state === 'UNPAID');
		assert.ok(target !== undefined);
		yield* (yield* t.as(t.admin)).act({
			'payroll_run.update': [{ target, set: { state: 'PAID' } }]
		});
	});

// The leave a paid exit settled is the balance's newest window on the last day. A sync or HR's hand that moves it after
// that payslip is paid leaves the period an amendment row, as any write that reaches a paid period does.
describe('leave an exit settled that moves after its payslip is paid', () => {
	it.live(
		'prorated by the sync only after a run carried the exit: the period waits again, and what no run can take is one task',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				yield* takeLeave(t, FEBRUARY);
				yield* pay(t, '2026-04');
				t.clock.set('2026-05-06T02:00:00.000Z');
				yield* t.run_due();
				// HR keys the exit and has an off-cycle run carry April at once, before the sync has prorated the year: it
				// settles the year's unprorated 8 days, and pays out the 2 left
				yield* keyExit(t, '2026-01-01', LAST_DAY);
				yield* paidOffCycle(t, '2026-05');
				assert.deepEqual(yield* waiting(t), []);
				yield* t.run_due();
				assert.deepEqual([yield* entitled(t), yield* remaining(t)], [3, -5]);
				assert.deepEqual(yield* waiting(t), ['2026-04']);
				// no on-cycle run pays them any more: the next off-cycle run takes the 5 days back, and one task names the rest
				yield* paidOffCycle(t, '2026-06');
				yield* t.run_due();
				assert.equal(yield* remaining(t), 0);
				assert.deepEqual(yield* waiting(t), []);
				const { obligation } = yield* storedQuery(t, { obligation: { limit: 500 } });
				assert.equal(
					obligation.rows.filter((row) => row.occurrence_key.startsWith('recovery:')).length,
					1
				);
				yield* ledgerWhole(t);
			}).pipe(Effect.provide(newcomer()))
	);

	it.live('adjusted by HR by hand: the period waits, and the next run pays the day', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* syncAll(t);
			yield* takeLeave(t, FEBRUARY);
			yield* resignOn(t, '2026-01-01', LAST_DAY);
			yield* pay(t, '2026-04');
			assert.equal(yield* remaining(t), 0);
			const { employee_balance } = yield* storedQuery(t, { employee_balance: { limit: 1 } });
			const [balance] = employee_balance.rows;
			assert.ok(balance !== undefined);
			yield* (yield* t.as(t.member(['hr_controller']))).act({
				'ledger_entry.create': [
					{
						balance_id: balance.id,
						operation: 'ADD',
						account: 'leave',
						code: LEAVE,
						measure: 'entitled',
						amount: '1',
						unit: 'DAY',
						effective_on: PlainDate.make('2026-04-20'),
						note: 'a day worked on a rest day'
					}
				]
			});
			yield* t.run_due();
			assert.deepEqual(yield* waiting(t), ['2026-04']);
			yield* paidOffCycle(t, '2026-05');
			yield* t.run_due();
			assert.equal(yield* remaining(t), 0);
			assert.ok(Number((yield* slip(t, '2026-05')).net) > 0);
			yield* ledgerWhole(t);
		}).pipe(Effect.provide(newcomer()))
	);
});
