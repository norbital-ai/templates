import { Effect, Schema } from 'effect';
import { id_of, type Id } from '@norbital-ai/fuselage';
import { JsonObject } from '../../../../lib/contracts.js';
import { covers } from '../../../../lib/dated.js';
import { getErrorMessage, isJsonObject, Refusal, type Json } from '../../../../lib/foundation.js';
import { everyRow, idOf, idsOf, type AnyReader } from '../../../../lib/reads.js';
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
	read: AnyReader,
	entity: Id<'entity'>,
	people: readonly Id<'employee_profile'>[]
) {
	const theirs = { entity_id: { eq: entity }, employee_id: { in: [...people] } };
	const ofStints = { where: { employment_id: { is: theirs } }, limit: 10000 } as const;
	return partsIn(
		yield* everyRow(read, {
			employment: { where: theirs, limit: 10000 },
			contract_terms: ofStints,
			statutory_parameters: ofStints,
			employee_profile: {
				where: { id: { in: [...people] } },
				fields: ['name', 'identity_number', 'address', 'date_of_birth', 'gender'],
				limit: 10000
			},
			dependant: { where: { employee_id: { in: [...people] } }, limit: 10000 }
		})
	);
});

/** A company's year read from its closed runs' saved payslips, and the pay items the law gives no box. */
export const taxYear = Effect.fn('tax.year')(function* (
	read: AnyReader,
	entity: Id<'entity'>,
	rules: FormRules,
	year: string
) {
	const first = yield* everyRow(read, {
		entity: { where: { id: { eq: entity } }, limit: 1 },
		entity_change: { where: { entity_id: { eq: entity } }, limit: 10000 },
		payroll_run: {
			where: { entity_id: { eq: entity }, state: { eq: 'CLOSED' } },
			fields: ['period', 'pay_date', 'kind', 'salary_coverage'],
			limit: 1000,
			// a run whose closing waits for approval has paid nothing yet, and one whose reopening waits still has
			as_of: 'approved'
		}
	});
	const candidates = first.payroll_run.filter(
		(run) =>
			countedOn(rules, run).startsWith(year) ||
			(rules.year_of === 'PERIOD' && run.period.slice(0, 4) > year)
	);
	const runs = candidates.filter((run) => countedOn(rules, run).startsWith(year));
	const slips =
		runs.length === 0
			? []
			: (yield* everyRow(read, {
					payslip: {
						where: { payroll_run_id: { in: candidates.map((run) => run.id) } },
						fields: ['payroll_run_id', 'employee_id', 'breakdown'],
						limit: 100
					}
				})).payslip;
	const runOf = new Map(candidates.map((run) => [run.id, run]));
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
		catch: (cause) => new Refusal({ message: getErrorMessage(cause) })
	});
	const people = idsOf('employee_profile', paid.people.keys());
	const stints = Map.groupBy(
		people.length === 0 ? [] : yield* stintsOf(read, entity, people),
		({ stint }) => text(stint.employee_id)
	);
	const company = first.entity[0];
	const members = people.map((id) =>
		personIn(stints.get(id) ?? [], year, paid.people.get(id) ?? [])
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
