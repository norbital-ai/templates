import { download_blob } from '@norbital-ai/ui';
import type { Id, MessageKey } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { Data, Effect, Option, Schema } from 'effect';
import { zipSync } from 'fflate';
import { addDays, isJsonObject, numberOf, type JsonObject } from '../../../../lib/foundation.js';
import { ASSET_BASE } from '../../../../lib/ui/asset_base.js';
import type { Law } from '../../jurisdiction/service/law.js';
import { downloadWorkbook } from '../../payroll_run/service/exports/xlsx_sheet.js';
import { cp8dLine, cp8dName, endsOn } from './cp8d.js';
import { EA_TEMPLATE, eaAnswers, fillEa } from './form_ea.js';
import { fillIr8a, idTypeOf, IR8A_PEOPLE, IR8A_TEMPLATE } from './ir8a.js';
import { digits, identityCard, marital, passport, registration, takenOf } from './lhdn.js';
import { at, taxYear, text, type TaxPerson, type TaxYear } from './tax_people.js';
import { boxTotal, FormRules } from './tax_return.js';
import { cp21Sheet, cp22Sheet, workingsOf } from './tax_workbooks.js';

/** The forms this workspace can fill in. A law's duty names its own in its `lookup` (`form`). */
const FORMS = ['IR8A', 'EA', 'CP8D', 'CP21', 'CP22'] as const;
export type TaxForm = (typeof FORMS)[number];
export const formOf = (duty: JsonObject | null): TaxForm | null =>
	FORMS.find((form) => at(duty?.lookup, 'form') === form) ?? null;
/** A form about one person, raised by their own start or departure; the others are a company's year. */
export const isPersonal = (form: TaxForm): boolean => form === 'CP21' || form === 'CP22';

export class TaxFormProblem extends Data.TaggedError('TaxFormProblem')<{
	readonly message: string;
}> {}

/** Something the form needs that HRMS does not hold, and whose it is. */
export type Gap = { readonly key: MessageKey; readonly names: readonly string[] };

type Page = Pick<PageContext, 'query' | 't'>;
type Request = {
	readonly form: TaxForm;
	readonly law: Law;
	readonly entity: Id<'entity'>;
	/** The year a company's form is for, or the year of the person's start or departure. */
	readonly year: string;
	readonly employee?: Id<'employee_profile'>;
};

const dutyOf = (law: Law, form: TaxForm): JsonObject | undefined =>
	law.rows.registered_effect.find((row) => at(row.lookup, 'form') === form);

/** The year the form is about. Malaysia's forms all read pay into the boxes of Form EA. */
const readYear = (page: Page, { form, law, entity, year, employee }: Request) =>
	Effect.gen(function* () {
		const rules = Schema.decodeUnknownOption(FormRules)(
			dutyOf(law, form === 'IR8A' ? 'IR8A' : 'EA')?.lookup
		);
		if (Option.isNone(rules))
			return yield* new TaxFormProblem({ message: page.t('obligation.tax.no_boxes') });
		const tax = yield* taxYear(page.query, {
			entity,
			rules: rules.value,
			year,
			...(employee === undefined ? {} : { employee })
		});
		if (tax.unplaced.length > 0)
			return yield* new TaxFormProblem({
				message: page.t('obligation.tax.unplaced', { items: tax.unplaced.join(', ') })
			});
		if (tax.people.length === 0)
			return yield* new TaxFormProblem({ message: page.t('obligation.tax.nobody', { year }) });
		return tax;
	});

const template = (name: string) =>
	Effect.tryPromise({
		try: async () => {
			const response = await fetch(`${ASSET_BASE}/${name}`);
			if (!response.ok) throw new Error(`${name}: ${response.status}`);
			return new Uint8Array(await response.arrayBuffer());
		},
		catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause)))
	});
const making = <A>(make: () => A | Promise<A>) =>
	Effect.tryPromise({
		try: async () => make(),
		catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause)))
	});

const gap = (
	key: MessageKey,
	people: readonly TaxPerson[],
	lacks: (person: TaxPerson) => boolean
): readonly Gap[] => {
	const names = people.filter(lacks).map((person) => person.name);
	return names.length === 0 ? [] : [{ key, names }];
};
const companyGap = (tax: TaxYear, key: MessageKey, parameter: string): readonly Gap[] =>
	text(tax.company.parameters[parameter]) === '' ? [{ key, names: [] }] : [];

const makeIr8a = (tax: TaxYear) =>
	Effect.gen(function* () {
		// whoever IRAS already cleared on leaving is not reported again
		const cleared = (person: TaxPerson) =>
			text(at(person.employment, 'statutory_parameters', 'ir21_departure_clearance_on')) !== '';
		const people = tax.people.filter((person) => !cleared(person));
		const blank = yield* template(IR8A_TEMPLATE);
		const files = Math.ceil(people.length / IR8A_PEOPLE);
		for (let file = 0; file < files; file++) {
			const bytes = yield* making(() =>
				fillIr8a(blank, people.slice(file * IR8A_PEOPLE, (file + 1) * IR8A_PEOPLE))
			);
			download_blob(new Uint8Array(bytes), {
				name: `IR8A ${tax.year} ${tax.company.name}${files > 1 ? ` ${file + 1} of ${files}` : ''}.xlsx`,
				mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
			});
		}
		return [
			...gap(
				'obligation.tax.gap.id_singapore',
				people,
				(person) => idTypeOf(text(person.profile.identity_number).toUpperCase()) === null
			),
			...gap(
				'obligation.tax.gap.born',
				people,
				(person) => text(person.profile.date_of_birth) === ''
			),
			...gap('obligation.tax.gap.gender', people, (person) => text(person.profile.gender) === ''),
			...gap('obligation.tax.gap.bonus', people, (person) => boxTotal(person.items, 'bonus') !== 0),
			...gap('obligation.tax.gap.cleared', tax.people, cleared)
		];
	});

