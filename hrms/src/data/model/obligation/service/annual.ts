import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { id_of, type Id } from '@norbital-ai/fuselage';
import { Option, Schema } from 'effect';
import { JsonObject } from '../../../../lib/contracts.js';
import { isJsonObject, numberOf, stableJson } from '../../../../lib/foundation.js';
import type { Law } from '../../jurisdiction/service/law.js';
import { at, paysFee, text, TaxYear, type TaxPerson } from './tax_people.js';
import { boxTotal, cents, FormRules } from './tax_return.js';
import { idTypeOf } from './ir8a.js';
import { digits, identityCard, passport, marital, registration, grossOf } from './lhdn.js';
import { endsOn } from './cp8d.js';

export const formOf = (duty: JsonObject | null) => text(at(duty?.lookup, 'form')) || null;
/** The year a yearly filing task answers for: its key is `ANNUAL:<year>:…` (`registrations.ts`). */
export const yearOf = (task: { readonly occurrence_key: string }) =>
	task.occurrence_key.split(':')[1] ?? '';
/** The yearly filing tasks of a year. */
export const filingsOf = (year: string) =>
	({ kind: { eq: 'ANNUAL_FILING' }, occurrence_key: { like: `ANNUAL:${year}:%` } }) as const;
/** The forms a yearly filing task answers for, each with its own deadline: the task's key names them. */
export const filingDuties = (law: Law, key: string) => {
	const parts = key.split(':');
	return law.rows.registered_effect
		.flatMap((row) => {
			const at = parts.indexOf(text(row.code)),
				form = formOf(row);
			return at < 0 || !form ? [] : [{ code: text(row.code), form, due: parts[at + 1] ?? '' }];
		})
		.sort((a, b) => a.due.localeCompare(b.due));
};
/** The boxes of the law's yearly form: its first duty that names a form and the box of each pay item. */
export const formRules = (law: Law) =>
	Schema.decodeUnknownOption(FormRules)(
		law.rows.registered_effect.find((row) => formOf(row) && at(row.lookup, 'boxes') != null)?.lookup
	);
const TaxSchedule = Schema.Struct({
	annual_bonus_and_other_benefits: Schema.Number,
	annual_tax: Schema.Array(
		Schema.Struct({ up_to: Schema.NullOr(Schema.Number), rate: Schema.Number })
	),
	nonresident_rate: Schema.Number
});
/** What the forms print from the law itself beside the boxes, as it stands when the figures are worked out. */
export const lawFigures = (law: Law): JsonObject => {
	const schedule = Schema.decodeUnknownOption(TaxSchedule)(
		law.rows.statutory_contribution_catalog.find((row) => row.code === 'WTAX')?.lookup
	);
	const reliefs = at(
		law.rows.statutory_contribution_catalog.find((row) => row.code === 'PCB')?.lookup,
		'child_reliefs'
	);
	const age = numberOf(
		at(law.rows.registered_effect.find((row) => formOf(row) === 'CP8D')?.lookup, 'retirement_age')
	);
	return {
		...(Option.isSome(schedule) ? { schedule: schedule.value } : {}),
		...(isJsonObject(reliefs) ? { child_reliefs: reliefs } : {}),
		...(age === null ? {} : { retirement_age: age })
	};
};
/**
 * What a yearly filing task holds of its year (`obligation.tax_figures`): `tax_figures` works it out and stores it, and
 * the page lays it out as the forms. Nothing in it is worked out twice.
 */
