import { Effect, Schema, Option } from 'effect';
import type { Id } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { stableJson, type JsonObject } from '../../../../lib/foundation.js';
import type { Law } from '../../jurisdiction/service/law.js';
import { taxYear, at, text, type TaxPerson, type TaxYear } from './tax_people.js';
import { boxTotal, cents, FormRules } from './tax_return.js';
import { idTypeOf } from './ir8a.js';
import { digits, identityCard, passport, marital, registration, grossOf } from './lhdn.js';
import { endsOn } from './cp8d.js';

export const formOf = (duty: JsonObject | null) => text(at(duty?.lookup, 'form')) || null;
export const filingDuties = (law: Law, key: string, due: string) => {
	const parts = key.split(':');
	return law.rows.registered_effect
		.flatMap((row) => {
			const code = text(row.code),
				i = parts.indexOf(code),
				form = formOf(row);
			if (i < 0 || !form) return [];
			return [
				{
					code,
					form,
					due: parts[0] === 'ANNUAL' ? (parts[i + 1] ?? due) : due,
					description: text(row.description)
				}
			];
		})
		.sort((a, b) => a.due.localeCompare(b.due));
};
export const yearOf = (key: string, due: string) =>
	/^ANNUAL:(\d{4}):/.exec(key)?.[1] ?? String(Number(due.slice(0, 4)) - 1);
const TaxSchedule = Schema.Struct({
	annual_bonus_and_other_benefits: Schema.Number,
	annual_tax: Schema.Array(
		Schema.Struct({ up_to: Schema.NullOr(Schema.Number), rate: Schema.Number })
	),
	nonresident_rate: Schema.Number
});
export const phSchedule = (law: Law) =>
	Schema.decodeUnknownSync(TaxSchedule)(
		law.rows.statutory_contribution_catalog.find((k) => k.code === 'WTAX')?.lookup
	);
export type Review = {
	schedule?: typeof TaxSchedule.Type;
	tax: TaxYear;
	country: string;
	entity: Id<'entity'>;
	partner?: Id<'entity'>;
	restricted: boolean;
	secondary: boolean;
};
const combine = (a: TaxYear, b: TaxYear): TaxYear => {
	const map = new Map(a.people.map((p) => [p.id, p]));
	for (const p of b.people) {
		const other = map.get(p.id);
		if (other) {
			const [earlier, later] = [other, p].sort((x, y) =>
				(x.joined ?? '').localeCompare(y.joined ?? '')
			);
			if (!earlier || !later || !earlier.left || !later.joined || earlier.left >= later.joined)
				throw new Error(
					'Overlapping employee records across payroll groups. Review the employment dates.'
				);
			map.set(p.id, {
				...later,
				joined: earlier.joined,
				items: [...earlier.items, ...later.items]
			});
		} else map.set(p.id, p);
	}
	return {
		...a,
		people: [...map.values()].sort((x, y) => x.number.localeCompare(y.number)),
		unplaced: [...a.unplaced, ...b.unplaced],
		closing: a.closing === true && b.closing === true,
		periods: [...new Set([...(a.periods ?? []), ...(b.periods ?? [])])].sort(),
		slips: (a.slips ?? 0) + (b.slips ?? 0)
	};
};
export const readAnnual = (
	ctx: Pick<PageContext, 'query'>,
	law: Law,
	entity: Id<'entity'>,
	year: string
) =>
	Effect.gen(function* () {
		const rules = Schema.decodeUnknownOption(FormRules)(
			law.rows.registered_effect.find((row) => formOf(row) && at(row.lookup, 'boxes') != null)
				?.lookup
		);
		if (Option.isNone(rules))
			return yield* Effect.fail(new Error('Annual form mapping is missing in Settings.'));
		const tax = yield* taxYear(ctx.query, entity, rules.value, year);
		const base: Review = {
			...(law.code === 'PH' ? { schedule: phSchedule(law) } : {}),
			tax,
			country: law.code,
			entity,
			restricted: false,
			secondary: false
		};
		const pair = text(tax.company.parameters.annual_filing_partner);
		if (!pair) return base;
		const companies = (yield* ctx.query({
			entity: {
				where: { or: [{ id: { eq: entity } }, { code: { eq: pair } }] },
				fields: ['code', 'confidential', 'settings_code'],
				limit: 2
			}
		})).entity.rows;
		const home = companies.find((c) => c.id === entity),
			peer = companies.find((c) => c.code === pair);
		if (
			!peer ||
			!home ||
			peer.settings_code !== home.settings_code ||
			peer.confidential === home.confidential
		)
			return { ...base, restricted: true };
		const other = yield* taxYear(ctx.query, peer.id, rules.value, year);
		if (text(other.company.parameters.annual_filing_partner) !== home.code)
			return { ...base, restricted: true };
		if (home.confidential) return { ...base, secondary: true };
		return {
			...base,
			partner: peer.id,
			tax: yield* Effect.try({ try: () => combine(tax, other), catch: (c) => new Error(String(c)) })
		};
	});
