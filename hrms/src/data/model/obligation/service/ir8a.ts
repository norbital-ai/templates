import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { at, text, type TaxPerson } from './tax_people.js';
import { boxTotal, cents } from './tax_return.js';

/** IRAS's IR8A import template, as published on myTax Portal (`assets/tax-forms/SOURCE.md`). */
export const IR8A_TEMPLATE = 'tax-forms/ir8a-import-template.xlsx';
/** The people one file takes. */
export const IR8A_PEOPLE = 200;

/**
 * IR8A's boxes in the form's order, the first `IR8A_INCOME` of them income and the rest taken from pay: what the
 * detailed report calls each, its column of the import file, and how far down the printed form its line is.
 */
export const IR8A_BOXES = [
	['salary', 'a) Gross salary', 'O', 278],
	['bonus', 'b) Bonus', 'P', 304],
	['director_fees', "c) Director's fees", 'R', 323],
	['allowances', 'd1) Allowances', 'U', 357],
	['commission', 'd2) Commission', 'V', 372],
	['lump_sum', 'd3(a) Notice pay, gratuity', 'X', 402],
	['loss_of_office', 'd3(b) Loss of office', 'Z', null],
	['cpf', 'Employee CPF', 'AO', 856],
	['donations', 'Donations', 'AP', 904],
	['mosque_fund', 'Mosque Building Fund', 'AQ', 919]
] as const;
export const IR8A_INCOME = 7;

const SHEET = 'xl/worksheets/sheet2.xml';
const STRINGS = 'xl/sharedStrings.xml';
const FIRST_ROW = 6;

/** The kind of number IRAS files a person under, read from the number itself: an NRIC or a FIN. */
export const idTypeOf = (number: string): 'NRIC' | 'FIN' | null =>
	/^[ST]\d{7}[A-Z]$/.test(number) ? 'NRIC' : /^[FGM]\d{7}[A-Z]$/.test(number) ? 'FIN' : null;

/** A Singapore address as the form asks for it: its lines without the postal code, and the code alone. */
export const localAddress = (
	address: string
): { readonly details: string; readonly postal: string } | null => {
	const found = /,?\s*(?:singapore|s)?\s*\(?\b(\d{6})\b\)?/i.exec(address);
	if (found?.[1] === undefined) return null;
	const details = address
		.replace(found[0], '')
		.replaceAll(/\s*\n\s*/g, ', ')
		.replace(/[\s,]+$/, '')
		.trim();
	return details === '' ? null : { details: details.slice(0, 90), postal: found[1] };
};

/** A day as a spreadsheet counts one. */
const serialOf = (day: string | null | undefined): number | null =>
	day ? Date.parse(`${day.slice(0, 10)}T00:00:00Z`) / 86_400_000 + 25_569 : null;

type Cell = string | number;

/** A person's row of the form, by column. Income is cut to the dollar and a deduction rounded up to it, on the year's sum. */
export const ir8aRow = (
	person: TaxPerson,
	record: number,
	extra: Record<string, string> = {}
): Readonly<Record<string, Cell>> => {
	const income = (box: string) => Math.floor(cents(boxTotal(person.items, box)));
	const deduction = (box: string) => Math.ceil(cents(0 - boxTotal(person.items, box)));
	const id = text(person.profile.identity_number).toUpperCase();
	const address = localAddress(text(person.profile.address));
	const gender = person.profile.gender;
	const bonus = extra['Bonus date or Contractual'];
	const cells: Readonly<Record<string, Cell | null>> = {
		A: record,
		B: idTypeOf(id),
		C: id,
		D: person.name.slice(0, 80),
		E: gender === 'MALE' ? 'Male' : gender === 'FEMALE' ? 'Female' : null,
		F: serialOf(text(person.profile.date_of_birth)),
		G: text(at(person.employment, 'terms', 'job_title')).slice(0, 30),
		H: address === null ? null : 'Local Address',
		I: address?.details ?? null,
		J: address?.postal ?? null,
		L: serialOf(person.joined),
		M: serialOf(person.left),
		...Object.fromEntries(
			IR8A_BOXES.map(([box, , column], at) => [
				column,
				at < IR8A_INCOME ? income(box) : deduction(box)
			])
		),
		Q: bonus === 'Contractual' ? null : serialOf(bonus),
		S: serialOf(extra['Fee approval date']),
		AK:
			at(person.employment, 'terms', 'employer_bears_income_tax') === true
				? 'Yes, tax is FULLY borne by employer.'
				: 'No, tax is NOT borne by employer.'
	};
	return Object.fromEntries(
		Object.entries(cells).flatMap(([column, value]): [string, Cell][] =>
			// a salary of nothing is said; any other box with nothing in it stays empty
			value === null || value === '' || (value === 0 && column !== 'O') ? [] : [[column, value]]
		)
	);
};

export const escaped = (value: string) =>
	value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/**
 * IRAS's template with these people's rows in it. The file is locked, styled and checked by IRAS, and a spreadsheet
 * library that rewrites it loses its drop-down lists: the rows go into the sheet as it stands.
 */
export const fillIr8a = (
	template: Uint8Array,
	people: readonly TaxPerson[],
	extra: Record<string, Record<string, string>> = {}
): Uint8Array => {
	const files = unzipSync(template);
	const part = (name: string) => {
		const bytes = files[name];
		if (bytes === undefined) throw new Error(`The IR8A template has no ${name}.`);
		return strFromU8(bytes);
	};
	const strings = part(STRINGS);
	const held = strings.match(/<si>/g)?.length ?? 0;
	const added: string[] = [];
	const values = new Map<string, Cell>(
		people.flatMap((person, index) =>
			Object.entries(ir8aRow(person, index + 1, extra[person.id])).map(
				([column, value]) => [`${column}${FIRST_ROW + index}`, value] as const
			)
		)
	);
	const sheet = part(SHEET).replace(
		/<c r="([A-Z]+\d+)"((?: s="\d+")?)\/>/g,
		(cell, ref: string, style: string) => {
			const value = values.get(ref);
			if (value === undefined) return cell;
			values.delete(ref);
			if (typeof value === 'number') return `<c r="${ref}"${style}><v>${value}</v></c>`;
			added.push(`<si><t xml:space="preserve">${escaped(value)}</t></si>`);
			return `<c r="${ref}"${style} t="s"><v>${held + added.length - 1}</v></c>`;
		}
	);
	if (values.size > 0) throw new Error('The IR8A template does not have the expected rows.');
	return zipSync({
		...files,
		[SHEET]: strToU8(sheet),
		[STRINGS]: strToU8(
			strings
				.replace(/ (?:unique)?[cC]ount="\d+"/g, '')
				.replace('</sst>', () => `${added.join('')}</sst>`)
		)
	});
};
