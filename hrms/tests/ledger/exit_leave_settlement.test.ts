// An exit settles its leave on the payslip that covers the last day. Nothing is keyed and nothing waits for anyone:
// what is left of a row with a payout is paid out unless HR declined it on the stint, and leave taken beyond what
// the last day earned is taken back at the same rate. HR changes its mind where the fact stands (the decision, the
// last day, the exit itself), and a month already closed is put right by the next run. An exit is what the stint
// records: hiring the person again, the next day or years later, takes nothing of it back. The test rule set is only
// the fixture; the figures are the pack's own.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { leftIn } from '../../src/data/model/employee_profile/employee_balance/service/core.ts';
import { idOf } from '../../src/lib/reads.ts';
import {
	carriedFor,
	cents,
	closed,
	corrected,
	dropped,
	pay,
	run,
	signed,
	slip
} from '../pay_kit.ts';
import {
	PAY_GROUP,
	RESIGNED,
	accountsIn,
	measureOf,
	pack,
	syncAll,
	uuid,
	workspace,
	stintOf,
	ledgerWhole,
	packTerms,
	agreedTerms
} from '../kit.ts';

const NOW = '2026-10-20T02:00:00.000Z';
const LEAVE = 'ANNUAL_LEAVE';
const EMPLOYMENT = idOf('employment', uuid(6));
const BALANCE = idOf('employee_balance', uuid(5));
const seed = pack('MY', 'Asia/Kuala_Lumpur', packTerms(3120, 'MANUAL_LABOUR'), {}, [], []);
/** What is left of the annual leave the person holds. */
const left = (t: Kit) =>
	accountsIn(t).pipe(
		Effect.map(
			(accounts) =>
				measureOf(accounts, 'leave', LEAVE, 'entitled') -
				measureOf(accounts, 'leave', LEAVE, 'used')
		)
	);
/**
 * The stint as HR ends it, or changes what it said when it ended it: an exit on these answers over the ones it holds, or
 * with `to: null` no last day again.
 */
const ended = (
	t: Kit,
	set: {
		readonly to?: string | null;
		readonly encash_leave?: boolean;
		readonly ground?: 'RESIGNATION' | 'MISCONDUCT_DISMISSAL';
	}
) =>
	Effect.gen(function* () {
		const { to, ...answers } = set;
		const held = yield* stintOf(t, EMPLOYMENT);
		yield* (yield* t.as(t.admin)).update.employment([
			{
				target: held,
				set: {
					...(to === undefined
						? {}
						: {
								effective_range: {
									from: PlainDate.make('2025-01-01'),
									to: to === null ? null : PlainDate.unsafe(to)
								}
							}),
					...(to === null
						? {}
						: {
								ending: {
									...RESIGNED,
									reason: 'Resignation',
									...(held.ending?.kind === 'exit' ? held.ending : {}),
									...answers
								}
							})
				}
			}
		]);
		yield* t.run_due();
	});
/** The same person hired again by the same company from a day on; with a last day, gone again by an exit on it. */
const hiredAgain = (t: Kit, from: string, to: string | null = null, amount = 3120) =>
	Effect.gen(function* () {
		const { employee_id, entity_id, employee_number } = yield* stintOf(t, EMPLOYMENT);
		const effective_from = PlainDate.unsafe(from);
		yield* (yield* t.as(t.admin)).create.employment([
			{
				employee_id,
				entity_id,
				employee_number,
				effective_range: { from: effective_from, to: to === null ? null : PlainDate.unsafe(to) },
				...(to === null ? {} : { ending: { ...RESIGNED, reason: 'Resignation' } }),
				terms: [
					{
						effective_from,
						engagement: 'EMPLOYEE',
						pay_group_id: idOf('pay_group', PAY_GROUP),
						...agreedTerms(amount, 'MANUAL_LABOUR')
					}
				],
				parameters: [
					{
						effective_from,
						parameters: { residency_status: 'CITIZEN', marital_status: 'SINGLE' }
					}
				]
			}
		]);
		yield* t.run_due();
	});
/** The leave line a payslip carries of its own, signed, and what it posts as days. */
const settled = (t: Kit, period: string) =>
	slip(t, period).pipe(
		Effect.map(({ breakdown }) => ({
			paid: cents(
				breakdown.lines
					.filter((line) => line.code === LEAVE && line.period === undefined)
					.reduce((total, line) => total + signed(line), 0)
			),
			days: (breakdown.cash_out ?? []).map((row) => [row.code, row.amount])
		}))
	);
const nothingKeyed = (t: Kit) =>
	Effect.all(
		{
			leave_catalog_entry: t.stored_query.leave_catalog_entry({ name: 'row', limit: 10 }),
			approval_request: t.stored_query.approval_request({ name: 'default', limit: 10 })
		},
		{ concurrency: 'unbounded' }
	).pipe(
		Effect.map((found) =>
			assert.deepEqual(
				[found.leave_catalog_entry.rows, found.approval_request.rows],
				[[], []],
				'no entry and no request stands for the exit'
			)
		)
	);
