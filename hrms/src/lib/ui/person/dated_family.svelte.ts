import { id_of } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { label } from '@norbital-ai/ui';
import { DateTime, Schema } from 'effect';
import { Day, JsonObject, factRows, mayHold } from '../../../service/dated/io.js';
import { factWrites, factsOf, type Fact } from '../../../service/dated/+service.js';
import { TERM_FIELDS } from '../../../data/model/employee_profile/service/person.js';
import { jsonObject } from '../../../service/foundation/+service.js';
import { declaredParameters } from '../dated/parameter_facts.js';
import { pageLaws } from '../law.svelte.js';
import { categoryValues } from '../../../service/contract_categories/+service.js';
import type { PersonRead, StintRow } from './person_read.svelte.js';

const Period = Schema.Struct({ from: Day, to: Schema.NullOr(Day) });
const clears = mayHold(Schema.Array(Schema.String));
/** What a row of each family holds beside its stint and its day, as its write takes it. */
export const FAMILY = {
	contract_terms: Schema.Struct({
		signed_on: mayHold(Day),
		engagement: mayHold(
			Schema.Literals([
				'EMPLOYEE',
				'PART_TIME',
				'CONTRACTOR',
				'INTERN',
				'APPRENTICE',
				'CONSULTANT',
				'PAYEE'
			])
		),
		pay_group_id: mayHold(id_of('pay_group')),
		signed_contract_period: mayHold(Period),
		probation_period: mayHold(Period),
		rate: mayHold(
			Schema.Struct({
				unit: Schema.Literals(['MONTHLY', 'DAILY', 'HOURLY']),
				amount: Schema.Number
			})
		),
		normal_hours_per_day: mayHold(Schema.Number),
		normal_hours_per_week: mayHold(Schema.Number),
		normal_days_per_week: mayHold(Schema.Number),
		employer_bears_income_tax: mayHold(Schema.Boolean),
		employee_borne_tax_items: mayHold(Schema.Array(Schema.String)),
		job_title: mayHold(Schema.String),
		department: mayHold(Schema.String),
		statutory_work_category: mayHold(Schema.String),
		work_classification: mayHold(Schema.String),
		work_region: mayHold(Schema.String),
		worksite: mayHold(Schema.String),
		shift_pattern_id: mayHold(id_of('shift_pattern')),
		notice_period: mayHold(
			Schema.Struct({
				value: Schema.Number,
				unit: Schema.Literals(['DAYS', 'WEEKS', 'MONTHS'])
			})
		),
		dock_undertime: mayHold(Schema.Boolean),
		cumulative_service: mayHold(Schema.Boolean),
		annual_leave_carry_limit_days: mayHold(Schema.Number),
		wage_payment_method: mayHold(Schema.Literals(['BANK', 'CASH', 'CHEQUE', 'DIGITAL'])),
		allowances: mayHold(Schema.Record(Schema.String, Schema.Struct({ amount: Schema.Number }))),
		clears
	}),
	statutory_parameters: Schema.Struct({ parameters: mayHold(JsonObject), clears })
};
const begun = { employment_id: id_of('employment'), effective_from: Day };
const termsRows = factRows(
	'contract_terms',
	Schema.Struct({ ...begun, ...FAMILY.contract_terms.fields }),
	FAMILY.contract_terms
);
const parameterRows = factRows(
	'statutory_parameters',
	Schema.Struct({ ...begun, ...FAMILY.statutory_parameters.fields }),
	FAMILY.statutory_parameters
);

/**
 * One dated family of a person (the contract terms, or the statutory parameters): each stint's facts as edited, and
 * what the enclosing form's one Save writes for them. A statutory parameter is one the law of the stint's company
 * declares. Call during component initialisation.
 */
type DatedFamilyCtx = PageContext<
	'manager' | 'entity_hr_controller' | 'hr_controller' | 'hr_manager' | '$approval'
>;

