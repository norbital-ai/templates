import { Effect, Schema } from 'effect';
import { id_of, type Id, type Row } from '@norbital-ai/fuselage';
import { JsonObject } from '../../../../lib/contracts.js';
import { covers } from '../../../../lib/dated.js';
import { getErrorMessage, isJsonObject, Refusal, type Json } from '../../../../lib/foundation.js';
import { byStint, idOf, idsOf, queryRows, type Reader } from '../../../../lib/reads.js';
import { employmentOn, partsIn, type Parts } from '../../employee_profile/service/person.js';
import { companyOn } from '../../entity/service/company.js';
import { yearReturn, countedOn, BoxItem, type FormRules, type PaidSlip } from './tax_return.js';

/**
 * A person on a company's tax form, as they stood on the last day of the year they worked: what the forms print of
 * them and nothing else of the person (`personIn`). A filing task stores them so.
 */
export const TaxPerson = Schema.Struct({
	id: Schema.String,
	origin: id_of('entity'),
	number: Schema.String,
	name: Schema.String,
	/** The first and last day of service, where the year holds it. */
	joined: Schema.NullOr(Schema.String),
	left: Schema.NullOr(Schema.String),
	/** The stint on that day, as every formula reads one (`employmentOn`). */
	employment: JsonObject,
	profile: JsonObject,
	dependants: Schema.Array(JsonObject),
	items: Schema.Array(BoxItem)
});
export type TaxPerson = typeof TaxPerson.Type;

/** A company's year for its tax forms: what each person was paid, box by box, and how they and the company stood at its end. */
export const TaxYear = Schema.Struct({
	year: Schema.String,
	company: Schema.Struct({
		name: Schema.String,
		address: Schema.String,
		/** What the law asks of the company itself, as at the end of the year. */
		parameters: JsonObject
	}),
	people: Schema.Array(TaxPerson),
	/** Whether the year's last regular run is closed, and how many payslips count in the year. */
	closing: Schema.Boolean,
	slips: Schema.Number
});
export type TaxYear = typeof TaxYear.Type;
export type TaxCompany = TaxYear['company'];

export const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
/** The value at a path of a fact, or nothing. */
export const at = (fact: Json | undefined, ...path: readonly string[]): Json | undefined =>
	path.reduce<Json | undefined>(
		(value, key) => (isJsonObject(value) ? value[key] : undefined),
		fact
	);

const daysOf = (stint: JsonObject) => ({
	from: text(at(stint, 'service_started_on')) || text(at(stint, 'effective_range', 'from')),
	starts: text(at(stint, 'effective_range', 'from')),
	to: text(at(stint, 'effective_range', 'to')) || null
});

/** The fields of a fact that hold a value: what a form prints of it. */
const printed = (fact: Json | undefined, ...fields: readonly string[]): JsonObject =>
	Object.fromEntries(
		fields.flatMap((field) => {
			const value = at(fact, field);
			return value == null ? [] : [[field, value]];
		})
	);

/** The stints begun by a day, in order. */
const stintsBy = (stints: readonly Parts[], day: string) =>
	stints
		.filter(({ stint }) => daysOf(stint).starts <= day)
		.toSorted((a, b) => daysOf(a.stint).starts.localeCompare(daysOf(b.stint).starts));

/** Whose pay is taxed as a fee, off the yearly form of wages. Singapore's takes a board member's fees. */
const FEES: Readonly<Record<string, readonly string[]>> = {
	SG: ['CONSULTANT'],
	ID: ['INTERN', 'APPRENTICE', 'CONSULTANT', 'PAYEE']
};
export const paysFee = (country: string, engagement: string) =>
	(FEES[country] ?? ['CONSULTANT', 'PAYEE']).includes(engagement);
/** How a person was engaged at the end of a payroll period's month. */
const engagedIn = (stints: readonly Parts[], period: string): string => {
	const end = `${period.slice(0, 7)}-31`;
	const last = stintsBy(stints, end).at(-1);
	if (last === undefined) return '';
	const { to } = daysOf(last.stint);
	return text(employmentOn(last, to !== null && to < end ? to : end).engagement);
};

/**
 * One person from their stints with the company: their dates in the year, and the stint they ended it on. `wages` is how
 * they were engaged when last paid wages, where they ended the year on a fee.
 */
export const personIn = (
	stints: readonly Parts[],
	year: string,
	items: readonly BoxItem[],
	wages?: string
): TaxPerson | undefined => {
	const ordered = stintsBy(stints, `${year}-12-31`);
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
	const stint = employmentOn(last, ends);
	return {
		id: text(last.stint.employee_id),
		origin: idOf('entity', last.stint.entity_id),
		number: text(last.stint.employee_number),
		name: text(last.profile.name),
		joined: joined.startsWith(year) ? joined : null,
		left: left?.startsWith(year) ? left : null,
		employment: {
			...printed(stint, 'engagement', 'statutory_parameters'),
			...(wages === undefined ? {} : { engagement: wages }),
			effective_range: printed(stint.effective_range, 'from'),
			signed_contract_period: printed(stint.signed_contract_period, 'to'),
			terms: printed(
				stint.terms,
				'job_title',
				'residency_status',
				'employer_bears_income_tax',
				'work_authorisation_expires_on'
			),
			payroll: printed(stint.payroll, 'marital_status', 'passport_number')
		},
		profile: printed(last.profile, 'identity_number', 'address', 'date_of_birth', 'gender'),
		dependants: last.dependants
			.filter((row) => covers(row.effective_range, ends, ends))
			.map((row) => printed(row, 'name', 'relation', 'has_income')),
		items
	};
};

