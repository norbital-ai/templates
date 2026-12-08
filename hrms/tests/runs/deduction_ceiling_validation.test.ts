// The monthly deduction cap (MY EA 1955 s.24(8); SG EA 1968 s.32(1); ID PP 36/2021 art.65), the law's
// `deduction_cap`: an input that takes a month past the cap of the agreed wage is refused at entry; a run whose month
// earns less than that wage meets the cap on what it pays, corrections of earlier periods included, and cannot be marked
// PAID until HR deletes the unpaid run, lowers the input and re-runs. MY and SG final-pay exit slips (and SG s.27(1)(f)
// advances) are exempt; ID caps every wage payment, the final one too.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { evaluate } from '../../src/data/model/jurisdiction/service/expressions.ts';
import { isJsonObject } from '../../src/lib/foundation.ts';
import { idOf } from '../../src/lib/reads.ts';
import { dropped, pay, run } from '../amendment_kit.ts';
import {
	EMPLOYMENT,
	ENTITY,
	current,
	lawAt,
	leaveCreate,
	ledgerWhole,
	pack,
	packTerms,
	refusal,
	stintOf,
	storedQuery,
	uuid,
	wholeDays,
	workspace
} from '../kit.ts';

const STINT = idOf('employment', EMPLOYMENT);
const LOAN = idOf('loan_catalog_entry', uuid(310));
const NOW = '2026-08-20T02:00:00.000Z';

const myWithLoan = (principal: number, catalogCode = 'LOAN_RECOVERY_FESTIVE_ADVANCE') => {
	const base = pack('MY', 'Asia/Kuala_Lumpur', packTerms(3000, 'MANUAL_LABOUR'), {}, [], []);
	return {
		...base,
		loan_catalog_entry: [
			{
				id: LOAN,
				entity_id: ENTITY,
				employment_id: EMPLOYMENT,
				catalog_code: catalogCode,
				quantity: principal,
				repayment_period: { from: '2026-08-01', to: '2026-10-31' }
			}
		]
	};
};

const sgPack = (monthly: number, withAdvance = false) => {
	const base = pack(
		'SG',
		'Asia/Singapore',
		packTerms(monthly),
		{ residency_status: 'CITIZEN' },
		[],
		[]
	);
	if (!withAdvance) return base;
	return {
		...base,
		loan_catalog_entry: [
			{
				id: LOAN,
				entity_id: ENTITY,
				employment_id: EMPLOYMENT,
				catalog_code: 'SALARY_ADVANCE',
				quantity: 4000,
				repayment_period: { from: '2026-08-01', to: '2026-10-31' }
			}
		]
	};
};

const idWithLoan = () => ({
	...pack('ID', 'Asia/Jakarta', packTerms(10_000_000), {}, [], []),
	loan_catalog_entry: [
		{
			id: LOAN,
			entity_id: ENTITY,
			employment_id: EMPLOYMENT,
			catalog_code: 'STAFF_LOAN',
			quantity: 20_000_000,
			repayment_period: { from: '2026-08-01', to: '2026-10-31' }
		}
	]
});

const markPaid = (t: Kit, ran: { readonly id: ReturnType<typeof idOf<'payroll_run'>> }) =>
	Effect.gen(function* () {
		const target = yield* current(t, 'payroll_run', ran.id);
		return yield* (yield* t.as(t.admin)).act({
			'payroll_run.update': [{ target, set: { state: 'PAID' } }]
		});
	});