export const TaxFigures = Schema.Struct({
	/** Names the year, the details HR gave and, for the company that files for two, its partner's year. */
	fingerprint: Schema.String,
	/** Whose return the year goes on: the company's own, or one made with a partner by this company or by the other. */
	filing: Schema.Union([
		Schema.Struct({ kind: Schema.Literal('own') }),
		Schema.Struct({ kind: Schema.Literal('main'), partner: id_of('entity') }),
		Schema.Struct({ kind: Schema.Literal('secondary') })
	]),
	/** What keeps the forms from being made. */
	problems: Schema.Array(Schema.String),
	country: Schema.String,
	/** What the forms print from the law itself (`lawFigures`). */
	lookup: JsonObject,
	tax: TaxYear
});
export type TaxFigures = typeof TaxFigures.Type;
/** A task's stored year, or nothing while none is stored. */
export const figuresOf = (held: unknown) =>
	held == null ? null : Schema.decodeUnknownSync(TaxFigures)(held);
/** A year as the forms read it: one employer's people with their boxes, and what the forms print from the law. */
export type Review = Pick<TaxFigures, 'country' | 'lookup' | 'tax'>;
/** What keeps a year's forms from being made: of the employer (`origin` null), or of a person of one company. */
export type Problem = { readonly origin: string | null; readonly text: string };
/**
 * Two companies' years as one employer's: someone both paid is one person, on the later stint. Nothing where their days
 * with the two overlap.
 */
export const combine = (a: TaxYear, b: TaxYear): TaxYear | null => {
	const map = new Map(a.people.map((p) => [p.id, p]));
	for (const p of b.people) {
		const other = map.get(p.id);
		if (other === undefined) {
			map.set(p.id, p);
			continue;
		}
		const [earlier, later] = [other, p].sort((x, y) =>
			(x.joined ?? '').localeCompare(y.joined ?? '')
		);
		if (!earlier || !later || !earlier.left || !later.joined || earlier.left >= later.joined)
			return null;
		map.set(p.id, {
			...later,
			joined: earlier.joined,
			items: [...earlier.items, ...later.items]
		});
	}
	return {
		...a,
		people: [...map.values()].sort((x, y) => x.number.localeCompare(y.number)),
		closing: a.closing && b.closing,
		slips: a.slips + b.slips
	};
};
export const amount = (p: TaxPerson, ...boxes: string[]) =>
	cents(boxes.reduce((s, b) => s + boxTotal(p.items, b), 0));
const PAID =
	'salary allowances overtime bonus commission lump_sum director_fees loss_of_office benefits employer_benefits commute shares'.split(
		' '
	);
export const pay = (c: string, p: TaxPerson) =>
	c === 'MY' ? cents(grossOf(p) + amount(p, 'F')) : amount(p, ...PAID);
export const withheld = (c: string, p: TaxPerson) =>
	-amount(p, ...(c === 'MY' ? ['D1', 'D2'] : ['withholding', 'bonus_tax', 'separate_tax']));
/** Whose income IRAS cleared on Form IR21: whoever left the country in the service, or left the company in the year. */
export const cleared = (p: TaxPerson) =>
	!!text(at(p.employment, 'statutory_parameters', 'ir21_departure_clearance_on')) ||
	(p.left !== null && !!text(at(p.employment, 'statutory_parameters', 'ir21_clearance_on')));
export const included = (country: string, p: TaxPerson) =>
	!paysFee(country, text(p.employment.engagement)) &&
	(country === 'SG' ? !cleared(p) : !(country === 'ID' && p.left && p.left.slice(5) !== '12-31'));
export const tin = (c: string, p: TaxPerson) =>
	c === 'SG'
		? text(p.profile.identity_number).toUpperCase()
		: registration(
				p,
				{ PH: 'WTAX', MY: 'PCB', ID: 'PPH21', CN: 'IIT', VN: 'PIT', TH: 'PND1' }[c] ?? 'INCOME_TAX'
			) || text(p.profile.identity_number);
export type Extras = Record<string, Record<string, string>>;
export const facts = (extra: Extras, p: TaxPerson) => extra[p.id] ?? {};
export const employerId = (r: Review, x: Extras) =>
	x.company?.id ||
	text(
		r.tax.company.parameters[
			r.country === 'MY' ? 'lhdn_employer_number' : 'tax_registration_number'
		]
	);
