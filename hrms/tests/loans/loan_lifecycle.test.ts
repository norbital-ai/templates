// A loan and its repayments are their own record: a run deducts the instalments its attendance holds, one a closed run
// took is corrected where it was recorded and the next run pays the difference, and the ledger never moves. Synthetic:
// one loan on a catalog row of the law in force; no rate or amount of that law is under test.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { buildLoanSchedule } from '../../src/data/model/entry/loan_catalog_entry/service/loan_schedule.ts';
import {
	PayslipBreakdown,
	RECOVERY
} from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf } from '../../src/lib/reads.ts';
import { carriedFor, closed, pay, run, settled } from '../pay_kit.ts';
import {
	ENTITY,
	RESIGNED,
	accountsIn,
	lawAt,
	lawWith,
	ledgerRows,
	pack,
	syncAll,
	uuid,
	workspace,
	storedQuery,
	current,
	decimalNumber,
	packTerms,
	endStint,
	keyOf,
	refusal,
	stintOf,
	withSecond,
	withSister
} from '../kit.ts';

const NOW = '2026-08-20T02:00:00.000Z';
const EMPLOYMENT = idOf('employment', uuid(6));
const LOAN = idOf('loan_catalog_entry', uuid(300));
// `withSister`'s company
const SISTER = idOf('entity', uuid(900));
const FESTIVE = 'LOAN_RECOVERY_FESTIVE_ADVANCE';
// no leave row pays out, so an exit here raises no cash-out request for a run to wait on
const base = lawWith(
	pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(3120, 'MANUAL_LABOUR'), {}, [], []),
	{
		leave_catalog: Object.fromEntries(
			lawAt('ZZ', '2026-08-15').rows.leave_catalog.map((row) => [
				String(row.code),
				{ payout: null }
			])
		)
	}
);
/** One loan of `principal`, to be repaid August to November. */
const lent = (principal: number): ReturnType<typeof pack> => ({
	...base,
	loan_catalog_entry: [
		{
			id: LOAN,
			entity_id: ENTITY,
			employment_id: uuid(6),
			catalog_code: FESTIVE,
			quantity: principal,
			repayment_period: { from: '2026-08-01', to: '2026-11-30' }
		}
	]
});
const seed = lent(6000);
type Repayment = Id<'loan_catalog_entry_repayment'>;
const refused = (effect: Effect.Effect<unknown, unknown>) =>
	Effect.flip(effect).pipe(Effect.map(String));
/** An instalment on a date. */
const repay = (t: Kit, amount: number, date: string) =>
	Effect.flatMap(t.as(t.admin), (caller) =>
		caller.act({
			'loan_catalog_entry_repayment.create': [
				{
					entity_id: ENTITY,
					employment_id: EMPLOYMENT,
					loan_id: LOAN,
					amount: String(amount),
					paid_on: PlainDate.unsafe(date)
				}
			]
		})
	).pipe(Effect.andThen(settled(t)));
const change = (t: Kit, id: Repayment, amount: number) =>
	Effect.gen(function* () {
		const target = yield* current(t, 'loan_catalog_entry_repayment', id);
		yield* (yield* t.as(t.admin)).act({
			'loan_catalog_entry_repayment.update': [{ target, set: { amount: String(amount) } }]
		});
		yield* settled(t);
	});
const remove = (t: Kit, id: Repayment) =>
	Effect.gen(function* () {
		const target = yield* current(t, 'loan_catalog_entry_repayment', id);
		yield* (yield* t.as(t.admin)).act({ 'loan_catalog_entry_repayment.delete': [{ target }] });
		yield* settled(t);
	});

