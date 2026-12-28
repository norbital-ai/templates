// Verifies Malaysia statutory treatment for Per Diem Allowance (cross-state), Fixed Transport Allowance,
// Corporate Duty Allowance, Annual Leave Encashment, and Annual Leave Deduction (over-taken exit clawback),
// including EPF, SOCSO, EIS, SKBBK, HRDF, PCB, ORP inclusion, and Form EA box/cap mapping.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from '@effect/vitest';
import { Schema } from 'effect';
import { lawsOf } from '../../src/data/model/jurisdiction/service/law.ts';
import {
	FormRules,
	boxTotal,
	yearReturn
} from '../../src/data/model/obligation/service/tax_return.ts';
import {
	calculatePayroll,
	type PayrollInput
} from '../../src/data/model/payroll_run/service/engine.ts';
import { breakdownOf } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { JsonObject } from '../../src/lib/contracts.ts';
import { payLaw } from './kit.ts';

const LAW_DATE = '2026-08-31';
const MY_DIR = join(process.cwd(), 'seed/public/jurisdiction/MY');
const rowsOf = (file: string) =>
	Schema.decodeUnknownSync(Schema.Array(JsonObject))(
		JSON.parse(readFileSync(join(MY_DIR, file), 'utf8'))
	);
const MY_RAW = lawsOf({
	jurisdiction: rowsOf('jurisdiction.json').map((row) => ({ true_as_of: '2000-01-01', ...row })),
	jurisdiction_change: rowsOf('jurisdiction_change.json')
})('MY', LAW_DATE);
assert.ok(MY_RAW !== undefined);
const MY_LAW = payLaw(MY_RAW);

/** Builds a consistent cumulative MY YTD subtotal map (every checkpoint up to SEPARATION_PAY holds `regular`, then `+travel`). */
const ytdChain = (regular: number, travel = 0): Record<string, number> => ({
	BASIC: regular,
	PRORATED: regular,
	PAID_BASIC: regular,
	REGULAR_PAY: regular,
	EXEMPT_ALLOWANCES: regular,
	CHILDCARE: regular,
	WAGE_ARREARS: regular,
	COMMISSION: regular,
	IRREGULAR_COMMISSION: regular,
	AWARDS: regular,
	LONG_SERVICE: regular,
	INCENTIVE_OT: regular,
	ORDINARY_WAGES: regular,
	ADDITIONAL_WAGES: regular,
	SEPARATION_PAY: regular,
	OFFICIAL_TRAVEL: regular + travel,
	FINAL_PAY: regular + travel,
	ZAKAT: regular + travel,
	NET: regular + travel
});

const baseInput = (
	overrides: {
		readonly salary?: number;
		readonly allowances?: Record<string, { readonly amount: number }>;
		readonly leave?: PayrollInput['entries']['leave_catalog_entry'];
		readonly adhoc?: PayrollInput['entries']['adhoc_catalog_entry'];
		readonly ytd?: Record<string, number>;
		readonly back_pay?: PayrollInput['back_pay'];
	} = {}
): PayrollInput => ({
	run: {
		kind: 'ON_CYCLE',
		pay_date: LAW_DATE,
		salary_coverage: { from: '2026-08-01', to: '2026-08-31' }
	},
	law: MY_LAW,
	employee: {
		id: 'emp-1',
		date_of_birth: '1990-05-15',
		gender: 'MALE'
	},
	employment: {
		id: 'stint-1',
		engagement: 'EMPLOYEE',
		effective_range: { from: '2024-01-01', to: null },
		service_started_on: '2024-01-01',
		payroll: { date_of_birth: '1990-05-15', gender: 'MALE', marital_status: 'SINGLE' },
		family: [],
		statutory_parameters: { statutory: { PCB: { socso_eis_relief: true } } },
		terms: {
			rate: { amount: overrides.salary ?? 4500, unit: 'MONTHLY' },
			residency_status: 'CITIZEN',
			normal_hours_per_day: 8,
			normal_hours_per_week: 40,
			normal_days_per_week: 5,
			...(overrides.allowances === undefined ? {} : { allowances: overrides.allowances })
		}
	},
	employer: {
		id: 'ent-1',
		payment_schedule: { frequency: 'MONTHLY', non_working_weekdays: [0, 6] },
		statutory_parameters: { hrd_registration_class: 'COMPULSORY' }
	},
	balance: {
		used: () => 0,
		account: {
			// Seven prior months (Jan–Jul) so August sits cleanly inside the PCB tax bands while staying below the RM6,000 SOCSO/EIS/SKBBK ceiling
			ytd: overrides.ytd ?? ytdChain((overrides.salary ?? 4500) * 7),
			statutory_contribution: {},
			month: {}
		}
	},
	entries: {
		leave_catalog_entry: overrides.leave ?? [],
		claim_catalog_entry: [],
		adhoc_catalog_entry: overrides.adhoc ?? [],
		loan_catalog_entry: [],
		loan_catalog_entry_repayment: []
	},
	work: { days: [] },
	work_events: [],
	back_pay: overrides.back_pay ?? []
});

