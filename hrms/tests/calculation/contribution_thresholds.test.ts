import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { calculatePayroll } from '../../src/data/model/payroll_run/service/engine.ts';
import { breakdownOf } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import {
	workbookOf,
	type Sheet
} from '../../src/data/model/payroll_run/service/exports/salary_listing_export.ts';
import { lawsOf } from '../../src/data/model/jurisdiction/service/law.ts';
import { lawWith, ruleFixture } from '../kit.ts';
import { payslipInput, type Written } from './kit.ts';

const fixture = lawWith(ruleFixture('ZZ'), {
	statutory_contribution_catalog: {
		FUND: {
			lookup: { threshold: 1234, rate: 0.0375 },
			eligibility:
				"return get(ctx.subject.employment.terms,'work_authorisation_category','') === 'MEMBER';",
			employee_amount:
				'return Math.max(0, ctx.subtotals.ORDINARY_WAGES - ctx.lookup.threshold) * ctx.lookup.rate;',
			employer_amount: 'return 0;'
		}
	}
});
const law = lawsOf(fixture)('ZZ', '2026-06-25');
if (!law) throw new Error('Missing synthetic contribution law');

const input = (options: { salary: number; pass?: string }): Written => ({
	run: {
		id: 'run-fixture',
		entity_id: 'entity-fixture',
		kind: 'ON_CYCLE',
		pay_date: '2026-06-25',
		salary_coverage: { from: '2026-06-01', to: '2026-06-30' }
	},
	settings: law.settings,
	subtotals: law.rows.subtotal,
	allowance: law.rows.allowance_catalog,
	overtime: law.rows.overtime_catalog,
	statutory: law.rows.statutory_contribution_catalog,
	leave_catalog: law.rows.leave_catalog,
	claim_catalog: law.rows.claim_catalog,
	adhoc_catalog: law.rows.adhoc_catalog,
	loan_catalog: law.rows.loan_catalog,
	employee: { id: 'emp-fixture', date_of_birth: '1990-01-01', gender: 'MALE' },
	employment: {
		id: 'stint-fixture',
		effective_range: { from: '2024-01-01', to: null },
		service_started_on: '2024-01-01',
		engagement: 'EMPLOYEE',
		payroll: { date_of_birth: '1990-01-01', gender: 'MALE' },
		terms: {
			rate: { amount: options.salary, unit: 'MONTHLY' },
			normal_hours_per_day: 8,
			normal_hours_per_week: 40,
			normal_days_per_week: 5,
			residency_status: 'CITIZEN',
			...(options.pass == null ? {} : { work_authorisation_category: options.pass })
		},
		statutory_parameters: {}
	},
	employer: { id: 'entity-fixture', statutory_parameters: {} },
	balance: { account: {}, used: () => 0 }
});

const priced = (written: Written) => calculatePayroll(payslipInput(written));
const statOf = (res: ReturnType<typeof calculatePayroll>, code: string) =>
	res.statutory.find((row) => row.code === code)?.employee ?? 0;

describe('Fictional threshold and salary listing', () => {
	it('applies eligibility before marginal rounding and keeps a dependent deduction separate', () => {
		for (const salary of [1200, 1234, 1235, 1236, 1270, 2079]) {
			const enrolled = priced(input({ salary, pass: 'MEMBER' }));
			const outside = priced(input({ salary, pass: 'VISITOR' }));
			const cents = Math.floor((Math.max(0, salary - 1234) * 375 + 50) / 100);
			assert.equal(statOf(enrolled, 'FUND'), cents / 100);
			assert.equal(statOf(outside, 'FUND'), 0);
			assert.equal(statOf(enrolled, 'TAX'), Math.round(((salary * 100 - cents) * 2) / 100) / 100);
		}
	});

	it('keeps the wage subtotal before deductions and identifies catalogue columns in the export', () => {
		const res = priced(input({ salary: 2234, pass: 'MEMBER' }));
		const grossPoint = res.subtotals.find((s) => s.code === 'ORDINARY_WAGES')?.value;
		assert.equal(grossPoint, 2234);
		assert.equal(statOf(res, 'FUND'), 37.5);
		assert.equal(res.net_pay, 2234 - 37.5 - 43.93);
		const sheet: Sheet = {
			company: 'Example Co',
			currency: 'USD',
			period: '2026-06',
			offCycle: false,
			people: [
				{
					position: 'Engineer',
					department: 'Ops',
					code: 'A001',
					name: 'Casey',
					identity: 'A-001',
					joined: '2024-01-01',
					left: '',
					breakdown: breakdownOf(res),
					gross: grossPoint ?? 0,
					net: res.net_pay,
					tax: 43.93,
					contributions: 37.5,
					employer: res.employer_cost
				}
			]
		};
		const wb = workbookOf([sheet]);
		const ws = wb.getWorksheet('JUN 2026');
		assert.ok(ws);
		const headers = Array.from({ length: ws.columnCount }, (_, i) =>
			String(ws.getRow(4).getCell(i + 1).value ?? '')
		);
		assert.ok(headers.includes('FUND'));
		assert.ok(headers.includes('TAX'));
		assert.ok(!headers.includes('GROSS EARNINGS (PERIOD ONLY)'));
	});
});
