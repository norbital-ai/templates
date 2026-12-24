// What a leaver's or a transfer's loan still owes is written as a repayment amount: it must be the exact decimal the
// stored amounts leave, never a float remainder. A repayment counts once closed months took it.
import { describe, expect, it } from '@effect/vitest';
import { BigDecimal } from 'effect';
import { owedOf } from '../../src/data/model/entry/loan_catalog_entry/service/loan_settlement.ts';

describe('what a loan still owes', () => {
	it('is the exact decimal the stored principal and the repayments taken leave', () => {
		expect(BigDecimal.format(owedOf('1000', [{ amount: '333.33' }]))).toBe('666.67');
	});

	it('sums several repayments taken exactly', () => {
		expect(BigDecimal.format(owedOf('0.3', [{ amount: '0.1' }, { amount: '0.1' }]))).toBe('0.1');
	});

	it('is nothing for a loan repaid in full', () => {
		expect(BigDecimal.isPositive(owedOf('0.3', [{ amount: '0.1' }, { amount: '0.2' }]))).toBe(
			false
		);
	});
});