describe('monthly deduction cap validation flow', () => {
	it.live(
		'MY EA s.24(8): a repayment past 50% of the agreed wage is refused at entry; one within it still blocks PAID when unpaid leave lowers the month, until HR lowers it and re-runs',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const repay = (amount: string) =>
					Effect.gen(function* () {
						return yield* (yield* t.as(t.admin)).act({
							'loan_catalog_entry_repayment.create': [
								{
									entity_id: ENTITY,
									employment_id: STINT,
									loan_id: LOAN,
									amount,
									paid_on: PlainDate.make('2026-08-15')
								}
							]
						});
					});
				// RM2,000 against the agreed RM3,000 = 66.7% > the 50% cap (RM1,500): refused as it is keyed
				const entered = yield* refusal(repay('2000'));
				assert.equal(entered.key, 'errors.deduction_cap_exceeded');
				assert.match(entered.message, /2000\.00.*50%.*1500\.00/);

				// RM1,400 is within the agreed wage's cap, but three days of unpaid leave leave August earning less
				assert.equal((yield* repay('1400')).kind, 'committed');
				yield* (yield* t.as(t.admin)).act({
					'leave_catalog_entry.create': [
						leaveCreate({
							entity_id: ENTITY,
							employment_id: STINT,
							catalog_code: 'NPL',
							days: wholeDays('2026-08-11', '2026-08-12', '2026-08-13')
						})
					]
				});
				yield* t.run_due();

				// Marking the run PAID meets the cap on what it pays, with clear guidance
				const firstRun = yield* run(t, '2026-08');
				const blocked = yield* refusal(markPaid(t, firstRun));
				assert.equal(blocked.key, 'errors.payroll_run_validation_failed');
				assert.match(blocked.message, /EA 1955 s\.24\(8\)/);
				assert.match(blocked.message, /1400\.00 > 50% cap/);
				assert.match(blocked.message, /Delete this unpaid run/);

				// HR deletes the unpaid run, lowers the August repayment to RM1,000, re-runs and marks it PAID
				yield* dropped(t, firstRun);
				const { loan_catalog_entry_repayment } = yield* storedQuery(t, {
					loan_catalog_entry_repayment: { limit: 10 }
				});
				const repayment = loan_catalog_entry_repayment.rows[0];
				assert.ok(repayment !== undefined);
				yield* (yield* t.as(t.admin)).act({
					'loan_catalog_entry_repayment.update': [
						{
							target: yield* current(t, 'loan_catalog_entry_repayment', repayment.id),
							set: { amount: '1000' }
						}
					]
				});
				yield* t.run_due();

				const secondRun = yield* run(t, '2026-08');
				const paid = yield* markPaid(t, secondRun);
				assert.equal(paid.kind, 'committed');
				yield* t.run_due();
				yield* ledgerWhole(t);
			}).pipe(Effect.provide(workspace({ seed: myWithLoan(4000), now: NOW })))
	);

	it.live(
		'MY EA s.24(9): final-pay exit slip with > 50% deduction is exempt and marks PAID cleanly',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				// End employment in August so 2026-08 is the final-pay termination slip
				yield* (yield* t.as(t.admin)).act({
					'employment.update': [
						{
							target: yield* current(t, 'employment', STINT),
							set: {
								effective_range: {
									from: PlainDate.make('2025-01-01'),
									to: PlainDate.make('2026-08-31')
								},
								reason: 'Resignation',
								encash_leave: false
							}
						}
					]
				});
				yield* (yield* t.as(t.admin)).act({
					'loan_catalog_entry_repayment.create': [
						{
							entity_id: ENTITY,
							employment_id: STINT,
							loan_id: LOAN,
							amount: '2000',
							paid_on: PlainDate.make('2026-08-15')
						}
					]
				});
				yield* t.run_due();

				const finalRun = yield* run(t, '2026-08');
				const paid = yield* markPaid(t, finalRun);
				assert.equal(paid.kind, 'committed');
				yield* t.run_due();
				yield* ledgerWhole(t);
			}).pipe(Effect.provide(workspace({ seed: myWithLoan(4000), now: NOW })))
	);

	it.live(
		'SG EA s.32(1): a non-exempt deduction past 50% of the agreed wage is refused at entry; a s.27(1)(f) SALARY_ADVANCE past it is exempt and the run marks PAID',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const recover = (quantity: string) =>
					Effect.gen(function* () {
						return yield* (yield* t.as(t.admin)).act({
							'adhoc_catalog_entry.create': [
								{
									entity_id: ENTITY,
									employment_id: STINT,
									catalog_code: 'DAMAGE_RECOVERY',
									description: 'Damaged equipment recovery',
									quantity,
									incurred_on: PlainDate.make('2026-08-15')
								}
							]
						});
					});
				// S$1,800 DAMAGE_RECOVERY against the agreed S$3,000 = 60% > the 50% cap (S$1,500): refused as it is keyed
				const entered = yield* refusal(recover('1800'));
				assert.equal(entered.key, 'errors.deduction_cap_exceeded');
				assert.match(entered.message, /1800\.00.*50%.*1500\.00/);

				// S$700 is within it; an S$1,600 SALARY_ADVANCE repayment (> 50% alone) is s.27(1)(f) exempt
				assert.equal((yield* recover('700')).kind, 'committed');
				yield* (yield* t.as(t.admin)).act({
					'loan_catalog_entry_repayment.create': [
						{
							entity_id: ENTITY,
							employment_id: STINT,
							loan_id: LOAN,
							amount: '1600',
							paid_on: PlainDate.make('2026-08-15')
						}
					]
				});
				yield* t.run_due();

				const ran = yield* run(t, '2026-08');
				const paid = yield* markPaid(t, ran);
				assert.equal(paid.kind, 'committed');
				yield* t.run_due();
				yield* ledgerWhole(t);
			}).pipe(Effect.provide(workspace({ seed: sgPack(3000, true), now: NOW })))
	);

	it.live(
		'SG EA s.32(1): a correction of a paid period counts toward the month that carries it, and blocks PAID past the cap',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const recover = (quantity: string, on: string) =>
					Effect.gen(function* () {
						return yield* (yield* t.as(t.admin)).act({
							'adhoc_catalog_entry.create': [
								{
									entity_id: ENTITY,
									employment_id: STINT,
									catalog_code: 'DAMAGE_RECOVERY',
									description: 'Damaged equipment recovery',
									quantity,
									incurred_on: PlainDate.unsafe(on)
								}
							]
						});
					});
				yield* pay(t, '2026-08');
				// S$1,400 keyed in paid August and S$1,400 in September: each month's own inputs stay within S$1,500
				assert.equal((yield* recover('1400', '2026-08-15')).kind, 'committed');
				assert.equal((yield* recover('1400', '2026-09-15')).kind, 'committed');
				yield* t.run_due();
				// September carries August's difference: S$2,800 taken from S$3,000 is past the cap
				const september = yield* run(t, '2026-09');
				const blocked = yield* refusal(markPaid(t, september));
				assert.equal(blocked.key, 'errors.payroll_run_validation_failed');
				assert.match(blocked.message, /EA 1968 s\.32\(1\)/);
				assert.match(blocked.message, /2800\.00 > 50% cap 1500/);
			}).pipe(Effect.provide(workspace({ seed: sgPack(3000), now: NOW })))
	);

	it.live(
		'ID PP 36/2021 art.65: an instalment past 50% of the agreed wage is refused at entry, and the final wage payment is capped as well',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const repay = (amount: string, on: string) =>
					Effect.gen(function* () {
						return yield* (yield* t.as(t.admin)).act({
							'loan_catalog_entry_repayment.create': [
								{
									entity_id: ENTITY,
									employment_id: STINT,
									loan_id: LOAN,
									amount,
									paid_on: PlainDate.unsafe(on)
								}
							]
						});
					});
				// Rp6,000,000 against the agreed Rp10,000,000 = 60% > the 50% cap (Rp5,000,000): refused as it is keyed
				const entered = yield* refusal(repay('6000000', '2026-08-15'));
				assert.equal(entered.key, 'errors.deduction_cap_exceeded');
				assert.match(entered.message, /6000000\.00.*50%.*5000000\.00/);

				// the stint ends in August: an entry leaves its final month to the run, which art.65 still caps (no leave paid
				// out, so the final wage payment is the agreed wage)
				const stint = yield* stintOf(t);
				yield* (yield* t.as(t.admin)).act({
					'employment.update': [
						{
							target: { id: stint.id, revision: stint.revision },
							set: {
								effective_range: {
									from: stint.effective_range.from,
									to: PlainDate.make('2026-08-31')
								},
								reason: 'Resignation',
								encash_leave: false
							}
						}
					]
				});
				assert.equal((yield* repay('6000000', '2026-08-31')).kind, 'committed');
				yield* t.run_due();
				const finalRun = yield* run(t, '2026-08');
				const blocked = yield* refusal(markPaid(t, finalRun));
				assert.equal(blocked.key, 'errors.payroll_run_validation_failed');
				assert.match(blocked.message, /PP 36\/2021 art\.65/);
			}).pipe(Effect.provide(workspace({ seed: idWithLoan(), now: NOW })))
	);
});

