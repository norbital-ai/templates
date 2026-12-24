import type { ModelName, PlainDate, Row } from '@norbital-ai/fuselage';
import { Record } from 'effect';
import { COMPANY_FIELDS } from '../../entity/service/company.js';
import {
	FAMILY,
	PARAMETER_FIELDS,
	PROFILE_FIELDS,
	STINT_FIELDS,
	TERM_FIELDS
} from '../../employee_profile/service/person.js';

/**
 * Everything a month is worked out from, said once. Each input names what is read of it, the day that places it in a
 * month, and whom a write to it reaches. A run's reads (`run_loader.ts`), what wakes a draft (`payroll_calculation`) and
 * the test that changes every input after its month is closed are all made from this list, so a record that is not on it
 * cannot reach a payslip, and one with no day cannot be put on it. An input may change at any time: the next run pays
 * what each month should be on the records as they stand, less what was paid for it.
 */

/** The days a model's own rows hold: a date, or the first day of a period. */
type DayOf<M> = {
	[F in keyof Row<M> & string]-?: NonNullable<Row<M>[F]> extends PlainDate
		? F
		: NonNullable<Row<M>[F]> extends { readonly from: PlainDate }
			? `${F}.from`
			: never;
}[keyof Row<M> & string];
/** The day that places a row: its own, or that of the rows it is read with, as `<model>.<field>`. */
type Dated<M> = DayOf<M> | { [C in ModelName]: `${C}.${DayOf<C>}` }[ModelName];
/** A write that reaches a payslip, as an automation listens for it: any write, unless the input says which. */
type Written = {
	readonly verbs?: readonly ['create', 'delete'] | readonly ['update'];
	readonly changed?: readonly [string];
	readonly where?: { readonly [field: string]: { readonly [op: string]: string } };
	/** Only a write that brings the row into `where`. */
	readonly enters?: true;
};
interface Input<M> {
	readonly reads: readonly (keyof Row<M> & string)[];
	readonly dated: Dated<M>;
	/**
	 * Whom a write reaches, as the references that lead from the row to them: one person, or everyone under a law. A
	 * company's own records reach its law: someone who worked for two companies under one carries their year with them.
	 */
	readonly reaches: { readonly person: readonly string[] } | { readonly law: readonly string[] };
	/** It can be moved to another company: an update does not say which one it left, so it reaches everyone. */
	readonly moves?: true;
	readonly on?: readonly Written[];
}

/** The model a reference of `reaches` leads to: a deleted row still holds its references, and is followed by them. */
export const REFERS: Readonly<Record<string, ModelName>> = {
	employment_id: 'employment',
	leave_entry_id: 'leave_catalog_entry',
	balance_id: 'employee_balance',
	entity_id: 'entity'
};
/** What is read of a claim or an ad hoc entry. */
const ENTRY = [
	'id',
	'entity_id',
	'employment_id',
	'catalog_code',
	'incurred_on',
	'quantity',
	'unit',
	'payroll_run_id'
] as const;
const STINT = { person: ['employment_id', 'employee_id'] } as const;
const COMPANY = { law: ['entity_id', 'settings_code'] } as const;