/** The details each law's forms ask beside payroll, in the order of the workbook's columns. */
export const fiscalFields: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
	Object.entries({
		SG: 'Bonus date or Contractual|Fee approval date|Insurance|Car benefit|Other benefit|Share plan|Grant date|Exercise date|Exercise price|Market price|Shares|Issuer UEN|Issuer name',
		MY: 'Tax borne|ESOS|Benefits|Benefit description|Accommodation|Address|TP1 relief|TP1 zakat|Payroll medical insurance|Approved donations',
		PH: 'Exempt basic|Exempt benefits|Prior taxable|Prior tax|RDO|ZIP|Substituted filing Y/N|Secondary employer Y/N|Previous TIN|Previous employer|Previous address|Previous ZIP',
		ID: 'Employee TIN|PTKP|Resident or Foreign|Passport|Gross up Y/N|Tax allowance|Other taxable pay|Insurance|Zakat|TKU|Withholding date|Prior slip|Second employer Y/N',
		JP: 'Adjusted salary|Total deductions',
		TH: 'Thai tax ID',
		VN: 'Authorised Y/N|Relief',
		TW: 'Income code',
		CN: 'Special deductions'
	}).map(([country, fields]) => [country, fields.split('|')])
);
export function supplemented(r: Review, x: Extras): Review {
	const people = r.tax.people.map((p) => {
		const v = facts(x, p);
		const extra = (box: string, n: number, label: string) => ({
			box,
			label,
			code: 'ANNUAL_' + box,
			months: Array.from({ length: 12 }, (_, i) => (i === 11 ? n : 0))
		});
		const items = [...p.items];
		if (r.country === 'MY') {
			for (const [box, field, label] of [
				['B1d', 'Tax borne', ''],
				['B1e', 'ESOS', ''],
				['B3', 'Benefits', 'Benefit description'],
				['B4', 'Accommodation', 'Address'],
				['D5a', 'TP1 relief', ''],
				['D5b', 'TP1 zakat', ''],
				['medical_insurance', 'Payroll medical insurance', ''],
				['D4', 'Approved donations', '']
			] as const)
				if (v[field]) items.push(extra(box, Number(v[field]), v[label] || field));
		}
		if (r.country === 'SG') {
			for (const key of ['Insurance', 'Car benefit', 'Other benefit'])
				if (v[key]) items.push(extra('benefits', Number(v[key]), key));
			if (v.Shares)
				items.push(
					extra(
						'shares',
						cents((Number(v['Market price']) - Number(v['Exercise price'])) * Number(v.Shares)),
						'Share gain'
					)
				);
		}
		return { ...p, items };
	});
	return { ...r, tax: { ...r.tax, people } };
}
/** One company's side of a year: its people with HR's details in their boxes, those details, and the pay items no box holds. */
export type Side = {
	readonly company: Id<'entity'>;
	readonly review: Review;
	readonly details: Extras;
	readonly unplaced: readonly string[];
};
const stored = (
	{ review: { country, lookup, tax }, details }: Side,
	filing: TaxFigures['filing'],
	problems: readonly string[],
	partner: string | null
): TaxFigures => ({
	fingerprint: bytesToHex(
		sha256(utf8ToBytes(stableJson({ country, lookup, tax, filing, details, partner })))
	),
	filing,
	problems,
	country,
	lookup,
	tax
});
/**
 * A task's year as it is stored: the company's own people, what keeps the forms from being made, and the fingerprint.
 * Two companies that file as one employer are judged as one, the one that files (`files`) first: each is told of the
 * employer and of its own people, and the one that files names its partner's year in its fingerprint.
 */