describe('a loan and its schedule', () => {
	// what the loan's create form sends: the loan with the instalments its terms make, nested in its one create
	const TERMS = { principal: 1000, from: '2026-09-01', to: '2026-11-30' };
	const schedule = buildLoanSchedule({ ...TERMS, repayments: [] }).create.map((row) => ({
		entity_id: ENTITY,
		employment_id: EMPLOYMENT,
		amount: String(row.amount),
		paid_on: row.paid_on
	}));
	const created = (repayments: typeof schedule) => ({
		'loan_catalog_entry.create': [
			{
				entity_id: ENTITY,
				employment_id: EMPLOYMENT,
				catalog_code: FESTIVE,
				quantity: '1000',
				repayment_period: {
					from: PlainDate.unsafe(TERMS.from),
					to: PlainDate.unsafe(TERMS.to)
				},
				repayments: repayments.map((row) => ({ ...row, paid_on: PlainDate.unsafe(row.paid_on) }))
			}
		]
	});
	/** The loans written beside the seeded one, and every instalment as stored. */
	const made = (t: Kit) =>
		storedQuery(t, {
			loan_catalog_entry: { where: { id: { ne: LOAN } }, fields: ['id'], limit: 10 },
			loan_catalog_entry_repayment: {
				fields: ['loan_id', 'entity_id', 'employment_id', 'amount', 'paid_on'],
				limit: 100
			}
		});

	it.live('are one write: the loan arrives with its whole schedule', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			assert.equal((yield* (yield* t.as(t.admin)).act(created(schedule))).kind, 'committed');
			const after = yield* made(t);
			const [loan, ...others] = after.loan_catalog_entry.rows;
			assert.ok(loan !== undefined);
			assert.deepEqual(others, []);
			// every month of the period under the loan, whole cents, the cent left over on the last: the principal exactly
			assert.deepEqual(
				after.loan_catalog_entry_repayment.rows
					.toSorted((left, right) => String(left.paid_on).localeCompare(String(right.paid_on)))
					.map((row) => [
						row.loan_id,
						row.entity_id,
						row.employment_id,
						String(row.paid_on),
						decimalNumber(row.amount)
					]),
				[
					[loan.id, ENTITY, EMPLOYMENT, '2026-09-01', 333.33],
					[loan.id, ENTITY, EMPLOYMENT, '2026-10-01', 333.33],
					[loan.id, ENTITY, EMPLOYMENT, '2026-11-01', 333.34]
				]
			);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	// a loan is HR's to make, directly: nobody else asks for one to be held for approval
	it.live('are made by an HR controller or the HR manager, and by nobody else', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			for (const policy of ['hr_controller', 'hr_manager'])
				assert.equal(
					(yield* (yield* t.as(t.member([policy]))).act(created(schedule))).kind,
					'committed'
				);
			for (const holder of [
				t.member(['senior_management']),
				t.member(['employee', 'manager']),
				t.member(['employee', 'supervisor']),
				t.member(['employee'], { id: uuid(3), teams: ['employee'] })
			]) {
				const failure = yield* Effect.flip((yield* t.as(holder)).act(created(schedule)));
				assert.equal(failure._tag, 'ActRefused');
			}
			assert.equal((yield* made(t)).loan_catalog_entry.rows.length, 2);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live('refused in one instalment, writes neither the loan nor any instalment', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			// the last instalment names another company than its loan: its write callback refuses it
			const last = schedule.length - 1;
			const failed = yield* refused(
				(yield* t.as(t.admin)).act(
					created(
						schedule.map((row, index) => (index === last ? { ...row, entity_id: SISTER } : row))
					)
				)
			);
			assert.match(failed, /belongs to the employment and company of its loan/);
			const after = yield* made(t);
			assert.deepEqual(after.loan_catalog_entry.rows, []);
			assert.deepEqual(after.loan_catalog_entry_repayment.rows, []);
		}).pipe(Effect.provide(workspace({ seed: withSister(seed), now: NOW })))
	);
});
const repayments = (t: Kit) =>
	storedQuery(t, { loan_catalog_entry_repayment: { limit: 100 } }).pipe(
		Effect.map(({ loan_catalog_entry_repayment }) =>
			loan_catalog_entry_repayment.rows.toSorted((left, right) =>
				String(left.paid_on).localeCompare(String(right.paid_on))
			)
		)
	);
