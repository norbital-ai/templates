// One period priced by the engine, for any salary, allowance, bonus and pattern of unpaid days under the synthetic law:
// no line is negative and unpaid days take no more than the basic; one more unpaid day never raises the pay; an absent
// day and a day of no-pay leave cost the same, so turning one into the other moves no pay; no-pay leave is priced the
// same however its days are split into entries; and a day of paid leave pays a normal day. The fast face of the
// ABS <-> MC <-> NPL conversion chaos `abs_leave_cutoff_fuzz.test.ts` runs through a whole workspace on one seed.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { Arbitrary, Schema } from 'effect';
import {
	calculatePayroll,
	type PayrollInput
} from '../../src/data/model/payroll_run/service/engine.ts';
import { monthEndOf, type JsonObject } from '../../src/lib/foundation.ts';
import { agreedTerms, lawAt, wholeDays } from '../kit.ts';

const RUNS = { arbitrary: { runs: 500 } };
const LAW = lawAt('ZZ', '2026-06-01');
const between = (minimum: number, maximum: number) =>
	Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));
/** Days of the month by number, each once. */
const days = Arbitrary.map(Arbitrary.array(between(1, 28), { maxLength: 12 }), (picked) => [
	...new Set(picked)
]);
const period = Arbitrary.all({
	month: Arbitrary.map(between(1, 12), (n) => `2026-${String(n).padStart(2, '0')}`),
	salary: Arbitrary.map(between(100_000, 2_000_000), (cents) => cents / 100),
	allowance: Arbitrary.map(between(0, 50_000), (cents) => cents / 100),
	bonus: Arbitrary.map(between(0, 300_000), (cents) => cents / 100),
	unpaid: days
});
type Period = {
	readonly month: string;
	readonly salary: number;
	readonly allowance: number;
	readonly bonus: number;
};
/** What one month's records hold: no-pay leave entries, absent roster days, days of paid medical leave. */
type Records = {
	readonly npl?: readonly (readonly number[])[];
	readonly absent?: readonly number[];
	readonly medical?: readonly number[];
};
const on = (month: string, day: number) => `${month}-${String(day).padStart(2, '0')}`;
const priced = ({ month, salary, allowance, bonus }: Period, records: Records) => {
	const leave = (code: string, dates: readonly string[], index: number): JsonObject => ({
		id: `${code}-${index}`,
		catalog_code: code,
		days: wholeDays(...dates),
		payroll_run_id: null
	});
	const input: PayrollInput = {
		run: {
			id: 'run',
			entity_id: 'company',
			kind: 'ON_CYCLE',
			pay_date: `${month}-25`,
			salary_coverage: { from: `${month}-01`, to: monthEndOf(month) }
		},
		settings: LAW.settings,
		subtotals: LAW.rows.subtotal,
		allowance: LAW.rows.allowance_catalog,
		overtime: LAW.rows.overtime_catalog,
		statutory: LAW.rows.statutory_contribution_catalog,
		leave_catalog: LAW.rows.leave_catalog,
		claim_catalog: LAW.rows.claim_catalog,
		adhoc_catalog: LAW.rows.adhoc_catalog,
		loan_catalog: LAW.rows.loan_catalog,
		employee: { id: 'person', gender: 'MALE', date_of_birth: '1990-01-01' },
		employment: {
			id: 'stint',
			employee_id: 'person',
			entity_id: 'company',
			engagement: 'EMPLOYEE',
			effective_range: { from: '2025-01-01', to: null },
			service_started_on: '2025-01-01',
			terms: { ...agreedTerms(salary), allowances: { SUA: { amount: allowance } } },
			statutory_parameters: {}
		},
		employer: { id: 'company', payment_schedule: { frequency: 'MONTHLY' } },
		balance: { account: {}, leave: {} },
		entries: {
			leave_catalog_entry: [
				...(records.npl ?? []).map((group, index) =>
					leave(
						'NPL',
						group.map((day) => on(month, day)),
						index
					)
				),
				...(records.medical === undefined || records.medical.length === 0
					? []
					: [
							leave(
								'MEDICAL_LEAVE',
								records.medical.map((day) => on(month, day)),
								0
							)
						])
			],
			adhoc_catalog_entry:
				bonus === 0
					? []
					: [{ id: 'bonus', catalog_code: 'BONUS', incurred_on: `${month}-10`, quantity: bonus }]
		},
		work: {
			days: (records.absent ?? []).map((day) => ({
				date: on(month, day),
				day_type: 'ABS',
				worked_hours: 0,
				overtime_hours: 0,
				intervals: []
			}))
		}
	};
	const result = calculatePayroll(input);
	const checkpoint = (code: string) =>
		result.subtotals.find((row) => row.code === code)?.value ?? Number.NaN;
	return { ...result, paidBasic: checkpoint('PAID_BASIC'), wages: checkpoint('ORDINARY_WAGES') };
};