const scheme = (result: ReturnType<typeof calculatePayroll>, code: string) =>
	result.statutory.find((row) => row.code === code) ?? { employee: 0, employer: 0 };

const eaRules = () => {
	const ea = MY_RAW.rows.registered_effect.find((row) => row.code === 'EA_FORM');
	assert.ok(ea !== undefined);
	return Schema.decodeUnknownSync(FormRules)(ea.lookup);
};

describe('Malaysia statutory compliance for the 5 allowance & leave items', () => {
	it('Per Diem Allowance (cross-state): exempt from EPF, SOCSO, EIS, SKBBK, HRDF, and PCB; reported in Form EA Box F', () => {
		const plain = calculatePayroll(baseInput({ salary: 5000 }));
		const withPerDiem = calculatePayroll(
			baseInput({
				salary: 5000,
				adhoc: [
					{
						id: 'pd-1',
						catalog_code: 'PER_DIEM_ALLOWANCE',
						incurred_on: '2026-08-12',
						quantity: 500,
						unit: 'MONEY'
					}
				]
			})
		);

		assert.equal(Number((withPerDiem.net_pay - plain.net_pay).toFixed(2)), 500);
		for (const code of ['EPF', 'SOCSO', 'EIS', 'SKBBK', 'HRDF', 'PCB']) {
			assert.deepEqual(
				[scheme(withPerDiem, code).employee, scheme(withPerDiem, code).employer],
				[scheme(plain, code).employee, scheme(plain, code).employer],
				`${code} should not change on PER_DIEM_ALLOWANCE`
			);
		}

		const ret = yearReturn(
			eaRules(),
			[
				{
					employee_id: 'emp-1',
					period: '2026-08',
					pay_date: LAW_DATE,
					breakdown: breakdownOf(withPerDiem)
				}
			],
			'2026'
		);
		assert.deepEqual(ret.unplaced, []);
		assert.equal(boxTotal(ret.people.get('emp-1') ?? [], 'F'), 500);
		assert.equal(boxTotal(ret.people.get('emp-1') ?? [], 'B1c'), 0);
	});

	it('Fixed Transport Allowance: exempt from EPF/SOCSO/EIS/SKBBK/HRDF and ORP; PCB-exempt up to RM6,000/yr combined with TRAVEL_OFFICIAL', () => {
		const plain = calculatePayroll(baseInput({ salary: 5000 }));
		const withinCap = calculatePayroll(
			baseInput({
				salary: 5000,
				allowances: { TRANSPORT_ALLOWANCE: { amount: 500 } }
			})
		);

		// Within RM6,000/yr: zero change to all 6 statutory schemes
		assert.equal(Number((withinCap.net_pay - plain.net_pay).toFixed(2)), 500);
		for (const code of ['EPF', 'SOCSO', 'EIS', 'SKBBK', 'HRDF', 'PCB']) {
			assert.deepEqual(
				[scheme(withinCap, code).employee, scheme(withinCap, code).employer],
				[scheme(plain, code).employee, scheme(plain, code).employer],
				`${code} should not change on TRANSPORT_ALLOWANCE within RM6,000/yr`
			);
		}

		// Excluded from ORP (include_in_rate: false): leave payout equals basic / 26, not (basic + transport) / 26
		const leaveWithTransport = calculatePayroll(
			baseInput({
				salary: 5200,
				allowances: { TRANSPORT_ALLOWANCE: { amount: 520 } },
				leave: [
					{
						id: 'al-enc',
						catalog_code: 'ANNUAL_LEAVE',
						encashment: true,
						incurred_on: '2026-08-31',
						quantity: 1,
						unit: 'DAY'
					}
				]
			})
		);
		const alLine = leaveWithTransport.lines.find((l) => l.code === 'ANNUAL_LEAVE');
		assert.equal(alLine?.amount, 200);

		// Crossing RM6,000/yr cap (YTD official travel RM5,800 + RM500 transport = RM300 excess):
		// EPF/SOCSO/EIS/SKBBK/HRDF stay unchanged, while PCB increases on the RM300 excess
		const overCap = calculatePayroll(
			baseInput({
				salary: 5000,
				allowances: { TRANSPORT_ALLOWANCE: { amount: 500 } },
				ytd: ytdChain(35000, 5800)
			})
		);
		const atSameYtdNoTransport = calculatePayroll(
			baseInput({
				salary: 5000,
				ytd: ytdChain(35000, 5800)
			})
		);
		for (const code of ['EPF', 'SOCSO', 'EIS', 'SKBBK', 'HRDF']) {
			assert.deepEqual(
				[scheme(overCap, code).employee, scheme(overCap, code).employer],
				[scheme(atSameYtdNoTransport, code).employee, scheme(atSameYtdNoTransport, code).employer],
				`${code} stays exempt even above RM6,000/yr`
			);
		}
		assert.ok(
			scheme(overCap, 'PCB').employee > scheme(atSameYtdNoTransport, 'PCB').employee,
			'PCB should tax TRANSPORT_ALLOWANCE excess above RM6,000/yr'
		);

		// Back-dated TRANSPORT_ALLOWANCE pushing over RM6,000/yr is taxed once as additional remuneration (MTD D(2)),
		// never projected across remaining months like recurring monthly pay
		const overCapBackPay = calculatePayroll(
			baseInput({
				salary: 5000,
				allowances: { TRANSPORT_ALLOWANCE: { amount: 500 } },
				ytd: ytdChain(35000, 5500),
				back_pay: [
					{
						code: 'TRANSPORT_ALLOWANCE',
						label: 'TRANSPORT_ALLOWANCE',
						subtotal: 'OFFICIAL_TRAVEL',
						amount: 500,
						direction: 'ADD',
						party: 'EMPLOYEE',
						source: 'allowance_catalog',
						back_pay_period: '2026-07'
					}
				]
			})
		);
		const overCapRecurring = calculatePayroll(
			baseInput({
				salary: 5000,
				allowances: { TRANSPORT_ALLOWANCE: { amount: 1000 } },
				ytd: ytdChain(35000, 5500)
			})
		);
		assert.ok(
			scheme(overCapBackPay, 'PCB').employee > scheme(atSameYtdNoTransport, 'PCB').employee,
			'back-pay TRANSPORT_ALLOWANCE excess over RM6,000/yr should attract PCB'
		);
		assert.ok(
			scheme(overCapBackPay, 'PCB').employee < scheme(overCapRecurring, 'PCB').employee,
			'back-pay TRANSPORT_ALLOWANCE excess should be taxed once (additional remuneration), not projected across future months'
		);

		// Form EA: combined TRANSPORT_ALLOWANCE + TRAVEL_OFFICIAL caps Box F at RM6,000 and spills excess to Box B1c
		const combinedSlip = calculatePayroll(
			baseInput({
				salary: 5000,
				allowances: { TRANSPORT_ALLOWANCE: { amount: 4000 } },
				adhoc: [
					{
						id: 'tr-1',
						catalog_code: 'TRAVEL_OFFICIAL',
						incurred_on: '2026-08-15',
						quantity: 2500,
						unit: 'MONEY'
					}
				]
			})
		);
		const ret = yearReturn(
			eaRules(),
			[
				{
					employee_id: 'emp-1',
					period: '2026-08',
					pay_date: LAW_DATE,
					breakdown: breakdownOf(combinedSlip)
				}
			],
			'2026'
		);
		assert.deepEqual(ret.unplaced, []);
		assert.equal(boxTotal(ret.people.get('emp-1') ?? [], 'F'), 6000);
		assert.equal(boxTotal(ret.people.get('emp-1') ?? [], 'B1c'), 500);
	});

	it('Corporate Duty Allowance: liable for EPF, SOCSO, EIS, SKBBK, HRDF, PCB, ORP, and Form EA Box B1c', () => {
		const plain = calculatePayroll(baseInput({ salary: 4500 }));
		const withDuty = calculatePayroll(
			baseInput({
				salary: 4500,
				allowances: { CORPORATE_DUTY_ALLOWANCE: { amount: 700 } }
			})
		);

		assert.ok(scheme(withDuty, 'EPF').employee > scheme(plain, 'EPF').employee);
		assert.ok(scheme(withDuty, 'EPF').employer > scheme(plain, 'EPF').employer);
		assert.ok(scheme(withDuty, 'SOCSO').employee > scheme(plain, 'SOCSO').employee);
		assert.ok(scheme(withDuty, 'EIS').employee > scheme(plain, 'EIS').employee);
		assert.ok(scheme(withDuty, 'SKBBK').employee > scheme(plain, 'SKBBK').employee);
		assert.equal(
			Number((scheme(withDuty, 'HRDF').employer - scheme(plain, 'HRDF').employer).toFixed(2)),
			7
		);
		assert.ok(scheme(withDuty, 'PCB').employee > scheme(plain, 'PCB').employee);

		// Included in ORP (include_in_rate: true): 1 day leave payout = (4500 + 700) / 26 = 200
		const withLeave = calculatePayroll(
			baseInput({
				salary: 4500,
				allowances: { CORPORATE_DUTY_ALLOWANCE: { amount: 700 } },
				leave: [
					{
						id: 'al-duty',
						catalog_code: 'ANNUAL_LEAVE',
						encashment: true,
						incurred_on: '2026-08-31',
						quantity: 1,
						unit: 'DAY'
					}
				]
			})
		);
		assert.equal(withLeave.lines.find((l) => l.code === 'ANNUAL_LEAVE')?.amount, 200);

		const ret = yearReturn(
			eaRules(),
			[
				{
					employee_id: 'emp-1',
					period: '2026-08',
					pay_date: LAW_DATE,
					breakdown: breakdownOf(withDuty)
				}
			],
			'2026'
		);
		assert.deepEqual(ret.unplaced, []);
		assert.equal(boxTotal(ret.people.get('emp-1') ?? [], 'B1c'), 700);
		assert.equal(boxTotal(ret.people.get('emp-1') ?? [], 'F'), 0);
	});

	it('Annual Leave Encashment increases all 6 statutory schemes; Annual Leave Deduction reduces all 6 including PCB', () => {
		const plain = calculatePayroll(baseInput({ salary: 5200 }));
		const encash = calculatePayroll(
			baseInput({
				salary: 5200,
				leave: [
					{
						id: 'al-enc-3',
						catalog_code: 'ANNUAL_LEAVE',
						encashment: true,
						incurred_on: '2026-08-31',
						quantity: 3,
						unit: 'DAY'
					}
				]
			})
		);
		const deduct = calculatePayroll(
			baseInput({
				salary: 5200,
				leave: [
					{
						id: 'al-ded-5',
						catalog_code: 'ANNUAL_LEAVE',
						encashment: true,
						take_back: true,
						incurred_on: '2026-08-31',
						quantity: 5,
						unit: 'DAY'
					}
				]
			})
		);

		// Encashment (+RM600): increases EPF, SOCSO, EIS, SKBBK, HRDF, PCB
		assert.equal(encash.lines.find((l) => l.code === 'ANNUAL_LEAVE')?.amount, 600);
		assert.equal(encash.lines.find((l) => l.code === 'ANNUAL_LEAVE')?.direction, 'ADD');
		assert.ok(scheme(encash, 'EPF').employee > scheme(plain, 'EPF').employee);
		assert.ok(scheme(encash, 'SOCSO').employee > scheme(plain, 'SOCSO').employee);
		assert.ok(scheme(encash, 'EIS').employee > scheme(plain, 'EIS').employee);
		assert.ok(scheme(encash, 'SKBBK').employee > scheme(plain, 'SKBBK').employee);
		assert.equal(
			Number((scheme(encash, 'HRDF').employer - scheme(plain, 'HRDF').employer).toFixed(2)),
			6
		);
		assert.ok(scheme(encash, 'PCB').employee > scheme(plain, 'PCB').employee);

		// Deduction (-RM1,000): reduces EPF, SOCSO, EIS, SKBBK, HRDF, and PCB
		assert.equal(deduct.lines.find((l) => l.code === 'ANNUAL_LEAVE')?.amount, 1000);
		assert.equal(deduct.lines.find((l) => l.code === 'ANNUAL_LEAVE')?.direction, 'DEDUCT');
		assert.ok(scheme(deduct, 'EPF').employee < scheme(plain, 'EPF').employee);
		assert.ok(scheme(deduct, 'SOCSO').employee < scheme(plain, 'SOCSO').employee);
		assert.ok(scheme(deduct, 'EIS').employee < scheme(plain, 'EIS').employee);
		assert.ok(scheme(deduct, 'SKBBK').employee < scheme(plain, 'SKBBK').employee);
		assert.equal(
			Number((scheme(plain, 'HRDF').employer - scheme(deduct, 'HRDF').employer).toFixed(2)),
			10
		);
		assert.ok(
			scheme(deduct, 'PCB').employee < scheme(plain, 'PCB').employee,
			`expected PCB to drop on Annual Leave Deduction: plain=${scheme(plain, 'PCB').employee}, deduct=${scheme(deduct, 'PCB').employee}`
		);

		// Form EA Box B1a reflects both encashment (+600) and deduction (-1,000)
		const retEncash = yearReturn(
			eaRules(),
			[
				{
					employee_id: 'emp-1',
					period: '2026-08',
					pay_date: LAW_DATE,
					breakdown: breakdownOf(encash)
				}
			],
			'2026'
		);
		const retDeduct = yearReturn(
			eaRules(),
			[
				{
					employee_id: 'emp-1',
					period: '2026-08',
					pay_date: LAW_DATE,
					breakdown: breakdownOf(deduct)
				}
			],
			'2026'
		);
		assert.equal(boxTotal(retEncash.people.get('emp-1') ?? [], 'B1a'), 5800);
		assert.equal(boxTotal(retDeduct.people.get('emp-1') ?? [], 'B1a'), 4200);
	});
});