const slips = (t: Kit) =>
	storedQuery(t, { payslip: { limit: 100 } }).pipe(
		Effect.map(({ payslip }) =>
			payslip.rows.toSorted((left, right) =>
				String(left.period).localeCompare(String(right.period))
			)
		)
	);
/** Every loan line on a payslip, in period order: `[period, direction, amount]`. */
const moved = (t: Kit) =>
	slips(t).pipe(
		Effect.map((rows) =>
			rows.flatMap((slip) =>
				Schema.decodeUnknownSync(PayslipBreakdown)(slip.breakdown)
					.lines.filter((line) => line.source === 'loan_catalog_entry_repayment')
					.map((line) => [slip.period, line.direction, line.amount])
			)
		)
	);

describe('a loan repayment', () => {
	it.live(
		'is taken by the draft as it stands; its run closed, it is changed where it was recorded and the next run gives back the difference; an open one still moves',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* repay(t, 100, '2026-08-10');
				yield* repay(t, 100, '2026-09-10');
				const draft = yield* run(t, '2026-08');
				assert.deepEqual(yield* moved(t), [['2026-08', 'DEDUCT', 100]]);
				const [august, september] = yield* repayments(t);
				assert.ok(august !== undefined && september !== undefined);
				// the draft holds neither, and follows the one it takes
				assert.equal(august.payroll_run_id, null);
				yield* change(t, august.id, 80);
				const first = [['2026-08', 'DEDUCT', 80]];
				assert.deepEqual(yield* moved(t), first);
				yield* closed(t, draft);
				assert.deepEqual(
					(yield* repayments(t)).map((row) => row.payroll_run_id),
					[draft.id, null]
				);
				// closed, the instalment is corrected itself, and August's payslip stands
				yield* change(t, august.id, 50);
				assert.equal(decimalNumber((yield* repayments(t))[0]?.amount), 50);
				assert.deepEqual(yield* moved(t), first);
				// September's is still HR's to change: its run takes what it now says, and gives back August's 30
				yield* change(t, september.id, 250);
				yield* run(t, '2026-09');
				assert.deepEqual(yield* moved(t), [
					...first,
					['2026-09', 'DEDUCT', 250],
					['2026-09', 'ADD', 30]
				]);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live(
		'a closed run took, deleted: the next run gives it back, and the ledger never moves for a loan',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const entitlements = (yield* ledgerRows(t)).filter((row) =>
					['leave', 'claim'].includes(String(row.account))
				).length;
				yield* repay(t, 100, '2026-08-10');
				yield* pay(t, '2026-08');
				const [original] = yield* repayments(t);
				assert.ok(original !== undefined && original.payroll_run_id != null);
				yield* remove(t, original.id);
				assert.deepEqual(yield* repayments(t), []);
				// the closed payslip stands
				assert.deepEqual(yield* moved(t), [['2026-08', 'DEDUCT', 100]]);
				yield* run(t, '2026-09');
				assert.deepEqual(yield* moved(t), [
					['2026-08', 'DEDUCT', 100],
					['2026-09', 'ADD', 100]
				]);
				// loans stay out of the ledger: no row is theirs, no leave or claim row was written, no balance family
				const rows = yield* ledgerRows(t);
				assert.deepEqual(
					rows.filter((row) => String(row.source).startsWith('loan_catalog')),
					[]
				);
				assert.equal(
					rows.filter((row) => ['leave', 'claim'].includes(String(row.account))).length,
					entitlements
				);
				assert.deepEqual(
					Object.keys(yield* accountsIn(t)).filter((family) => family.includes('loan')),
					[]
				);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live('dated in a closed month is taken by the next run, beside that month’s own', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-08');
			yield* repay(t, 100, '2026-09-10');
			yield* repay(t, 100, '2026-08-10');
			assert.deepEqual(yield* moved(t), []);
			const september = yield* run(t, '2026-09');
			assert.deepEqual(yield* moved(t), [
				['2026-09', 'DEDUCT', 100],
				['2026-09', 'DEDUCT', 100]
			]);
			yield* closed(t, september);
			assert.deepEqual(
				(yield* repayments(t)).map((row) => row.payroll_run_id),
				[september.id, september.id]
			);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
});

describe('a loan', () => {
	it.live(
		'with a repayment a closed run has taken is corrected or deleted whole, and the next run gives back what it took',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* repay(t, 100, '2026-08-10');
				yield* repay(t, 100, '2026-09-10');
				yield* pay(t, '2026-08');
				const admin = yield* t.as(t.admin);
				// the principal is HR's to correct, under what payroll has taken too
				yield* admin.act({
					'loan_catalog_entry.update': [
						{ target: yield* current(t, 'loan_catalog_entry', LOAN), set: { quantity: '50' } }
					]
				});
				// the loan goes with its instalments
				yield* admin.act({
					'loan_catalog_entry.delete': [{ target: yield* current(t, 'loan_catalog_entry', LOAN) }]
				});
				assert.equal(
					(yield* storedQuery(t, { loan_catalog_entry: { limit: 10 } })).loan_catalog_entry.rows
						.length,
					0
				);
				assert.equal((yield* repayments(t)).length, 0);
				yield* settled(t);
				// the closed payslip stands; September gives back exactly what August took
				assert.deepEqual(yield* moved(t), [['2026-08', 'DEDUCT', 100]]);
				yield* run(t, '2026-09');
				assert.deepEqual(yield* moved(t), [
					['2026-08', 'DEDUCT', 100],
					['2026-09', 'ADD', 100]
				]);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live('never run through payroll is deleted with its open schedule', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* repay(t, 100, '2026-08-10');
			yield* (yield* t.as(t.admin)).act({
				'loan_catalog_entry.delete': [{ target: yield* current(t, 'loan_catalog_entry', LOAN) }]
			});
			assert.equal((yield* repayments(t)).length, 0);
			yield* run(t, '2026-08');
			assert.deepEqual(yield* moved(t), []);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live(
		'past net pay is carried forward, not refused: the payslip ends at zero and the next run takes the rest',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* repay(t, 999_999, '2026-08-10');
				yield* pay(t, '2026-08');
				assert.deepEqual(yield* moved(t), [['2026-08', 'DEDUCT', 999_999]]);
				const [slip] = yield* slips(t);
				assert.ok(slip !== undefined);
				assert.equal(decimalNumber(slip.net_pay), 0);
				const carried = Schema.decodeUnknownSync(PayslipBreakdown)(slip.breakdown).lines.filter(
					(line) => line.code === RECOVERY
				);
				assert.equal(carried.length, 1);
				const [rest] = carried;
				assert.ok(rest?.direction === 'ADD' && rest.amount > 0);
				// someone still employed: the next run takes it, and no task is raised
				yield* run(t, '2026-09');
				assert.equal(
					(yield* carriedFor(t, '2026-09', '2026-08'))[`${RECOVERY}/EMPLOYEE`],
					-rest.amount
				);
				const { obligation } = yield* storedQuery(t, { obligation: { limit: 200 } });
				assert.deepEqual(
					obligation.rows.filter((row) => row.occurrence_key.startsWith('recovery:')),
					[]
				);
			}).pipe(Effect.provide(workspace({ seed: lent(1_000_000), now: NOW })))
	);
});

// Ending a stint settles a leaver's loans in the stint's own write (`loansOnLastDay`), whoever writes it: final pay
// takes what closed months have not, whole, on the last day, in place of the instalments they have not reached; nothing
// is rescheduled after it, and it follows the last day when that moves. What final pay cannot cover is carried on the
// last payslip, and the run names it in one task for HR to recover outside payroll. The exit cancelled, the routine that
// follows it (docs/0007 §4) puts a final settlement no closed month took back on monthly instalments; one taken stands.
describe('a leaver’s loan', () => {
	const LAST = '2026-09-30';
	/** The tasks a closed run raised for what someone who has left still owes: `[key, state]`. */
	const owing = (t: Kit) =>
		storedQuery(t, { obligation: { limit: 200 } }).pipe(
			Effect.map(({ obligation }) =>
				obligation.rows
					.filter((row) => row.occurrence_key.startsWith('recovery:'))
					.map((row) => [row.occurrence_key, row.state])
			)
		);
	/** The loan scheduled and one month paid, then the stint ended: the last day and a reason, nothing of the loan. */
	const ended = (t: Kit) =>
		Effect.gen(function* () {
			// the schedule as the loan form builds it, and one month of payroll behind it
			for (const row of buildLoanSchedule({
				principal: 6000,
				from: '2026-08-01',
				to: '2026-11-30',
				repayments: []
			}).create)
				yield* repay(t, row.amount, row.paid_on);
			yield* pay(t, '2026-08');
			yield* endStint(t, LAST, 'Resignation');
			yield* settled(t);
		});
	const open = (t: Kit) =>
		repayments(t).pipe(Effect.map((rows) => rows.filter((row) => row.payroll_run_id == null)));
	const cents = (rows: Effect.Success<ReturnType<typeof repayments>>) =>
		Math.round(rows.reduce((sum, row) => sum + (decimalNumber(row.amount) ?? 0), 0) * 100);

	it.live(
		'is settled whole on the last day; what final pay cannot cover is carried and named in one task',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* ended(t);
				// one settlement of what August left, on the last day, and nothing after it
				const [settlement, ...after] = yield* open(t);
				assert.deepEqual(after, []);
				assert.equal(String(settlement?.paid_on), LAST);
				assert.equal(settlement?.kind, 'FINAL_SETTLEMENT');
				assert.equal(decimalNumber(settlement?.amount), 4500);
				assert.equal(
					(yield* storedQuery(t, { loan_catalog_entry: { limit: 10 } })).loan_catalog_entry.rows[0]
						?.repayment_period.to,
					PlainDate.make('2026-11-30')
				);
				assert.deepEqual(yield* owing(t), []);
				// the final run takes all of it: the payslip ends at zero and carries the rest, which one task names at closing
				const september = yield* run(t, '2026-09');
				assert.deepEqual((yield* moved(t)).at(-1), ['2026-09', 'DEDUCT', 4500]);
				const [, final] = yield* slips(t);
				assert.ok(final !== undefined);
				assert.equal(decimalNumber(final.net_pay), 0);
				const carried = Schema.decodeUnknownSync(PayslipBreakdown)(final.breakdown).lines.find(
					(line) => line.code === RECOVERY
				);
				assert.ok(carried !== undefined && carried.amount > 0 && carried.amount < 4500);
				assert.deepEqual(yield* owing(t), []);
				yield* closed(t, september);
				assert.deepEqual(yield* open(t), []);
				assert.deepEqual(yield* owing(t), [[`recovery:${EMPLOYMENT}:2026-09`, 'OPEN']]);
				// nobody's later run takes it
				yield* run(t, '2026-10');
				assert.equal((yield* slips(t)).length, 2);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live(
		'follows the last day, later or earlier: one settlement of what closed months left, on the day it now is',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* ended(t);
				for (const day of ['2026-10-15', '2026-09-12']) {
					// moved on the contract tab: a plain write of the stint's days
					yield* endStint(t, day).pipe(Effect.andThen(settled(t)));
					assert.deepEqual(
						(yield* open(t)).map((row) => [
							String(row.paid_on),
							row.kind,
							decimalNumber(row.amount)
						]),
						[[day, 'FINAL_SETTLEMENT', 4500]]
					);
				}
				// the month of the last day takes it, and no earlier one
				yield* run(t, '2026-09');
				assert.deepEqual((yield* moved(t)).at(-1), ['2026-09', 'DEDUCT', 4500]);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live(
		'is settled whoever ends the stint: an HR controller’s own write of the last day and the exit, on a loan with no schedule',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const stint = yield* stintOf(t);
				yield* (yield* t.as(t.member(['hr_controller']))).act({
					'employment.update': [
						{
							target: { id: stint.id, revision: stint.revision },
							set: {
								effective_range: { from: stint.effective_range.from, to: PlainDate.make(LAST) },
								ending: RESIGNED
							}
						}
					]
				});
				assert.deepEqual(
					(yield* repayments(t)).map((row) => [
						String(row.paid_on),
						row.kind,
						decimalNumber(row.amount)
					]),
					[[LAST, 'FINAL_SETTLEMENT', 6000]]
				);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live(
		'whose exit is cancelled before the final run: the open final settlement goes back to monthly instalments, once',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* ended(t);
				const taken = (yield* repayments(t)).filter((row) => row.payroll_run_id != null);
				yield* endStint(t, null, 'Ended in error').pipe(Effect.andThen(settled(t)));
				// no lump is left for the next run: what no run took is spread over the loan's months after August
				const spread = yield* open(t);
				assert.deepEqual(
					spread.map((row) => String(row.paid_on)),
					['2026-09-01', '2026-10-01', '2026-11-01']
				);
				assert.ok(spread.every((row) => row.kind === 'INSTALMENT'));
				assert.equal(cents(spread) + cents(taken), 6000 * 100);
				assert.equal(new Set(spread.map((row) => decimalNumber(row.amount))).size, 1);
				// what a run had taken is as it was, and settling what is due changes nothing
				yield* settled(t);
				assert.deepEqual(
					(yield* open(t)).map((row) => row.id),
					spread.map((row) => row.id)
				);
				assert.deepEqual(
					(yield* repayments(t)).filter((row) => row.payroll_run_id != null),
					taken
				);
				// each month takes its own instalment, and nobody is asked to recover anything
				yield* pay(t, '2026-09');
				yield* run(t, '2026-10');
				assert.deepEqual((yield* moved(t)).slice(1), [
					['2026-09', 'DEDUCT', 1500],
					['2026-10', 'DEDUCT', 1500]
				]);
				assert.deepEqual(yield* owing(t), []);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live(
		'whose exit is cancelled after a closed final run: the settlement it took stands and nothing is rescheduled',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* ended(t);
				yield* pay(t, '2026-09');
				const before = yield* repayments(t);
				yield* endStint(t, null, 'Ended in error').pipe(Effect.andThen(settled(t)));
				assert.deepEqual(yield* repayments(t), before);
				assert.deepEqual(yield* moved(t), [
					['2026-08', 'DEDUCT', 1500],
					['2026-09', 'DEDUCT', 4500]
				]);
				assert.deepEqual(yield* open(t), []);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
});

// Whom an off-cycle run names says which period it is of (`payroll_run` create): the page sends none.
describe('an off-cycle run that names its people and no period', () => {
	// `withSecond`'s stint
	const SECOND = idOf('employment', uuid(906));
	const FIRST = { employee_id: idOf('employee_profile', uuid(4)), employment_id: EMPLOYMENT };
	const naming = (t: Kit, ...people: readonly (typeof FIRST)[]) =>
		Effect.flatMap(t.as(t.admin), (admin) =>
			admin.act({
				'payroll_run.create': [
					{
						entity_id: ENTITY,
						kind: 'OFF_CYCLE',
						payslips: people.map((person) => ({ ...person, entity_id: ENTITY }))
					}
				]
			})
		);
	const newest = (t: Kit) =>
		storedQuery(t, {
			payroll_run: { fields: ['period'], order_by: { run_number: 'desc' }, limit: 1 }
		}).pipe(Effect.map(({ payroll_run }) => payroll_run.rows[0]?.period));

	it.live('is of the period they are paid in: today’s, or that of the first of them to leave', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* naming(t, FIRST);
			assert.equal(yield* newest(t), '2026-08');
			yield* endStint(t, '2026-07-15', 'Resignation');
			yield* naming(t, FIRST);
			assert.equal(yield* newest(t), '2026-07');
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live('is refused for people who were not employed in one period', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			// the second person joins after the first has left
			const joining = yield* stintOf(t, SECOND);
			yield* (yield* t.as(t.admin)).act({
				'employment.update': [
					{
						target: { id: joining.id, revision: joining.revision },
						set: { effective_range: { from: PlainDate.make('2026-08-01'), to: null } }
					}
				]
			});
			yield* endStint(t, '2026-07-15', 'Resignation');
			const failed = yield* refusal(
				naming(t, FIRST, {
					employee_id: idOf('employee_profile', uuid(904)),
					employment_id: SECOND
				})
			);
			assert.equal(keyOf(failed), 'errors.payroll_run_not_in_group');
		}).pipe(Effect.provide(workspace({ seed: withSecond(seed), now: NOW })))
	);
});

describe('a loan row with an eligibility rule', () => {
	// synthetic: the row of the law in force is given a rule of this test's own, that a loan is repaid within 2026
	const gated = lawWith(seed, {
		loan_catalog: {
			[FESTIVE]: { eligibility: "return ctx.entry.repayment_period.to <= '2026-12-31';" }
		}
	});
	const lend = (t: Kit, to: string) =>
		Effect.flatMap(t.as(t.admin), (caller) =>
			caller.act({
				'loan_catalog_entry.create': [
					{
						entity_id: ENTITY,
						employment_id: EMPLOYMENT,
						catalog_code: FESTIVE,
						quantity: '1000',
						repayment_period: {
							from: PlainDate.make('2026-09-01'),
							to: PlainDate.unsafe(to)
						}
					}
				]
			})
		);
	const loans = (t: Kit) =>
		storedQuery(t, { loan_catalog_entry: { limit: 10 } }).pipe(
			Effect.map(({ loan_catalog_entry }) =>
				loan_catalog_entry.rows.map((row) => [row.id, String(row.repayment_period.to)])
			)
		);
	const NO =
		/W1: LOAN_RECOVERY_FESTIVE_ADVANCE.* is not allowed here: its eligibility rule says no/;

	it.live(
		'is refused where the rule says no, naming the person and the row; corrected as the refusal says, it saves, and an edit cannot break the rule either',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const before = yield* loans(t);
				assert.match(yield* refused(lend(t, '2027-03-31')), NO);
				assert.deepEqual(yield* loans(t), before);
				// the way out the refusal names: correct the entry, then save again
				yield* lend(t, '2026-12-31');
				const after = yield* loans(t);
				assert.equal(after.length, before.length + 1);
				assert.match(
					yield* refused(
						Effect.gen(function* () {
							return yield* (yield* t.as(t.admin)).act({
								'loan_catalog_entry.update': [
									{
										target: yield* current(t, 'loan_catalog_entry', LOAN),
										set: {
											repayment_period: {
												from: PlainDate.make('2026-08-01'),
												to: PlainDate.make('2027-01-31')
											}
										}
									}
								]
							});
						})
					),
					NO
				);
				assert.deepEqual(yield* loans(t), after);
			}).pipe(Effect.provide(workspace({ seed: gated, now: NOW })))
	);
});

describe('a repayment and its loan', () => {
	it.live('stand under one employment and company: another company’s repayment is refused', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const failed = yield* refused(
				admin.act({
					'loan_catalog_entry_repayment.create': [
						{
							entity_id: idOf('entity', uuid(999)),
							employment_id: EMPLOYMENT,
							loan_id: LOAN,
							amount: '100',
							paid_on: PlainDate.make('2026-08-31')
						}
					]
				})
			);
			assert.match(failed, /belongs to the employment and company of its loan/);
		}).pipe(
			Effect.provide(
				workspace({
					seed: {
						...seed,
						entity: [
							...(seed.entity ?? []),
							{ ...seed.entity?.[0], id: uuid(999), code: 'E2', name: 'Another' }
						]
					},
					now: NOW
				})
			)
		)
	);
});