describe('one period priced, for any salary and pattern of unpaid days', () => {
	it.prop(
		'shows no negative line, and its unpaid days take no more than the basic',
		{ period, absent: days },
		({ period, absent }) => {
			const slip = priced(period, { npl: [period.unpaid], absent });
			for (const line of slip.lines)
				assert.ok(Number.isFinite(line.amount) && line.amount >= 0, `${line.code} ${line.amount}`);
			const unpaid = slip.lines
				.filter((line) => line.code === 'NPL')
				.reduce((total, line) => total + line.amount, 0);
			assert.ok(unpaid <= period.salary + 0.005, `${unpaid} taken of ${period.salary}`);
			assert.ok(slip.paidBasic >= 0 && slip.net_pay >= 0, `${slip.paidBasic} ${slip.net_pay}`);
		},
		RUNS
	);
	it.prop(
		'never pays more for one more day of no-pay leave',
		{ period, extra: between(1, 28) },
		({ period, extra }) => {
			const before = priced(period, { npl: [period.unpaid] });
			const after = priced(period, { npl: [[...new Set([...period.unpaid, extra])]] });
			assert.ok(after.net_pay <= before.net_pay, `${after.net_pay} > ${before.net_pay}`);
			assert.ok(after.paidBasic <= before.paidBasic);
		},
		RUNS
	);
	it.prop(
		'pays the same whichever of its unpaid days are absences and which no-pay leave',
		{
			period,
			mask: Arbitrary.array(Arbitrary.schema(Schema.Boolean), { minLength: 12, maxLength: 12 })
		},
		({ period, mask }) => {
			const absent = period.unpaid.filter((_, index) => mask[index] === true);
			const leave = period.unpaid.filter((_, index) => mask[index] !== true);
			const all = priced(period, { npl: [period.unpaid] });
			const mixed = priced(period, { npl: [leave], absent });
			assert.equal(mixed.net_pay, all.net_pay);
			assert.equal(mixed.paidBasic, all.paidBasic);
			assert.equal(mixed.wages, all.wages);
		},
		RUNS
	);
	it.prop(
		'prices no-pay leave the same as one entry or an entry a day, in any order',
		{ period },
		({ period }) => {
			const one = priced(period, { npl: [period.unpaid] });
			const each = priced(period, { npl: period.unpaid.map((day) => [day]).toReversed() });
			assert.equal(each.net_pay, one.net_pay);
			assert.equal(each.paidBasic, one.paidBasic);
		},
		RUNS
	);
	it.prop(
		'pays a day of paid leave as a normal day',
		{ period, medical: days },
		({ period, medical }) => {
			const sick = medical.filter((day) => !period.unpaid.includes(day));
			const without = priced(period, { npl: [period.unpaid] });
			const with_ = priced(period, { npl: [period.unpaid], medical: sick });
			assert.equal(with_.net_pay, without.net_pay);
		},
		RUNS
	);
});