const malaysianGaps = (people: readonly TaxPerson[]): readonly Gap[] => [
	...gap(
		'obligation.tax.gap.id_malaysia',
		people,
		(person) => identityCard(person) === '' && passport(person) === ''
	),
	...gap(
		'obligation.tax.gap.tin',
		people,
		(person) => takenOf(person, 'D1') > 0 && digits(registration(person, 'PCB')) === ''
	)
];
const childReliefs = (law: Law): JsonObject => {
	const reliefs = at(
		law.rows.statutory_contribution_catalog.find((row) => row.code === 'PCB')?.lookup,
		'child_reliefs'
	);
	return isJsonObject(reliefs) ? reliefs : {};
};

const makeEa = (tax: TaxYear, law: Law, issued: string) =>
	Effect.gen(function* () {
		// someone paid as a payee is no employee: theirs is another form
		const people = tax.people.filter((person) => person.employment.engagement !== 'PAYEE');
		const blank = yield* template(EA_TEMPLATE);
		const forms = yield* Effect.forEach(people, (person, index) =>
			making(() =>
				fillEa(
					blank,
					eaAnswers(person, {
						serial: index + 1,
						year: tax.year,
						company: tax.company,
						child_reliefs: childReliefs(law),
						issued
					})
				)
			).pipe(
				Effect.map(
					(bytes) =>
						[
							`EA ${tax.year} ${person.number} ${person.name}.pdf`.replaceAll(/[\\/:*?"<>|]/g, ' '),
							bytes
						] as const
				)
			)
		);
		download_blob(new Uint8Array(zipSync(Object.fromEntries(forms), { level: 0 })), {
			name: `EA ${tax.year} ${tax.company.name}.zip`,
			mime: 'application/zip'
		});
		return [
			...companyGap(tax, 'obligation.tax.gap.employer_number', 'lhdn_employer_number'),
			...companyGap(tax, 'obligation.tax.gap.officer', 'tax_officer_name'),
			...malaysianGaps(people)
		];
	});

const makeCp8d = (page: Page, tax: TaxYear, law: Law) =>
	Effect.gen(function* () {
		const employer = digits(tax.company.parameters.lhdn_employer_number);
		if (employer === '')
			return yield* new TaxFormProblem({
				message: page.t('obligation.tax.gap.employer_number')
			});
		const people = tax.people.filter((person) => person.employment.engagement !== 'PAYEE');
		const retirement_age = numberOf(at(dutyOf(law, 'CP8D')?.lookup, 'retirement_age')) ?? 0;
		const child_reliefs = childReliefs(law);
		const lines = people.map((person) => cp8dLine(person, { retirement_age, child_reliefs }));
		download_blob(`${lines.join('\r\n')}\r\n`, {
			name: cp8dName(employer, tax.year),
			mime: 'text/plain;charset=utf-8'
		});
		return [
			...malaysianGaps(people),
			...gap('obligation.tax.gap.marital', people, (person) => text(marital(person)) === ''),
			...gap('obligation.tax.gap.ends', people, (person) => endsOn(person, retirement_age) === '')
		];
	});

/** Fills in a duty's form from the paid payslips and downloads it. Answers what it still needs from a person. */
export const downloadTaxForm = (
	page: Page,
	request: Request & { readonly today: string; readonly due_on: string }
) =>
	Effect.gen(function* () {
		const { form, law } = request;
		const tax = yield* readYear(page, request);
		if (form === 'IR8A') return yield* makeIr8a(tax);
		if (form === 'EA') return yield* makeEa(tax, law, request.today);
		if (form === 'CP8D') return yield* makeCp8d(page, tax, law);
		const person = tax.people[0];
		if (person === undefined) return [];
		// CP21 is due this many days before the person leaves
		const notice = numberOf(at(dutyOf(law, 'CP21')?.lookup, 'advance_notice_days')) ?? 0;
		yield* making(() =>
			downloadWorkbook(
				form === 'CP22'
					? cp22Sheet(person, tax.company)
					: cp21Sheet(person, tax.company, tax.year, addDays(request.due_on, notice)),
				`${form} ${person.name}.xlsx`
			)
		);
		return companyGap(tax, 'obligation.tax.gap.employer_number', 'lhdn_employer_number');
	});

/** Downloads where every figure of a company's form comes from. */
export const downloadWorkings = (page: Page, request: Request) =>
	readYear(page, request).pipe(
		Effect.flatMap((tax) =>
			making(() =>
				downloadWorkbook(
					workingsOf(tax),
					`${request.form} ${tax.year} ${tax.company.name} workings.xlsx`
				)
			)
		),
		Effect.map((): readonly Gap[] => [])
	);