/** The stints of these people with a company, each with its terms, parameters, person and family. */
const stintsOf = Effect.fn('tax.stints')(function* (
	read: Reader,
	entity: Id<'entity'>,
	people: readonly Id<'employee_profile'>[]
) {
	const theirs = { entity_id: { eq: entity }, employee_id: { in: [...people] } };
	const ofStints = {
		name: 'facts',
		where: { employment_id: { is: theirs } },
		limit: 10000
	} as const;
	const own = { in: [...people] };
	const found = yield* queryRows({
		employment: (from) => read.employment({ name: 'row', where: theirs, limit: 10000, ...from }),
		contract_terms: (from) => read.contract_terms({ ...ofStints, ...from }),
		statutory_parameters: (from) => read.statutory_parameters({ ...ofStints, ...from }),
		employee_profile: (from) =>
			read.employee_profile({ name: 'tax', where: { id: own }, limit: 10000, ...from }),
		dependant: (from) =>
			read.dependant({ name: 'row', where: { employee_id: own }, limit: 10000, ...from })
	});
	return partsIn({
		...found,
		contract_terms: found.contract_terms.map(byStint),
		statutory_parameters: found.statutory_parameters.map(byStint)
	});
});

/** A company's year read from its closed runs' saved payslips, and the pay items the law gives no box. */
export const taxYear = Effect.fn('tax.year')(function* (
	read: Reader,
	{ id: entity, settings_code: country }: Pick<Row<'entity'>, 'id' | 'settings_code'>,
	rules: FormRules,
	year: string
) {
	const first = yield* queryRows({
		entity: read.entity({ name: 'row', where: { id: { eq: entity } }, limit: 1 }),
		entity_change: (from) =>
			read.entity_change({
				name: 'row',
				where: { entity_id: { eq: entity } },
				limit: 10000,
				...from
			}),
		// a run whose closing waits for approval has paid nothing yet, and one whose reopening waits still has
		payroll_run: (from) =>
			read.payroll_run({
				name: 'row',
				where: { entity_id: { eq: entity }, state: { eq: 'CLOSED' } },
				limit: 1000,
				as_of: 'approved',
				...from
			})
	});
	const candidates = first.payroll_run.filter(
		(run) =>
			countedOn(rules, run).startsWith(year) ||
			(rules.year_of !== 'PAY_DATE' && countedOn(rules, run).slice(0, 4) > year)
	);
	const runs = candidates.filter((run) => countedOn(rules, run).startsWith(year));
	const slips =
		runs.length === 0
			? []
			: (yield* queryRows({
					payslip: (from) =>
						read.payslip({
							name: 'report',
							where: { payroll_run_id: { in: candidates.map((run) => run.id) } },
							omit: ['employment_id'],
							limit: 100,
							...from
						})
				})).payslip;
	const runOf = new Map(candidates.map((run) => [run.id, run]));
	const paidOn = new Map(
		first.payroll_run
			.filter((run) => run.kind === 'ON_CYCLE')
			.map((run) => [`${run.pay_group_id} ${run.period}`, run.pay_date])
	);
	const everyone = idsOf(
		'employee_profile',
		slips.map((slip) => slip.employee_id)
	);
	const stints = Map.groupBy(
		everyone.length === 0 ? [] : yield* stintsOf(read, entity, everyone),
		({ stint }) => text(stint.employee_id)
	);
	// whoever was paid both wages and a fee in the year is on the form for the wages alone
	const waged = new Map(
		runs
			.toSorted((a, b) => a.period.localeCompare(b.period))
			.flatMap((run) =>
				slips.flatMap((slip) => {
					if (slip.payroll_run_id !== run.id) return [];
					const engaged = engagedIn(stints.get(slip.employee_id) ?? [], run.period);
					return paysFee(country, engaged) ? [] : [[slip.employee_id, engaged] as const];
				})
			)
	);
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
									breakdown: slip.breakdown,
									paid_on: (period) => paidOn.get(`${run.pay_group_id} ${period}`),
									leaves_out: (period) =>
										waged.has(slip.employee_id) &&
										paysFee(country, engagedIn(stints.get(slip.employee_id) ?? [], period))
								}
							];
				}),
				year
			),
		catch: (cause) => new Refusal({ message: getErrorMessage(cause) })
	});
	const people = idsOf('employee_profile', paid.people.keys());
	const company = first.entity[0];
	const members = people.map((id) =>
		personIn(stints.get(id) ?? [], year, paid.people.get(id) ?? [], waged.get(id))
	);
	if (!company || members.some((p) => !p?.name) || members.length !== paid.people.size)
		return yield* Effect.fail(
			new Refusal({
				message: 'Incomplete annual payroll records. Check the company and its employees.'
			})
		);
	const tax: TaxYear = {
		year,
		company: {
			name: text(company?.name),
			address: text(company?.registered_address),
			parameters: Schema.decodeUnknownSync(JsonObject)(
				companyOn(first.entity_change, `${year}-12-31`).statutory_parameters
			)
		},
		slips: slips.filter((s) => runs.some((r) => r.id === s.payroll_run_id)).length,
		closing: runs.some((r) => r.kind === 'ON_CYCLE' && r.salary_coverage.to === year + '-12-31'),
		people: members
			.flatMap((p) => p ?? [])
			.toSorted((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }))
	};
	return { tax, unplaced: paid.unplaced };
});