export function datedFamily(
	ctx: DatedFamilyCtx,
	of: 'contract_terms' | 'statutory_parameters',
	read: PersonRead
) {
	const clock = ctx.clock('day');
	const attributes = of === 'contract_terms' ? ['signed_on'] : [];
	const shape =
		of === 'contract_terms'
			? { fields: TERM_FIELDS, attributes }
			: { fields: [], record: 'parameters' };
	const rowsOf = (stint: StintRow) =>
		(of === 'contract_terms' ? stint.terms : stint.parameters).map(jsonObject);
	const codeOf = (stint: StintRow) => read.company(stint.entity_id)?.settings_code;
	const laws = pageLaws(ctx, () => [
		...new Set(read.stints.flatMap((stint) => codeOf(stint) ?? []))
	]);
	const lawOn = (stint: StintRow, day: string) =>
		laws.on(codeOf(stint), day === '' ? clock.today : day);
	const exposure = $derived(ctx.ui.kinds.catalog?.[of]);
	/** A change to a person starts on the first of a month: the next one, until HR says otherwise. */
	const nextMonth = $derived(
		DateTime.formatIsoDateUtc(
			DateTime.add(DateTime.startOf(DateTime.makeUnsafe(clock.today), 'month'), { months: 1 })
		)
	);
	/** The lists being edited, by stint. */
	let drafts = $state<Record<string, readonly Fact[]>>({});
	const written = () =>
		read.stints.flatMap((stint) => {
			const draft = drafts[stint.id];
			return draft === undefined
				? []
				: [{ stint, writes: factWrites(rowsOf(stint), draft, { employment_id: stint.id }, shape) }];
		});
	/** The family's rows to write, across the stints. */
	const all = () => {
		const writes = written().map((one) => one.writes);
		return {
			create: writes.flatMap((one) => one.create),
			update: writes.flatMap((one) => one.update),
			delete: writes.flatMap((one) => one.delete)
		};
	};
	const changes = () =>
		written().flatMap(({ stint, writes }) =>
			writes.dates.map((day) => ({ day, entity: stint.entity_id, onwards: true as const }))
		);
	return {
		of,
		attributes,
		get nextMonth() {
			return nextMonth;
		},
		lawOn,
		/** A stint's facts as stored. */
		base: (stint: StintRow) => factsOf(rowsOf(stint), shape),
		/** A stint's facts as edited. */
		facts: (stint: StintRow) => drafts[stint.id] ?? factsOf(rowsOf(stint), shape),
		change: (stint: StintRow, next: readonly Fact[]) => (drafts = { ...drafts, [stint.id]: next }),
		/** The facts a stint's change may name, in the order they are shown. */
		names: (stint: StintRow) =>
			of === 'contract_terms'
				? [...attributes, ...TERM_FIELDS].map((value) => ({ value, label: label(ctx, of, value) }))
				: Object.entries(
						declaredParameters(lawOn(stint, clock.today)?.settings.employee_statutory_parameters)
					).map(([value, { label }]) => ({ value, label })),
		kindOf: (stint: StintRow) => (fact: Fact) => {
			const law = lawOn(stint, fact.from);
			if (of === 'statutory_parameters')
				return declaredParameters(law?.settings.employee_statutory_parameters)[fact.name];
			if (fact.name === 'allowances') return undefined;
			const values = categoryValues(law)[fact.name];
			const field = exposure?.fields[fact.name];
			const relation = exposure?.relations?.[fact.name];
			if (values !== undefined)
				return { kind: { kind: 'enum' as const, values, optional: true as const } };
			// a reference is its relation: the catalogue lists it apart from the plain fields
			if (relation !== undefined)
				return {
					kind: { kind: 'ref' as const, to: relation.targets[0] ?? '', optional: true as const },
					relation
				};
			return field === undefined ? undefined : { kind: field };
		},
		/** What the form's Save writes for the family. */
		writes: () => {
			const writeCtx = ctx.for('entity_hr_controller', 'hr_controller', 'hr_manager');
			if (writeCtx === null) return [];
			if (of === 'contract_terms') {
				const rows = termsRows(all());
				return [
					writeCtx.create.contract_terms(rows.create),
					writeCtx.update.contract_terms(rows.update),
					writeCtx.delete.contract_terms(rows.delete)
				];
			}
			const rows = parameterRows(all());
			return [
				writeCtx.create.statutory_parameters(rows.create),
				writeCtx.update.statutory_parameters(rows.update),
				writeCtx.delete.statutory_parameters(rows.delete)
			];
		},
		/** What keeps the family from being saved: a fact still being typed, such as a rate without its amount. */
		problems: () =>
			(of === 'contract_terms' ? termsRows : parameterRows)(all()).unfinished
				? [{ field: of, message: ctx.t('dated.unfinished') }]
				: [],
		/** A change dated in a paid period amends it: HR is asked first. */
		changes,
		reset: () => (drafts = {})
	};
}
export type DatedFamily = ReturnType<typeof datedFamily>;