export const worked = (
	mine: Side,
	theirs: Side | null,
	files: boolean,
	flaws: readonly string[]
): TaxFigures => {
	const [main, other] = theirs === null ? [mine, null] : files ? [mine, theirs] : [theirs, mine];
	const tax = other === null ? main.review.tax : combine(main.review.tax, other.review.tax);
	const lines =
		tax === null
			? [{ origin: null, text: OVERLAPPING }]
			: issues({ ...main.review, tax }, { ...other?.details, ...main.details }, [
					...main.unplaced,
					...(other?.unplaced ?? [])
				]);
	return stored(
		mine,
		theirs === null
			? { kind: 'own' }
			: files
				? { kind: 'main', partner: theirs.company }
				: { kind: 'secondary' },
		[
			...flaws,
			...lines.flatMap(({ origin, text }) =>
				origin === null || origin === mine.company ? [text] : []
			)
		],
		theirs !== null && files ? stored(theirs, { kind: 'secondary' }, [], null).fingerprint : null
	);
};
/** A stored year laid out. `by`: who makes its package, this page, the partner's, or nobody who cannot read both. */
export type Sheet = {
	readonly review: Review;
	readonly details: Extras;
	readonly problems: readonly string[];
	readonly by: 'here' | 'partner' | 'unread';
};
/**
 * What a page lays out of a task: its stored year and details, and beside them the partner's where this company files
 * for both. `theirs` is the partner's task as the reader may read it: each company's people stay on its own task.
 */
export const laidOut = (
	figures: TaxFigures,
	details: Extras,
	theirs: { readonly tax_figures: unknown; readonly tax_inputs: Extras | null } | null
): Sheet => {
	const own = { review: figures, details, problems: figures.problems };
	if (figures.filing.kind !== 'main')
		return { ...own, by: figures.filing.kind === 'own' ? 'here' : 'partner' };
	const other = figuresOf(theirs?.tax_figures);
	if (other === null) return { ...own, by: 'unread' };
	const tax = combine(figures.tax, other.tax);
	return tax === null
		? { ...own, by: 'here' }
		: {
				review: { ...figures, tax },
				details: { ...theirs?.tax_inputs, ...details },
				problems: [...figures.problems, ...other.problems],
				by: 'here'
			};
};
const OVERLAPPING =
	'Overlapping employee records across payroll groups. Review the employment dates.';
