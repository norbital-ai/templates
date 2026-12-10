import { Effect, Schema } from 'effect';
import type { Id } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { JsonObject } from '../../../../lib/contracts.js';
import { isJsonObject, jsonValues, type Json } from '../../../../lib/foundation.js';
import { idsOf } from '../../../../lib/reads.js';
import { employmentOn, partsIn, type Parts } from '../../employee_profile/service/person.js';
import { companyOn } from '../../entity/service/company.js';
import { collectPages } from '../../payroll_run/service/exports/xlsx_sheet.js';
import {
	yearReturn,
	countedOn,
	type BoxItem,
	type FormRules,
	type PaidSlip
} from './tax_return.js';

/** A person on a company's tax form, as they stood on the last day of the year they worked. */
export type TaxPerson = {
	readonly id: string;
	readonly number: string;
	readonly name: string;
	/** The first and last day of service, where the year holds it. */
	readonly joined: string | null;
	readonly left: string | null;
	/** The stint on that day, as every formula reads one (`employmentOn`). */
	readonly employment: JsonObject;
	readonly profile: JsonObject;
	readonly dependants: readonly JsonObject[];
	readonly items: readonly BoxItem[];
};

export type TaxCompany = {
	readonly name: string;
	readonly address: string;
	/** What the law asks of the company itself, as at the end of the year. */
	readonly parameters: JsonObject;
};

export type TaxYear = {
	readonly year: string;
	readonly company: TaxCompany;
	readonly people: readonly TaxPerson[];
	readonly unplaced: readonly string[];
};

export const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
/** The value at a path of a fact, or nothing. */
export const at = (fact: Json | undefined, ...path: readonly string[]): Json | undefined =>
	path.reduce<Json | undefined>(
		(value, key) => (isJsonObject(value) ? value[key] : undefined),
		fact
	);

const toRows = (rows: readonly unknown[]): readonly JsonObject[] =>
	Schema.decodeUnknownSync(Schema.Array(JsonObject))(jsonValues(rows));

const daysOf = (stint: JsonObject) => ({
	from: text(at(stint, 'service_started_on')) || text(at(stint, 'effective_range', 'from')),
	starts: text(at(stint, 'effective_range', 'from')),
	to: text(at(stint, 'effective_range', 'to')) || null
});

/** One person from their stints with the company: their dates in the year, and the stint they ended it on. */
export const personIn = (
	stints: readonly Parts[],
	year: string,
	items: readonly BoxItem[]
): TaxPerson | undefined => {
	const ordered = stints
		.filter(({ stint }) => daysOf(stint).starts <= `${year}-12-31`)
		.toSorted((a, b) => daysOf(a.stint).starts.localeCompare(daysOf(b.stint).starts));
	const last = ordered.at(-1);
	if (last === undefined) return undefined;
	const working = ordered.filter(({ stint }) => {
		const { to } = daysOf(stint);
		return to === null || to >= `${year}-01-01`;
	});
	const first = (working[0] ?? last).stint;
	const joined = daysOf(first).from;
	const left = daysOf(last.stint).to;
	const ends = left !== null && left < `${year}-12-31` ? left : `${year}-12-31`;
	return {
		id: text(last.stint.employee_id),
		number: text(last.stint.employee_number),
		name: text(last.profile.name),
		joined: joined.startsWith(year) ? joined : null,
		left: left?.startsWith(year) ? left : null,
		employment: employmentOn(last, ends),
		profile: last.profile,
		dependants: last.dependants,
		items
	};
};