export const amount = (p: TaxPerson, ...boxes: string[]) =>
	cents(boxes.reduce((s, b) => s + boxTotal(p.items, b), 0));
export const pay = (c: string, p: TaxPerson) =>
	c === 'MY'
		? cents(grossOf(p) + amount(p, 'F'))
		: amount(
				p,
				'salary',
				'allowances',
				'overtime',
				'bonus',
				'commission',
				'lump_sum',
				'director_fees',
				'loss_of_office',
				'benefits',
				'commute',
				'shares'
			);
export const withheld = (c: string, p: TaxPerson) =>
	-amount(p, ...(c === 'MY' ? ['D1', 'D2'] : ['withholding', 'bonus_tax', 'separate_tax']));
export const cleared = (p: TaxPerson) =>
	!!text(at(p.employment, 'statutory_parameters', 'ir21_departure_clearance_on'));
export const included = (country: string, p: TaxPerson) =>
	country === 'SG'
		? !cleared(p)
		: p.employment.engagement !== 'PAYEE' &&
			!(country === 'ID' && p.left && p.left.slice(5) !== '12-31');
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
export const fiscalFields: Record<string, string[]> = {
	SG: [
		'Bonus date or Contractual',
		'Fee approval date',
		'Insurance',
		'Car benefit',
		'Other benefit',
		'Share plan',
		'Grant date',
		'Exercise date',
		'Exercise price',
		'Market price',
		'Shares',
		'Issuer UEN',
		'Issuer name'
	],
	MY: [
		'Tax borne',
		'ESOS',
		'Benefits',
		'Benefit description',
		'Accommodation',
		'Address',
		'TP1 relief',
		'TP1 zakat',
		'Payroll medical insurance',
		'Approved donations'
	],
	PH: [
		'Exempt basic',
		'Exempt benefits',
		'Prior taxable',
		'Prior tax',
		'RDO',
		'ZIP',
		'Substituted filing Y/N',
		'Secondary employer Y/N',
		'Previous TIN',
		'Previous employer',
		'Previous address',
		'Previous ZIP'
	],
	ID: [
		'Employee TIN',
		'PTKP',
		'Resident or Foreign',
		'Passport',
		'Gross up Y/N',
		'Tax allowance',
		'Other taxable pay',
		'Insurance',
		'Zakat',
		'TKU',
		'Withholding date',
		'Prior slip',
		'Second employer Y/N'
	],
	JP: ['Adjusted salary', 'Total deductions'],
	TH: ['Thai tax ID'],
	VN: ['Authorised Y/N', 'Relief'],
	TW: ['Income code'],
	CN: ['Special deductions']
};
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
export const digest = async (r: Review, x: Extras) => {
	const data = stableJson({
		country: r.country,
		schedule: r.schedule ?? null,
		year: r.tax.year,
		company: r.tax.company,
		people: r.tax.people.map((p) => [
			p.id,
			p.number,
			p.name,
			p.joined,
			p.left,
			p.profile.identity_number ?? null,
			p.profile.address,
			p.profile.date_of_birth,
			p.profile.gender,
			p.employment.terms ?? null,
			p.employment.statutory_parameters ?? null,
			p.employment.payroll ?? null,
			p.employment.engagement ?? null,
			p.employment.signed_contract_period ?? null,
			p.origin ?? null,
			p.dependants,
			p.items
		]),
		x
	});
	return Array.from(
		new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data))),
		(n) => n.toString(16).padStart(2, '0')
	).join('');
};
export const phFigures = (r: Review, p: TaxPerson, v: Record<string, string>) => {
	const schedule = r.schedule;
	if (!schedule) throw new Error('Check the year-end withholding table in Settings.');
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
	const sameYear = String(at(params, 'previous_employer_year') ?? r.tax.year) === r.tax.year;
	const priorValue = (key: string) => (sameYear ? Number(at(params, key) ?? 0) : 0);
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
export const issues = (r: Review, x: Extras) => {
	const { tax, country: c } = r,
		problems: string[] = [];
	if (r.restricted || r.secondary)
		problems.push(
			'The combined filing requires both payroll groups. Open the main employer with access to both.'
		);
	if (!tax.closing)
		problems.push('The final regular run is missing. This is a partial-year preview.');
	if (!tax.people.some((p) => included(c, p)))
		problems.push('No eligible paid employees for this year.');
	if (tax.unplaced.length) problems.push('Map these items in Settings: ' + tax.unplaced.join(', '));
	const id = employerId(r, x);
	if (!id || (c === 'ID' && !/^\d{16}$/.test(id)) || (c === 'MY' && !digits(id)))
		problems.push('Check the employer tax registration.');
	if (
		c === 'PH' &&
		(!/^\d{9}(\d{3})?$/.test(digits(id)) ||
			!/^\d{3}$/.test(x.company?.rdo ?? '') ||
			!/^\d{4}$/.test(x.company?.zip ?? ''))
	)
		problems.push('Check employer TIN, RDO and ZIP in Additional details.');
	if (c === 'MY' && (!tax.company.parameters.tax_officer_name || !tax.company.parameters.telephone))
		problems.push('Add the signing officer and company telephone.');
	if (['SG', 'JP'].includes(c) && tax.year !== '2026')
		problems.push('Update the official certificate for this reporting year.');
	const ids = new Set<string>();
	for (const p of tax.people) {
		if (!included(c, p)) continue;
		const v = facts(x, p),
			missing: string[] = [];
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
					!v['Grant date'] ||
					!v['Exercise date'] ||
					!v['Issuer UEN'] ||
					!v['Issuer name'] ||
					!v['Exercise price'] ||
					!v['Market price'] ||
					amount(p, 'shares') < 0)
			)
				missing.push('share plan details');
		}
		if (c === 'PH') {
			const result = phFigures(r, p, v);
			if (
				(result.prior || result.priorTax) &&
				(!v['Previous employer'] ||
					!v['Previous TIN'] ||
					!v['Previous address'] ||
					!v['Previous ZIP'])
			)
				missing.push('previous employer details');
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
			if ((v.Benefits && !v['Benefit description']) || (v.Accommodation && !v.Address))
				missing.push('benefit details');
		}
		if (
			c === 'PH' &&
			(!/^\d{3}$/.test(v.RDO ?? '') ||
				!/^\d{4}$/.test(v.ZIP ?? '') ||
				!['Y', 'N'].includes(v['Secondary employer Y/N'] ?? '') ||
				((Number(v['Prior taxable'] || 0) > 0 || Number(v['Prior tax'] || 0) > 0) &&
					(!v['Previous TIN'] ||
						!v['Previous employer'] ||
						!v['Previous address'] ||
						!v['Previous ZIP'] ||
						v['Substituted filing Y/N'] === 'Y')) ||
				Number(v['Exempt benefits'] || 0) > amount(p, 'allowances', 'benefits') ||
				Number(v['Exempt basic'] || 0) > amount(p, 'salary', 'social') ||
				!['Y', 'N'].includes(v['Substituted filing Y/N'] ?? '') ||
				!p.profile.date_of_birth)
		)
			missing.push('2316 RDO, ZIP, birth date, prior employer, exemptions or filing election');
		if (
			c === 'ID' &&
			(!/^\d{16}$/.test(n) ||
				!/^\d{22}$/.test(v.TKU ?? '') ||
				!v.TKU?.startsWith(id) ||
				!/^(TK|K)\/[0-3]$/.test(v.PTKP ?? '') ||
				!['Resident', 'Foreign'].includes(v['Resident or Foreign'] ?? '') ||
				(v['Resident or Foreign'] === 'Foreign' && !v.Passport) ||
				(v['Gross up Y/N'] === 'Y' && Number(v['Tax allowance'] || 0) !== 0) ||
				(v['Gross up Y/N'] === 'N' && amount(p, 'tax_support') > 0 && !v['Tax allowance']) ||
				!v['Withholding date']?.startsWith(tax.year + '-') ||
				!v['Withholding date'] ||
				!['Y', 'N'].includes(v['Gross up Y/N'] ?? '') ||
				!['Y', 'N'].includes(v['Second employer Y/N'] ?? '') ||
				!v['Resident or Foreign'] ||
				!text(at(p.employment, 'terms', 'job_title')))
		)
			missing.push('BPA1 tax details');
		if (c === 'JP' && (!v['Adjusted salary'] || !v['Total deductions']))
			missing.push('year-end adjustment and total deductions');
		if (c === 'VN' && !['Y', 'N'].includes(v['Authorised Y/N'] ?? ''))
			missing.push('employee authorisation');
		if (c === 'TW' && !v['Income code']) missing.push('income code');
		if (c === 'TH' && !/^\d{13}$/.test(v['Thai tax ID'] || n)) missing.push('Thai tax ID');
		if (p.items.some((i) => i.box === 'review' && i.months.some(Boolean)))
			missing.push('classify additional items in Settings');
		if (missing.length) problems.push(p.number + ' · ' + p.name + ' — ' + missing.join(', '));
	}
	return problems;
};
