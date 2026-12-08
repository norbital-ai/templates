// The monthly deduction cap (MY EA 1955 s.24(8); SG EA 1968 s.32(1)), the law's `deduction_cap`: an input that takes a
// month past the cap of the agreed wage is refused at entry; a run whose month earns less than that wage meets the cap
// on what it pays, and cannot be marked PAID until HR deletes the unpaid run, lowers the input and re-runs. Final-pay
// exit slips (and SG s.27(1)(f) advances) are exempt.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { idOf } from '../../src/lib/reads.ts';
import { dropped, run } from '../amendment_kit.ts';
import {
	EMPLOYMENT,
	ENTITY,
	current,
	leaveCreate,
	ledgerWhole,
	pack,
	packTerms,
	refusal,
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
});