describe('the PAID cap check at a large company', () => {
	// Nihon's January is 89 payslips in an entity of 292 stints (every rehire is one): the check reads every line of every
	// payslip, and finds a stint only for a payslip over the cap.
	const SLIPS = 120,
		STINTS = 400,
		LINES = 40;
	const stints = Array.from({ length: STINTS }, (_, i) => ({
		id: `stint-${i}`,
		employee_number: `E${i}`,
		effective_range: { from: '2020-01-01', to: null }
	}));
	const slip = (i: number, loan: number) => ({
		id: `slip-${i}`,
		employee_id: `person-${i}`,
		// the payslips belong to the last stints, so a search from the front walks nearly all of them
		employment_id: `stint-${STINTS - 1 - i}`,
		period: '2026-01',
		gross_earnings: 3000,
		total_deductions: 300 + loan,
		net_pay: 2700 - loan,
		breakdown: {
			lines: [
				...Array.from({ length: LINES - 1 }, (_, l) => ({
					code: `ALLOWANCE_${l}`,
					subtotal: 'FIXED_ALLOWANCE',
					direction: 'ADD',
					party: 'EMPLOYEE',
					amount: 10
				})),
				{
					code: 'LOAN_RECOVERY',
					subtotal: 'NET',
					direction: 'DEDUCT',
					party: 'EMPLOYEE',
					amount: loan
				}
			]
		}
	});
	for (const [code, rule] of [
		['MY', 'DEDUCTION_CEILING'],
		['SG', 'DEDUCTION_LIMIT'],
		['ID', 'DEDUCTION_CEILING']
	] as const)
		it(`${code} checks ${SLIPS} payslips within its budget and still names the one over the cap`, () => {
			const law = lawAt(code, '2026-01-31');
			const row = law.rows.registered_rule.find((r) => r.code === rule);
			const validate = row?.validate;
			assert.ok(typeof validate === 'string', rule);
			const lookup = {
				...(isJsonObject(law.settings.lookup) ? law.settings.lookup : {}),
				...(isJsonObject(row?.lookup) ? row.lookup : {}),
				// as the run's rules read it (`contracts.ts`)
				deduction_cap: law.settings.deduction_cap ?? null
			};
			const context = (loans: readonly number[]) => ({
				lookup,
				entry: {
					id: 'run',
					entity_id: ENTITY,
					state: 'PAID',
					salary_coverage: { from: '2026-01-01', to: '2026-01-31' }
				},
				reads: { payslip: loans.map((loan, i) => slip(i, loan)), employment: stints }
			});
			assert.equal(evaluate(validate, 'CALCULATION', context(Array(SLIPS).fill(100)), rule), true);
			const verdict = evaluate(
				validate,
				'CALCULATION',
				context(Array.from({ length: SLIPS }, (_, i) => (i === 7 ? 2900 : 100))),
				rule
			);
			assert.ok(
				typeof verdict === 'string' && verdict.includes(`E${STINTS - 1 - 7}`),
				String(verdict)
			);
		});
});