const NO_SCHEDULE = 'Check the year-end withholding table in Settings.';
export const phFigures = (r: Review, p: TaxPerson, v: Record<string, string>) => {
	const found = Schema.decodeUnknownOption(TaxSchedule)(r.lookup.schedule);
	if (Option.isNone(found)) throw new Error(NO_SCHEDULE);
	const schedule = found.value;
	const social = -amount(p, 'social'),
		basic = amount(p, 'salary'),
		bonus = amount(p, 'bonus'),
		exempt = Math.min(bonus, schedule.annual_bonus_and_other_benefits);
	const other = Number(v['Exempt benefits'] || 0),
		exemptBasic = Number(v['Exempt basic'] || 0);
	const gross = pay('PH', p),
		free = cents(exempt + other + social + exemptBasic),
		taxable = cents(gross - free);
	const params = at(p.employment, 'statutory_parameters');
	// what an earlier employer paid counts in the year the person joined this one
	const joined = text(at(p.employment, 'effective_range', 'from')).startsWith(r.tax.year);
	const priorValue = (key: string) => (joined ? Number(at(params, key) ?? 0) : 0);
	const prior = Number(v['Prior taxable'] || priorValue('previous_employer_taxable_compensation')),
		tax = withheld('PH', p),
		priorTax = Number(v['Prior tax'] || priorValue('previous_employer_tax_withheld'));
	const combined = Math.max(0, cents(taxable + prior));
	let lower = 0,
		liability = 0;
	for (const band of schedule.annual_tax) {
		const end = band.up_to ?? combined;
		liability += Math.max(0, Math.min(combined, end) - lower) * band.rate;
		if (combined <= end) break;
		lower = end;
	}
	const nonresident = at(p.employment, 'terms', 'residency_status') === 'NON_RESIDENT_ALIEN_NETB';
	const treaty = at(params, 'statutory', 'WTAX', 'treaty_exempt') === true;
	const due = treaty ? 0 : cents(nonresident ? gross * schedule.nonresident_rate : liability);
	const difference = cents(due - tax - priorTax);
	return {
		social,
		basic,
		bonus,
		exempt,
		other,
		exemptBasic,
		gross,
		free,
		taxable,
		prior,
		tax,
		priorTax,
		due,
		difference
	};
};
/** What keeps a year's forms from being made, line by line: the server's word, stored with the figures. */
export const issues = (r: Review, x: Extras, unplaced: readonly string[]): readonly Problem[] => {
	const { tax, country: c } = r,
		problems: Problem[] = [];
	const employer = (line: string) => problems.push({ origin: null, text: line });
	const scheduled =
		c !== 'PH' || Option.isSome(Schema.decodeUnknownOption(TaxSchedule)(r.lookup.schedule));
	if (!scheduled) employer(NO_SCHEDULE);
	if (!tax.closing) employer('The final regular run is missing. This is a partial-year preview.');
	if (!tax.people.some((p) => included(c, p)))
		employer('No eligible paid employees for this year.');
	if (unplaced.length) employer('Map these items in Settings: ' + unplaced.join(', '));
	const id = employerId(r, x);
	if (!id || (c === 'ID' && !/^\d{16}$/.test(id)) || (c === 'MY' && !digits(id)))
		employer('Check the employer tax registration.');
	if (
		c === 'PH' &&
		(!/^\d{9}(\d{3})?$/.test(digits(id)) ||
			!/^\d{3}$/.test(x.company?.rdo ?? '') ||
			!/^\d{4}$/.test(x.company?.zip ?? ''))
	)
		employer('Check employer TIN, RDO and ZIP in Additional details.');
	if (c === 'MY' && (!tax.company.parameters.tax_officer_name || !tax.company.parameters.telephone))
		employer('Add the signing officer and company telephone.');
	if (['SG', 'JP'].includes(c) && tax.year !== '2026')
		employer('Update the official certificate for this reporting year.');
	const ids = new Set<string>();
	for (const p of tax.people) {
		if (!included(c, p)) continue;
		const v = facts(x, p),
			missing: string[] = [];
		const lacks = (...fields: readonly string[]) => fields.some((field) => !v[field]);
		const unsure = (field: string) => !['Y', 'N'].includes(v[field] ?? '');
		const n = c === 'ID' ? v['Employee TIN'] || tin(c, p) : tin(c, p);
		if (
			!p.number ||
			!p.name ||
			!/^[a-zA-Z0-9_-]+$/.test(p.number) ||
			tax.people.some((q) => p !== q && q.number.toUpperCase() === p.number.toUpperCase())
		)
			missing.push('employee details');
		if (
			!n ||
			ids.has(n) ||
			(c === 'SG' && !idTypeOf(n)) ||
			(c === 'PH' && !/^\d{9}(\d{3})?$/.test(digits(n)))
		)
			missing.push('missing or duplicate tax identifier');
		if (n) ids.add(n);
		if (c === 'SG') {
			if (p.name.length > 80 || text(at(p.employment, 'terms', 'job_title')).length > 30)
				missing.push('IR8A name or designation exceeds its field length');
			if (!p.profile.date_of_birth || !['MALE', 'FEMALE'].includes(text(p.profile.gender)))
				missing.push('birth date or gender');
			if (amount(p, 'bonus') && !v['Bonus date or Contractual']) missing.push('bonus type or date');
			if (amount(p, 'director_fees') && !v['Fee approval date']) missing.push('fee approval date');
			if (
				v.Shares &&
				(!['ESOP', 'ESOW'].includes(v['Share plan'] ?? '') ||
					lacks('Grant date', 'Exercise date', 'Issuer UEN', 'Issuer name') ||
					lacks('Exercise price', 'Market price') ||
					amount(p, 'shares') < 0)
			)
				missing.push('share plan details');
		}
		if (c === 'PH') {
			const former = lacks('Previous employer', 'Previous TIN', 'Previous address', 'Previous ZIP');
			if (scheduled) {
				const result = phFigures(r, p, v);
				if ((result.prior || result.priorTax) && former) missing.push('previous employer details');
				if (
					v['Substituted filing Y/N'] === 'Y' &&
					(result.difference !== 0 ||
						result.prior ||
						result.priorTax ||
						v['Secondary employer Y/N'] === 'Y')
				)
					missing.push('check substituted filing eligibility');
				if (tax.closing && result.difference !== 0)
					missing.push(
						'annual tax due less tax withheld = PHP ' +
							result.difference.toFixed(2) +
							'. Reconcile the final adjustment.'
					);
			}
			if (
				!/^\d{3}$/.test(v.RDO ?? '') ||
				!/^\d{4}$/.test(v.ZIP ?? '') ||
				unsure('Secondary employer Y/N') ||
				((Number(v['Prior taxable'] || 0) > 0 || Number(v['Prior tax'] || 0) > 0) &&
					(former || v['Substituted filing Y/N'] === 'Y')) ||
				Number(v['Exempt benefits'] || 0) > amount(p, 'allowances', 'benefits') ||
				Number(v['Exempt basic'] || 0) > amount(p, 'salary', 'social') ||
				unsure('Substituted filing Y/N') ||
				!p.profile.date_of_birth
			)
				missing.push('2316 RDO, ZIP, birth date, prior employer, exemptions or filing election');
		}
		if (c === 'MY') {
			if (
				digits(registration(p, 'PCB')).length > 11 ||
				p.name.length > 60 ||
				(!identityCard(p) && passport(p).replaceAll(/[^A-Z0-9]/g, '').length > 12)
			)
				missing.push('CP8D name or identifier exceeds its field length');
			if (!identityCard(p) && !passport(p)) missing.push('IC or passport');
			if (!marital(p) || !endsOn(p, 60)) missing.push('marital status or end date');
			if (amount(p, 'D1') && !digits(registration(p, 'PCB'))) missing.push('PCB registration');
			if ((v.Benefits && lacks('Benefit description')) || (v.Accommodation && lacks('Address')))
				missing.push('benefit details');
		}
		if (
			c === 'ID' &&
			(!/^\d{16}$/.test(n) ||
				!/^\d{22}$/.test(v.TKU ?? '') ||
				!v.TKU?.startsWith(id) ||
				!/^(TK|K)\/[0-3]$/.test(v.PTKP ?? '') ||
				!['Resident', 'Foreign'].includes(v['Resident or Foreign'] ?? '') ||
				(v['Resident or Foreign'] === 'Foreign' && lacks('Passport')) ||
				(v['Gross up Y/N'] === 'Y' && Number(v['Tax allowance'] || 0) !== 0) ||
				(v['Gross up Y/N'] === 'N' && amount(p, 'tax_support') > 0 && lacks('Tax allowance')) ||
				!v['Withholding date']?.startsWith(tax.year + '-') ||
				unsure('Gross up Y/N') ||
				unsure('Second employer Y/N') ||
				!text(at(p.employment, 'terms', 'job_title')))
		)
			missing.push('BPA1 tax details');
		if (c === 'JP' && lacks('Adjusted salary', 'Total deductions'))
			missing.push('year-end adjustment and total deductions');
		if (c === 'VN' && unsure('Authorised Y/N')) missing.push('employee authorisation');
		if (c === 'TW' && lacks('Income code')) missing.push('income code');
		if (c === 'TH' && !/^\d{13}$/.test(v['Thai tax ID'] || n)) missing.push('Thai tax ID');
		if (p.items.some((i) => i.box === 'review' && i.months.some(Boolean)))
			missing.push('classify additional items in Settings');
		if (missing.length)
			problems.push({ origin: p.origin, text: `${p.number} · ${p.name} — ${missing.join(', ')}` });
	}
	return problems;
};
