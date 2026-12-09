// What a leaver's or a transfer's loan still owes is written as a repayment amount: it must be the exact decimal the
// stored amounts leave, never a float remainder. Before, 1000 less a repaid 333.33 was written as "666.6700000000001".
import { describe, expect, it } from '@effect/vitest';
import { outstandingOf } from '../../src/lib/ui/person/stint_loans.ts';

describe('a loan’s outstanding amount', () => {
	it('is the exact decimal the stored principal and sealed repayments leave', () => {
		const [loan] = outstandingOf(
			[{ id: 'loan_1', quantity: '1000' }],
			[{ loan_id: 'loan_1', amount: '333.33', payroll_run_id: 'run_1' }]
		);
		expect(loan?.amount).toBe(666.67);
	});

	it('sums several sealed repayments exactly and ignores the open schedule', () => {
		const [loan] = outstandingOf(
			[{ id: 'loan_1', quantity: '0.3' }],
			[
				{ loan_id: 'loan_1', amount: '0.1', payroll_run_id: 'run_1' },
				{ loan_id: 'loan_1', amount: '0.1', payroll_run_id: 'run_2' },
				{ loan_id: 'loan_1', amount: '0.05', payroll_run_id: null }
			]
		);
		expect(loan?.amount).toBe(0.1);
	});

	it('leaves out a loan repaid in full', () => {
		expect(
			outstandingOf(
				[{ id: 'loan_1', quantity: '0.3' }],
				[
					{ loan_id: 'loan_1', amount: '0.1', payroll_run_id: 'run_1' },
					{ loan_id: 'loan_1', amount: '0.2', payroll_run_id: 'run_2' }
				]
			)
		).toEqual([]);
	});
});
