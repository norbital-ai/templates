// Monthly deduction ceiling validation on payroll_run.update (UNPAID -> PAID):
// HR creates the unpaid run, sees which employee breached the statutory 50% cap (MY EA 1955 s.24(8); SG EA 1968
// s.32(1)), cannot mark the run PAID until they delete the unpaid run, adjust the loan repayment or deduction input
// for that month, re-run payroll, and then mark it PAID. Final-pay exit slips (and SG s.27(1)(f) advances) are exempt.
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
	ledgerWhole,
	pack,
	packTerms,
	refusal,
	storedQuery,
	uuid,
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
		'MY EA s.24(8): loan repayment > 50% of gross blocks PAID; HR deletes unpaid run, lowers instalment <= 50%, re-runs and marks PAID',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				// RM2,000 loan repayment against RM3,000 gross = 66.7% > 50% cap (RM1,500)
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

				// Step 1: Creating the UNPAID run succeeds so HR can inspect the payslips
				const firstRun = yield* run(t, '2026-08');

				// Step 2: Marking PAID is refused with clear guidance
				const blocked = yield* refusal(markPaid(t, firstRun));
				assert.equal(blocked.key, 'errors.payroll_run_validation_failed');
				assert.match(blocked.message, /EA 1955 s\.24\(8\)/);
				assert.match(blocked.message, /2000\.00 > 50% cap 1500\.00/);
				assert.match(blocked.message, /Delete this unpaid run/);

				// Step 3: HR deletes the unpaid run, lowers the August repayment to RM1,400 (<= RM1,500), re-runs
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
							set: { amount: '1400' }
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
		'SG EA s.32(1): non-exempt deduction > 50% blocks PAID until HR deletes run and amends input; s.27(1)(f) SALARY_ADVANCE > 50% is exempt',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				// S$1,800 DAMAGE_RECOVERY against S$3,000 gross = 60% > 50% cap (S$1,500)
				yield* (yield* t.as(t.admin)).act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: STINT,
							catalog_code: 'DAMAGE_RECOVERY',
							description: 'Damaged equipment recovery',
							quantity: '1800',
							incurred_on: PlainDate.make('2026-08-15')
						}
					]
				});
				yield* t.run_due();

				const firstRun = yield* run(t, '2026-08');
				const blocked = yield* refusal(markPaid(t, firstRun));
				assert.equal(blocked.key, 'errors.payroll_run_validation_failed');
				assert.match(blocked.message, /EA 1968 s\.32\(1\)/);
				assert.match(blocked.message, /1800\.00 > 50% cap 1500\.00/);

				// HR deletes unpaid run, lowers DAMAGE_RECOVERY to S$700, adds an exempt S$2,000 SALARY_ADVANCE repayment
				yield* dropped(t, firstRun);
				const { adhoc_catalog_entry } = yield* storedQuery(t, {
					adhoc_catalog_entry: { where: { catalog_code: { eq: 'DAMAGE_RECOVERY' } }, limit: 10 }
				});
				const entry = adhoc_catalog_entry.rows[0];
				assert.ok(entry !== undefined);
				yield* (yield* t.as(t.admin)).act({
					'adhoc_catalog_entry.update': [
						{
							target: yield* current(t, 'adhoc_catalog_entry', entry.id),
							set: { quantity: '700' }
						}
					]
				});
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

				// Non-exempt deductions = S$700 <= S$1,500 cap; SALARY_ADVANCE S$1,600 (> 50% alone) is s.27(1)(f) exempt -> PAID commits!
				const secondRun = yield* run(t, '2026-08');
				const paid = yield* markPaid(t, secondRun);
				assert.equal(paid.kind, 'committed');
				yield* t.run_due();
				yield* ledgerWhole(t);
			}).pipe(Effect.provide(workspace({ seed: sgPack(3000, true), now: NOW })))
	);
});
