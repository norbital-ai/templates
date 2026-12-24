// What a statutory row returns decides what happens. Below zero, a row whose statute has the employer repay pays an `ADD`
// line on that run and the year's total falls by the refund; any other stops at zero and the next run nets it.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { payslipTotals } from '../../src/data/model/employee_profile/employee_balance/service/posting_plans.ts';
import { calculatePayroll } from '../../src/data/model/payroll_run/service/engine.ts';
import { payslipInput, type Written } from './kit.ts';
import { jsonObject } from '../../src/lib/foundation.ts';
import { breakdownOf } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';

const payslip = (written: Written) => calculatePayroll(payslipInput(written));
const subtotal = (code: string, previous: string | null) =>
	previous === null ? { code, name: code } : { code, name: code, previous };
const owing = (amount: number, lookup: object = {}): Written => ({
	run: {
		id: 'run',
		entity_id: 'entity',
		kind: 'ON_CYCLE',
		pay_date: '2026-12-25',
		salary_coverage: { from: '2026-12-01', to: '2026-12-31' }
	},
	settings: { code: 'XX', lookup: { working_days: 22 } },
	subtotals: [subtotal('BASE', null), subtotal('TAX', 'BASE'), subtotal('NET', 'TAX')],
	allowance: [],
	overtime: [],
	statutory: [
		{
			code: 'WITHHOLDING',
			name: 'WITHHOLDING',
			kind: 'TAX',
			subtotal: 'TAX',
			eligibility: 'return true;',
			employee_amount: `return ${amount};`,
			lookup: { ...lookup }
		}
	],
	leave_catalog: [],
	claim_catalog: [],
	adhoc_catalog: [],
	loan_catalog: [],
	employee: { id: 'employee' },
	employment: {
		id: 'contract',
		effective_range: { from: '2020-01-01', to: null },
		service_started_on: '2020-01-01',
		terms: {
			rate: { amount: 5000, unit: 'MONTHLY' },
			normal_hours_per_day: 8,
			normal_hours_per_week: 40,
			normal_days_per_week: 5
		}
	},
	employer: { id: 'entity' },
	balance: {
		used: () => 0,
		account: { statutory_contribution: { 'WITHHOLDING.employee': 1000 } }
	}
});
/** What the payslip adds to the year's statutory totals. */
const added = (input: Written) =>
	payslipTotals(jsonObject(breakdownOf(payslip(input))), '2026-12-25', {
		scope: 'XX',
		taxYearStart: 1,
		byMonth: []
	})
		.filter((row) => row.account === 'statutory')
		.map(({ code, measure, amount }) => [code, measure, amount]);
const taxLine = (input: Written) =>
	payslip(input).lines.find((line) => line.code === 'WITHHOLDING');

describe('a statutory row', () => {
	it('above zero is a deduction, and the year’s total rises', () => {
		const input = owing(300);
		assert.equal(taxLine(input)?.direction, 'DEDUCT');
		assert.equal(payslip(input).net_pay, 4700);
		assert.deepEqual(added(input), [['WITHHOLDING.employee', 'paid', 300]]);
	});
	it('at zero has no line, and the year’s total stands', () => {
		const input = owing(0, { below_zero: 'REFUND' });
		assert.equal(taxLine(input), undefined);
		assert.deepEqual(added(input), []);
	});
	it('below zero with REFUND pays an ADD line, and the year’s total falls by the refund', () => {
		const input = owing(-300, { below_zero: 'REFUND' });
		const result = payslip(input);
		assert.equal(result.statutory[0]?.employee, -300);
		assert.equal(result.statutory[0]?.employee_ytd, 700);
		const line = taxLine(input);
		assert.equal(line?.direction, 'ADD');
		assert.equal(line?.amount, 300);
		assert.equal(result.net_pay, 5300);
		assert.deepEqual(added(input), [['WITHHOLDING.employee', 'paid', -300]]);
	});
	it('below zero with no route stops at zero and carries: nothing is lost or repaid', () => {
		const input = owing(-300);
		const result = payslip(input);
		assert.equal(result.statutory[0]?.employee, 0);
		assert.equal(result.statutory[0]?.employee_ytd, 1000);
		assert.equal(taxLine(input), undefined);
		assert.equal(result.net_pay, 5000);
		assert.deepEqual(added(input), []);
	});
	it('never shows a negative line', () => {
		for (const input of [owing(-300, { below_zero: 'REFUND' }), owing(-300)])
			assert.ok(payslip(input).lines.every((line) => line.amount >= 0));
	});
});
