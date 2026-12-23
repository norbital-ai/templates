import { PlainDate } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import type { JsonObject } from '../../../../lib/contracts.js';
import { idsOf, queryRows, restOf, type Reader } from '../../../../lib/reads.js';
import { isJsonObject } from '../../../../lib/foundation.js';
import type { PayslipBreakdown } from './payslip_breakdown.js';
import { lawsWith, type Law } from '../../jurisdiction/service/law.js';
import {
	FAMILY,
	PROFILE_FIELDS,
	chainOf,
	employmentOn,
	isExit,
	partsIn,
	segmentsOf,
	startsOf
} from '../../employee_profile/service/person.js';

/** One person's payslip as a run works it out. */
export interface CalculatedPayslip {
	readonly employee_id: string;
	readonly employment_id: string;
	readonly entity_id: string;
	readonly basic_earnings: number;
	readonly gross_earnings: number;
	readonly net_pay: number;
	readonly total_deductions: number;
	readonly employer_cost: number;
	readonly period: string;
	readonly ordinary_wages: number;
	readonly employee_statutory: number;
	readonly tax_withheld: number;
	readonly breakdown: PayslipBreakdown;
}

/**
 * A run pays what is approved: a row waiting for approval is read as it stood before its request, and one its request
 * created is not read.
 */
const APPROVED = { as_of: 'approved' } as const;

export type RunData = Readonly<Record<string, readonly JsonObject[]>>;

/**
 * The companies under one law, with everything of theirs a run reads: their dated facts, shifts, holidays and pay groups,
 * every run they made, and the law itself. A person may have worked for more than one of them, and their year-to-date
 * figures run on.
 */
export const loadCompanies = Effect.fn('payroll.loadCompanies')(function* (
	read: Reader,
	code: string
) {
	const theirs = { entity_id: { is: { settings_code: { eq: code } } } };
	const { got, laws } = yield* lawsWith(read, [code], (law) =>
		queryRows(read, {
			...law,
			entity: { where: { settings_code: { eq: code } }, limit: 10000 },
			entity_change: { where: theirs, limit: 10000 },
			pay_group: { where: theirs, limit: 10000 },
			// a run whose closing waits for approval is still a draft
			payroll_run: { ...APPROVED, where: theirs, limit: 10000 },
			work_event: { where: theirs, limit: 10000 },
			shift_definition: { where: theirs, limit: 10000 },
			shift_pattern: { where: theirs, limit: 10000 },
			holiday: { where: theirs, limit: 10000 }
		})
	);
	return { data: got, law: (day: string) => laws(code, day) };
});
export interface Companies {
	readonly data: RunData;
	readonly law: (day: string) => Law | undefined;
}

/**
 * Everything on record about these people, and every payslip closed for them, in one request. A formula reads a stint,
 * its terms and parameters, and a leave, claim or ad hoc entry, as whole rows: those are read whole. Every other read
 * names what a run reads of it.
 */