export const INPUTS = {
	// the person, and what was agreed with them and the law told of them by date
	employee_profile: { reads: PROFILE_FIELDS, dated: 'true_as_of', reaches: { person: ['id'] } },
	dependant: {
		reads: ['employee_id', 'effective_range', ...FAMILY],
		dated: 'effective_range.from',
		reaches: { person: ['employee_id'] }
	},
	employment: {
		reads: STINT_FIELDS,
		dated: 'effective_range.from',
		reaches: { person: ['employee_id'] }
	},
	contract_terms: {
		reads: ['id', 'employment_id', 'effective_from', 'clears', 'signed_on', ...TERM_FIELDS],
		dated: 'effective_from',
		reaches: STINT
	},
	statutory_parameters: {
		reads: ['id', 'employment_id', 'effective_from', 'clears', ...PARAMETER_FIELDS],
		dated: 'effective_from',
		reaches: STINT
	},
	// what happened to them
	roster_entry: {
		reads: [
			'id',
			'employment_id',
			'work_date',
			'shift_definition_id',
			'actual_worked_intervals',
			'planned_overtime_intervals',
			'overtime_as_time_off'
		],
		dated: 'work_date',
		reaches: STINT
	},
	leave_catalog_entry: {
		reads: ['id', 'entity_id', 'employment_id', 'catalog_code', 'encashment', 'payroll_run_id'],
		dated: 'leave_catalog_entry_day.incurred_on',
		reaches: STINT
	},
	leave_catalog_entry_day: {
		reads: ['id', 'incurred_on', 'part'],
		dated: 'incurred_on',
		reaches: { person: ['leave_entry_id', 'employment_id', 'employee_id'] }
	},
	claim_catalog_entry: { reads: ENTRY, dated: 'incurred_on', reaches: STINT },
	adhoc_catalog_entry: { reads: [...ENTRY, 'description'], dated: 'incurred_on', reaches: STINT },
	loan_catalog_entry: {
		reads: ['id', 'employment_id', 'catalog_code'],
		dated: 'repayment_period.from',
		reaches: STINT
	},
	loan_catalog_entry_repayment: {
		reads: ['id', 'employment_id', 'loan_id', 'paid_on', 'amount', 'payroll_run_id'],
		dated: 'paid_on',
		reaches: STINT
	},
	// their leave: the day it is counted from here, and what HR moved by hand. Everything else of it is worked out from
	// the law and the leave they took
	employee_balance: {
		reads: ['employee_id', 'kept_from'],
		dated: 'kept_from',
		reaches: { person: ['employee_id'] },
		on: [{ verbs: ['update'], changed: ['kept_from'] }]
	},
	ledger_entry: {
		reads: ['operation', 'account', 'code', 'period', 'measure', 'amount', 'effective_on'],
		dated: 'effective_on',
		reaches: { person: ['balance_id', 'employee_id'] },
		on: [{ where: { source: { like: 'manual:%' } } }]
	},
	// the company, its calendar and how its days are worked
	entity: {
		reads: ['id', 'true_as_of', 'settings_code', 'time_zone', 'source_reference'],
		dated: 'true_as_of',
		reaches: { law: ['settings_code'] }
	},
	entity_change: {
		reads: ['id', 'entity_id', 'effective_from', 'clears', ...COMPANY_FIELDS],
		dated: 'effective_from',
		reaches: COMPANY
	},
	pay_group: {
		reads: ['id', 'entity_id', 'true_as_of', 'payment_schedule'],
		dated: 'true_as_of',
		reaches: COMPANY
	},
	shift_definition: {
		reads: ['id', 'entity_id', 'code', 'effective_range', 'variant'],
		dated: 'effective_range.from',
		reaches: COMPANY,
		moves: true
	},
	shift_pattern: {
		reads: ['id', 'entity_id', 'code', 'effective_range', 'pattern'],
		dated: 'effective_range.from',
		reaches: COMPANY,
		moves: true
	},
	holiday: {
		reads: [
			'entity_id',
			'employee_id',
			'date',
			'name',
			'kind',
			'published_at',
			'replaces',
			'given_to'
		],
		dated: 'date',
		reaches: COMPANY,
		moves: true
	},
	work_event: {
		reads: ['entity_id', 'employment_id', 'catalog_code', 'from', 'to', 'location'],
		dated: 'from',
		reaches: COMPANY
	},
	// the law, put in and out of force by its finding
	jurisdiction: {
		reads: ['code', 'true_as_of', 'tax_year_start_month'],
		dated: 'true_as_of',
		reaches: { law: ['code'] }
	},
	jurisdiction_change: {
		reads: ['id', 'jurisdiction_code', 'effective_from', 'finding_id', 'law'],
		dated: 'effective_from',
		reaches: { law: ['jurisdiction_code'] }
	},
	statutory_finding: {
		reads: ['status'],
		dated: 'jurisdiction_change.effective_from',
		reaches: { law: ['jurisdiction_code'] },
		on: [{ verbs: ['update'], changed: ['status'] }]
	},
	// what was paid: every closed run, and what HR recovered of a leaver. A run made or deleted moves the months every
	// draft counts, one closed is paid from then on, and one reopened no longer is
	payroll_run: {
		reads: [
			'id',
			'entity_id',
			'pay_group_id',
			'period',
			'kind',
			'salary_coverage',
			'pay_date',
			'state',
			'run_number',
			'updated_at'
		],
		dated: 'pay_date',
		reaches: COMPANY,
		on: [
			{ verbs: ['create', 'delete'] },
			{ verbs: ['update'], changed: ['state'], where: { state: { eq: 'CLOSED' } } },
			{ verbs: ['update'], where: { state: { ne: 'CLOSED' } }, enters: true }
		]
	},
	obligation: {
		reads: ['occurrence_key', 'state', 'cases'],
		dated: 'fulfilled_on',
		reaches: COMPANY,
		on: [
			{ verbs: ['update'], changed: ['state'], where: { occurrence_key: { like: 'recovery:%' } } }
		]
	}
} as const satisfies { readonly [M in ModelName]?: Input<M> };

export type InputModel = keyof typeof INPUTS;
export const INPUT_MODELS: readonly InputModel[] = Record.keys(INPUTS);
/** Every write that reaches a payslip: what wakes a draft. */
export const PAY_WRITES: readonly { readonly model: InputModel }[] = Record.toEntries(
	INPUTS
).flatMap(([model, input]) =>
	('on' in input ? input.on : [{}]).map((written) => ({ model, ...written }))
);