/** A case, then the ledger after it: whole (`ledgerWhole`). */
const at = (effect: Effect.Effect<void, unknown, TestWorkspace>, now = NOW) =>
	effect.pipe(
		Effect.andThen(
			Effect.gen(function* () {
				yield* ledgerWhole(yield* TestWorkspace);
			})
		),
		Effect.provide(workspace({ seed, now }))
	);

describe('the leave an exit settles', () => {
	it.live('what is left is paid out on the last payslip, and the balance ends at nothing', () =>
		at(
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				yield* ended(t, { to: '2026-10-31' });
				// the exit's own sync has prorated the year to the last day: that is what is left to settle
				const days = yield* left(t);
				assert.ok(days > 0);
				yield* nothingKeyed(t);
				yield* pay(t, '2026-10');
				const last = yield* settled(t, '2026-10');
				assert.ok(last.paid > 0);
				assert.deepEqual(last.days, [[LEAVE, days]]);
				assert.equal(yield* left(t), 0);
				yield* nothingKeyed(t);
			})
		)
	);

	it.live(
		'HR decides, whatever the ground: declined, nothing is paid; a dismissal for misconduct HR pays out is paid',
		() =>
			at(
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					yield* syncAll(t);
					yield* ended(t, { to: '2026-10-31', encash_leave: false });
					const days = yield* left(t);
					const first = yield* run(t, '2026-10');
					assert.deepEqual(yield* settled(t, '2026-10'), { paid: 0, days: [] });
					assert.equal(yield* left(t), days);
					// the same exit as a dismissal for misconduct, with HR's switch on
					yield* dropped(t, first);
					yield* ended(t, { encash_leave: true, ground: 'MISCONDUCT_DISMISSAL' });
					yield* run(t, '2026-10');
					const paid = yield* settled(t, '2026-10');
					assert.ok(paid.paid > 0);
					assert.deepEqual(paid.days, [[LEAVE, days]]);
				})
			)
	);

	it.live('leave taken beyond what the last day earned is taken back, whatever HR decided', () =>
		at(
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				// HR's hand: what the year gave is cut until one day more was taken than earned
				yield* (yield* t.as(t.member(['hr_controller']))).create.ledger_entry([
					{
						balance_id: BALANCE,
						operation: 'DEDUCT',
						account: 'leave',
						code: LEAVE,
						measure: 'entitled',
						amount: String((yield* left(t)) + 1),
						unit: 'DAY',
						effective_on: PlainDate.make('2026-10-02'),
						note: 'earned to the last day'
					}
				]);
				assert.equal(yield* left(t), -1);
				yield* ended(t, { to: '2026-10-31', encash_leave: false });
				// the last day earns less of the year still
				const over = yield* left(t);
				assert.ok(over <= -1);
				yield* pay(t, '2026-10');
				const last = yield* settled(t, '2026-10');
				assert.ok(last.paid < 0, 'the leave pay is taken back');
				assert.deepEqual(last.days, [[LEAVE, over]]);
				assert.equal(yield* left(t), 0);
			})
		)
	);

	it.live(
		'the decision changed after the last payslip is closed: an off-cycle run carries what is owed',
		() =>
			at(
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					/** An off-cycle run of November that puts October right, closed. */
					const offCycle = corrected(t, '2026-11', uuid(4)).pipe(
						Effect.flatMap((draft) => closed(t, draft))
					);
					yield* syncAll(t);
					const days = yield* left(t);
					yield* ended(t, { to: '2026-10-31', encash_leave: false });
					yield* pay(t, '2026-10');
					yield* ended(t, { encash_leave: true });
					yield* offCycle;
					const owed = (yield* carriedFor(t, '2026-11', '2026-10'))[`${LEAVE}/EMPLOYEE`];
					assert.ok((owed ?? 0) > 0);
					assert.equal(yield* left(t), 0, `the ${String(days)} days are used now`);
					// and back again: what was paid would have to come back from someone no run pays. The run takes nothing:
					// the payslip ends at zero and one task names what they owe
					yield* ended(t, { encash_leave: false });
					yield* offCycle;
					const obligation = yield* t.stored_query.obligation({ name: 'row', limit: 500 });
					assert.equal(
						obligation.rows.filter((row) => row.occurrence_key.startsWith('recovery:')).length,
						1
					);
				}),
				'2026-11-20T02:00:00.000Z'
			)
	);

	it.live(
		'the exit cancelled after its last payslip is closed: the next run takes the pay-out back and the days return',
		() =>
			at(
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					yield* syncAll(t);
					const days = yield* left(t);
					yield* ended(t, { to: '2026-10-31' });
					yield* pay(t, '2026-10');
					const last = yield* settled(t, '2026-10');
					assert.equal(yield* left(t), 0);
					yield* ended(t, { to: null });
					yield* pay(t, '2026-11');
					assert.equal(
						(yield* carriedFor(t, '2026-11', '2026-10'))[`${LEAVE}/EMPLOYEE`],
						-last.paid
					);
					assert.equal(yield* left(t), days);
					// the closed payslip stands as it was
					assert.deepEqual(yield* settled(t, '2026-10'), last);
				}),
				'2026-11-20T02:00:00.000Z'
			)
	);

	it.live(
		'the last day moved a month on after its payslip is closed: the next run takes the pay-out back and settles the new last day on the days returned',
		() =>
			at(
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					yield* syncAll(t);
					yield* ended(t, { to: '2026-10-31' });
					yield* pay(t, '2026-10');
					const first = yield* settled(t, '2026-10');
					const [[, paidOut = 0] = []] = first.days;
					assert.ok(Number(paidOut) > 0);
					yield* ended(t, { to: '2026-11-30' });
					// what the later last day earned beyond October's; the days October paid out are still marked used
					const earnedSince = yield* left(t);
					yield* pay(t, '2026-11');
					assert.equal(
						(yield* carriedFor(t, '2026-11', '2026-10'))[`${LEAVE}/EMPLOYEE`],
						-first.paid
					);
					// the new last day's days, and October's returned
					assert.deepEqual((yield* settled(t, '2026-11')).days, [
						[LEAVE, earnedSince + Number(paidOut)],
						[LEAVE, -Number(paidOut)]
					]);
					assert.equal(yield* left(t), 0);
				}),
				'2026-11-20T02:00:00.000Z'
			)
	);

	it.live(
		'left, back and gone again within one month: closing posts each exit to its own stint’s window, and nothing follows',
		() =>
			at(
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					/** What each window of the row has left. */
					const windows = accountsIn(t).pipe(
						Effect.map((accounts) =>
							Object.entries(accounts.leave?.[LEAVE] ?? {}).map(([period, measures]) => [
								period,
								leftIn(measures)
							])
						)
					);
					yield* syncAll(t);
					yield* ended(t, { to: '2026-10-10' });
					const earned = yield* left(t);
					assert.ok(earned > 0);
					yield* hiredAgain(t, '2026-10-12', '2026-10-25', 6240);
					// a fortnight earns nothing: HR gives the second stint a day by hand
					yield* (yield* t.as(t.member(['hr_controller']))).create.ledger_entry([
						{
							balance_id: BALANCE,
							operation: 'ADD',
							account: 'leave',
							code: LEAVE,
							measure: 'entitled',
							amount: '1',
							unit: 'DAY',
							effective_on: PlainDate.make('2026-10-20'),
							note: 'agreed on hiring'
						}
					]);
					assert.deepEqual(yield* windows, [
						['MY.S.2026-01-01', earned],
						['MY.S.2026-10-12', 1]
					]);
					const october = yield* run(t, '2026-10');
					// 120 a day on the first stint's wage, 240 on the second's
					assert.deepEqual(yield* settled(t, '2026-10'), {
						paid: earned * 120 + 240,
						days: [
							[LEAVE, earned],
							[LEAVE, 1]
						]
					});
					yield* closed(t, october);
					assert.deepEqual(yield* windows, [
						['MY.S.2026-01-01', 0],
						['MY.S.2026-10-12', 0]
					]);
					yield* run(t, '2026-11');
					const payslip = yield* t.stored_query.payslip({
						name: 'facts',
						where: { payroll_run_id: { is: { period: { eq: '2026-11' } } } },
						limit: 10
					});
					assert.deepEqual(payslip.rows, []);
				}),
				'2026-11-20T02:00:00.000Z'
			)
	);

	for (const [again, when] of [
		['2026-11-01', 'the next day'],
		['2029-11-01', 'years later']
	] as const)
		it.live(
			`the person hired again ${when}, after the last payslip is closed: the exit stands and the pay-out is not taken back`,
			() =>
				at(
					Effect.gen(function* () {
						const t = yield* TestWorkspace;
						yield* syncAll(t);
						yield* ended(t, { to: '2026-10-31' });
						yield* pay(t, '2026-10');
						const last = yield* settled(t, '2026-10');
						assert.ok(last.paid > 0);
						const stint = yield* stintOf(t, EMPLOYMENT);
						yield* hiredAgain(t, again);
						// a rehire is a new employment: the first stint's exit is as HR recorded it
						assert.deepEqual((yield* stintOf(t, EMPLOYMENT)).ending, stint.ending);
						yield* run(t, '2026-11');
						const payslip = yield* t.stored_query.payslip({
							name: 'facts',
							where: { payroll_run_id: { is: { period: { eq: '2026-11' } } } },
							limit: 10
						});
						// November pays the new stint where it has begun, and nobody anything for October
						assert.equal(payslip.rows.length, again === '2026-11-01' ? 1 : 0);
						if (again === '2026-11-01')
							assert.deepEqual(yield* carriedFor(t, '2026-11', '2026-10'), {});
						assert.deepEqual(yield* settled(t, '2026-10'), last);
					}),
					'2026-11-20T02:00:00.000Z'
				)
		);
});