export const loadPeople = Effect.fn('payroll.loadPeople')(function* (
	read: Reader,
	people: readonly string[],
	/** The roster days read: from the first month worked out to the last. */
	days: { readonly from: string; readonly to: string }
) {
	const who = idsOf('employee_profile', people);
	const stint = { employee_id: { in: who } };
	const theirs = { employment_id: { is: stint } };
	const roster = {
		...APPROVED,
		where: {
			...theirs,
			work_date: { gte: PlainDate.unsafe(days.from), lte: PlainDate.unsafe(days.to) }
		},
		fields: [
			'id',
			'employment_id',
			'work_date',
			'shift_definition_id',
			'actual_worked_intervals',
			'planned_overtime_intervals',
			'overtime_as_time_off'
		],
		limit: 10000
	} as const;
	const ledger = {
		where: { balance_id: { is: stint } },
		fields: [
			'source',
			'operation',
			'account',
			'code',
			'period',
			'measure',
			'amount',
			'effective_on'
		],
		limit: 10000,
		balance_id: { fields: ['employee_id'] }
	} as const;
	const data = yield* queryRows(
		read,
		{
			employment: { where: stint, limit: 10000 },
			contract_terms: { where: theirs, limit: 10000 },
			statutory_parameters: { where: theirs, limit: 10000 },
			dependant: { where: stint, fields: ['employee_id', ...FAMILY], limit: 10000 },
			employee_profile: {
				where: { id: { in: who } },
				fields: [...PROFILE_FIELDS],
				limit: 10000,
				employment: {
					fields: ['id', 'employee_id', 'effective_range', 'entity_id', 'service_started_on'],
					limit: 10000,
					entity_id: { fields: ['settings_code'] }
				}
			},
			roster_entry: roster,
			leave_catalog_entry: {
				...APPROVED,
				where: theirs,
				limit: 10000,
				leave_catalog_entry_day: { fields: ['id', 'incurred_on', 'part'], limit: 10000 }
			},
			claim_catalog_entry: { ...APPROVED, where: theirs, limit: 10000 },
			adhoc_catalog_entry: { ...APPROVED, where: theirs, limit: 10000 },
			loan_catalog_entry: {
				where: theirs,
				fields: ['id', 'employment_id', 'catalog_code'],
				limit: 10000
			},
			loan_catalog_entry_repayment: {
				where: theirs,
				fields: ['id', 'employment_id', 'loan_id', 'paid_on', 'amount'],
				limit: 10000
			},
			ledger_entry: ledger,
			payslip: {
				where: { employee_id: { in: who }, payroll_run_id: { is: { state: { eq: 'CLOSED' } } } },
				fields: ['employee_id', 'employment_id', 'payroll_run_id', 'breakdown'],
				limit: 10000
			},
			// what someone who has left owed a run, as HR's task for it stands
			obligation: {
				where: {
					occurrence_key: { like: 'recovery:%' },
					or: [{ employee_id: { in: who } }, { occurrence_key: { like: 'recovery:RUN:%' } }]
				},
				fields: ['occurrence_key', 'state', 'cases'],
				limit: 10000
			}
		},
		{
			roster_entry: (answer) =>
				restOf(answer.roster_entry, (after) =>
					read({ roster_entry: { ...roster, after } }).pipe(Effect.map((got) => got.roster_entry))
				),
			ledger_entry: (answer) =>
				restOf(answer.ledger_entry, (after) =>
					read({ ledger_entry: { ...ledger, after } }).pipe(Effect.map((got) => got.ledger_entry))
				)
		}
	);
	return withStints(data);
});

/** A law where a run reads it: each family under its own name, the settings as the one `law_settings` row. */
export const lawData = (law: Law): RunData => ({ ...law.rows, law_settings: [law.settings] });

/**
 * The stints a run read, as it prices them: one row for each stretch of a stint between its changes, the stint as it
 * stands in that stretch, `effective_range` the stretch. Each carries the service start worked out from the person's
 * stints, as windows and expressions read it.
 */
export const withStints = (data: RunData): RunData => {
	const { chain, lineage } = chainOf(
		(data.employee_profile ?? []).flatMap((row) =>
			Array.isArray(row.employment) ? row.employment.filter(isJsonObject) : []
		)
	);
	const cumulative = new Set(
		(data.employee_profile ?? []).flatMap((row) =>
			row.cumulative_service === true ? [String(row.id)] : []
		)
	);
	const profiles = (data.employee_profile ?? []).map((row) =>
		Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'employment'))
	);
	return {
		...data,
		employee_profile: profiles,
		employment: partsIn({ ...data, employee_profile: profiles }).flatMap((parts) => {
			const { stint } = parts;
			const starts = startsOf(stint, chain, lineage, cumulative.has(String(stint.employee_id)));
			const exit = isExit(stint, chain, lineage);
			return segmentsOf(parts).map((segment, index, segments) => ({
				...employmentOn(parts, segment.from),
				...starts,
				effective_range: segment,
				// the employment ends only at an exit, with the stint's last stretch
				exit: exit && index === segments.length - 1
			}));
		})
	};
};