/** The stints of these people with a company, each with its terms, parameters, person and family. */
const stintsOf = Effect.fn('tax.stints')(function* (
	read: PageContext['query'],
	entity: Id<'entity'>,
	people: readonly Id<'employee_profile'>[]
) {
	const theirs = { entity_id: { eq: entity }, employee_id: { in: [...people] } };
	const ofStints = { where: { employment_id: { is: theirs } }, limit: 10000 } as const;
	const stintQuery = { where: theirs, limit: 10000 } as const;
	const profileQuery = { where: { id: { in: [...people] } }, limit: 10000 } as const;
	const familyQuery = { where: { employee_id: { in: [...people] } }, limit: 10000 } as const;
	const page = yield* read({
		employment: stintQuery,
		contract_terms: ofStints,
		statutory_parameters: ofStints,
		employee_profile: profileQuery,
		dependant: familyQuery
	});
	const [employment, terms, parameters, profiles, family] = yield* Effect.all(
		[
			collectPages(page.employment, (after) =>
				read({ employment: { ...stintQuery, after } }).pipe(Effect.map((p) => p.employment))
			),
			collectPages(page.contract_terms, (after) =>
				read({ contract_terms: { ...ofStints, after } }).pipe(Effect.map((p) => p.contract_terms))
			),
			collectPages(page.statutory_parameters, (after) =>
				read({ statutory_parameters: { ...ofStints, after } }).pipe(
					Effect.map((p) => p.statutory_parameters)
				)
			),
			collectPages(page.employee_profile, (after) =>
				read({ employee_profile: { ...profileQuery, after } }).pipe(
					Effect.map((p) => p.employee_profile)
				)
			),
			collectPages(page.dependant, (after) =>
				read({ dependant: { ...familyQuery, after } }).pipe(Effect.map((p) => p.dependant))
			)
		],
		{ concurrency: 'unbounded' }
	);
	return partsIn({
		employment: toRows(employment),
		contract_terms: toRows(terms),
		statutory_parameters: toRows(parameters),
		employee_profile: toRows(profiles),
		dependant: toRows(family)
	});
});

/** A company's year for its tax forms: what each person was paid, box by box, and how they stood at the end of it. */
export const taxYear = Effect.fn('tax.year')(function* (
	read: PageContext['query'],
	{
		entity,
		rules,
		year,
		employee
	}: {
		readonly entity: Id<'entity'>;
		readonly rules: FormRules;
		readonly year: string;
		/** The one person the form is for, paid that year or not; a company's form is for everyone it paid. */
		readonly employee?: Id<'employee_profile'>;
	}
) {
	const runQuery = {
		where: { entity_id: { eq: entity }, state: { eq: 'PAID' } },
		fields: ['period', 'pay_date'],
		limit: 1000
	} as const;
	const first = yield* read({
		entity: { where: { id: { eq: entity } }, limit: 1 },
		entity_change: { where: { entity_id: { eq: entity } }, limit: 10000 },
		payroll_run: runQuery
	});
	const runs = (yield* collectPages(first.payroll_run, (after) =>
		read({ payroll_run: { ...runQuery, after } }).pipe(Effect.map((p) => p.payroll_run))
	)).filter((run) => countedOn(rules, run).startsWith(year) && run.$approval == null);
	const slipQuery = {
		where: {
			payroll_run_id: { in: runs.map((run) => run.id) },
			...(employee === undefined ? {} : { employee_id: { eq: employee } })
		},
		fields: ['payroll_run_id', 'employee_id', 'breakdown'],
		limit: 100
	} as const;
	const slips =
		runs.length === 0
			? []
			: yield* collectPages((yield* read({ payslip: slipQuery })).payslip, (after) =>
					read({ payslip: { ...slipQuery, after } }).pipe(Effect.map((p) => p.payslip))
				);
	const runOf = new Map(runs.map((run) => [run.id, run]));
	const paid = yield* Effect.try({
		try: () =>
			yearReturn(
				rules,
				slips.flatMap((slip): readonly PaidSlip[] => {
					const run = runOf.get(slip.payroll_run_id);
					return run === undefined
						? []
						: [
								{
									employee_id: slip.employee_id,
									period: run.period,
									pay_date: run.pay_date,
									breakdown: slip.breakdown
								}
							];
				}),
				year
			),
		catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause)))
	});
	const people =
		employee === undefined ? idsOf('employee_profile', paid.people.keys()) : [employee];
	const stints = Map.groupBy(
		people.length === 0 ? [] : yield* stintsOf(read, entity, people),
		({ stint }) => text(stint.employee_id)
	);
	const company = first.entity.rows[0];
	return {
		year,
		company: {
			name: text(company?.name),
			address: text(company?.registered_address),
			parameters: Schema.decodeUnknownSync(JsonObject)(
				companyOn(toRows(first.entity_change.rows), `${year}-12-31`).statutory_parameters
			)
		},
		people: people
			.flatMap((id) => personIn(stints.get(id) ?? [], year, paid.people.get(id) ?? []) ?? [])
			.toSorted((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true })),
		unplaced: paid.unplaced
	} satisfies TaxYear;
});
