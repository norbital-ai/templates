// What the tests that work one payslip out by hand share: a law read as a run reads it, and a payslip's input written
// out with its law in pieces.
import assert from 'node:assert/strict';
import { Result } from 'effect';
import type { Law } from '../../src/data/model/jurisdiction/service/law.ts';
import type { PayrollInput } from '../../src/data/model/payroll_run/service/engine.ts';
import { companiesOf, type PayLaw } from '../../src/data/model/payroll_run/service/run_loader.ts';
import type { JsonObject } from '../../src/lib/foundation.ts';

/** A law as stored (`lawsOf`), read as a run reads it. */
export const payLaw = (law: Law): PayLaw => {
	const read = Result.getOrThrow(companiesOf({}, () => law)).law(law.on);
	assert.ok(read !== undefined);
	return Result.getOrThrow(read);
};

/** A payslip's input as a test writes it: the law's settings and the rows of the families it has, and what is keyed. */
export interface Written extends Omit<
	PayrollInput,
	'law' | 'entries' | 'work' | 'work_events' | 'back_pay'
> {
	readonly settings: JsonObject;
	readonly subtotals: readonly JsonObject[];
	readonly allowance?: readonly JsonObject[];
	readonly overtime?: readonly JsonObject[];
	readonly statutory?: readonly JsonObject[];
	readonly leave_catalog?: readonly JsonObject[];
	readonly claim_catalog?: readonly JsonObject[];
	readonly adhoc_catalog?: readonly JsonObject[];
	readonly loan_catalog?: readonly JsonObject[];
	readonly entries?: Partial<PayrollInput['entries']>;
	readonly work?: PayrollInput['work'];
	readonly back_pay?: PayrollInput['back_pay'];
}
/** The input a payslip is worked out on: the law read as a run reads it, and nothing keyed where the test keys none. */
export const payslipInput = ({
	settings,
	subtotals,
	allowance = [],
	overtime = [],
	statutory = [],
	leave_catalog = [],
	claim_catalog = [],
	adhoc_catalog = [],
	loan_catalog = [],
	entries = {},
	work = { days: [] },
	back_pay = [],
	...keyed
}: Written): PayrollInput => ({
	...keyed,
	law: payLaw({
		code: String(settings.code),
		on: keyed.run.pay_date,
		// a payslip reads neither the law's first day nor the tax year's start: a month does
		settings: { true_as_of: '2000-01-01', tax_year_start_month: 1, ...settings },
		rows: {
			subtotal: subtotals,
			allowance_catalog: allowance,
			overtime_catalog: overtime,
			statutory_contribution_catalog: statutory,
			leave_catalog,
			claim_catalog,
			adhoc_catalog,
			loan_catalog,
			work_event_catalog: [],
			workplace_case_catalog: [],
			registered_rule: [],
			registered_effect: []
		},
		set_by: {},
		strays: []
	}),
	entries: {
		leave_catalog_entry: [],
		claim_catalog_entry: [],
		adhoc_catalog_entry: [],
		loan_catalog_entry: [],
		loan_catalog_entry_repayment: [],
		...entries
	},
	work,
	work_events: [],
	back_pay
});
