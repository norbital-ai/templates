import { PDFDocument, StandardFonts } from 'pdf-lib';
import type { JsonObject } from '../../../../lib/foundation.js';
import {
	children,
	digits,
	grossOf,
	identityCard,
	lhdnDay,
	passport,
	registration,
	takenOf
} from './lhdn.js';
import { at, text, type TaxCompany, type TaxPerson } from './tax_people.js';
import { boxTotal, cents } from './tax_return.js';

/** LHDN's blank Form EA (C.P.8A, Pin. 2024): `assets/tax-forms/SOURCE.md`. */
export const EA_TEMPLATE = 'tax-forms/form-ea.pdf';

const MONEY = new Intl.NumberFormat('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (value: number) => MONEY.format(cents(value));

/** One answer on the form: where its dotted line starts and ends, and how far down the page it is, in points. */
type Answer = readonly [value: string, from: number, to: number, down: number, align?: 'right'];

const LEFT_COLUMN = [143, 293] as const;
const RIGHT_COLUMN = [434, 556] as const;
const OFFICER = [332, 554] as const;

/** What one person's Form EA says, where it says it. An answer HRMS does not hold stays empty. */
export const eaAnswers = (
	person: TaxPerson,
	form: {
		readonly serial: number;
		readonly year: string;
		readonly company: TaxCompany;
		readonly child_reliefs: JsonObject;
		readonly issued: string;
	}
): readonly Answer[] => {
	const { company } = form;
	const child = children(person, form.child_reliefs);
	const amount = (value: number, down: number): Answer => [money(value), 488, 553, down, 'right'];
	const box = (name: string, down: number) => amount(boxTotal(person.items, name), down);
	const taken = (name: string, down: number) => amount(takenOf(person, name), down);
	const labels = (name: string) =>
		[...new Set(person.items.filter((item) => item.box === name).map((item) => item.label))].join(
			', '
		);
	return [
		[String(form.serial), 106, 175, 60.4],
		[digits(company.parameters.lhdn_employer_number), 106, 175, 74.5],
		[form.year, 361, 382, 75.1],
		[registration(person, 'PCB'), 417, 556, 61],
		[person.name, 279, 556, 121.6],
		[text(at(person.employment, 'terms', 'job_title')), ...LEFT_COLUMN, 135.2],
		[person.number, ...RIGHT_COLUMN, 135.2],
		[identityCard(person), ...LEFT_COLUMN, 149.4],
		[passport(person), ...RIGHT_COLUMN, 149.4],
		[registration(person, 'EPF') || registration(person, 'EPF_NON_CITIZEN'), ...LEFT_COLUMN, 163.7],
		[registration(person, 'SOCSO'), ...RIGHT_COLUMN, 163.7],
		[String(child.count), 176, 283, 189.5],
		[lhdnDay(person.joined), ...RIGHT_COLUMN, 192],
		[lhdnDay(person.left), ...RIGHT_COLUMN, 206.3],
		box('B1a', 256.1),
		box('B1b', 270.3),
		[labels('B1c'), 387, 475, 284.4],
		box('B1c', 284.4),
		box('B1d', 298.7),
		box('B1e', 312.9),
		amount(0, 327),
		[labels('B2'), 173, 292, 355.5],
		box('B2', 369.6),
		[labels('B3'), 180, 450, 383.9],
		[labels('B4'), 278, 450, 398.1],
		box('B3', 383.9),
		box('B4', 398.1),
		amount(0, 412.3),
		box('B6', 426.5),
		amount(0, 465.1),
		amount(0, 479.3),
		amount(grossOf(person), 494.5),
		taken('D1', 533.6),
		taken('D2', 546.8),
		taken('D3', 560),
		box('D4', 573.2),
		[money(boxTotal(person.items, 'D5a')), 357, 478, 599.6, 'right'],
		[money(boxTotal(person.items, 'D5b')), 357, 478, 612.8, 'right'],
		amount(child.relief, 626),
		['Kumpulan Wang Simpanan Pekerja', 173, 556, 663.7],
		taken('E1', 676.9),
		taken('E2', 690),
		box('F', 714.4),
		[text(company.parameters.tax_officer_name), ...OFFICER, 751.1],
		[text(company.parameters.tax_officer_designation), ...OFFICER, 764.3],
		[company.name, ...OFFICER, 777.5],
		[company.address, ...OFFICER, 790.7],
		[text(company.parameters.telephone), ...OFFICER, 803.9],
		[lhdnDay(form.issued), 68, 180, 803.9]
	];
};

/** What the form's typeface can print: a letter it lacks loses its accent. */
const printable = (value: string) =>
	value
		.normalize('NFKD')
		.replaceAll(/\p{M}/gu, '')
		.replaceAll(/[^\x20-\x7e]/g, ' ')
		.trim();

/** One person's Form EA: LHDN's own page with the answers on its lines, each made small enough for its line. */
export const fillEa = async (
	template: Uint8Array,
	answers: readonly Answer[]
): Promise<Uint8Array> => {
	const document = await PDFDocument.load(template);
	const font = await document.embedFont(StandardFonts.Helvetica);
	const page = document.getPage(0);
	const height = page.getHeight();
	for (const [value, from, to, down, align] of answers) {
		const line = printable(value);
		if (line === '') continue;
		const natural = font.widthOfTextAtSize(line, 8);
		const size = Math.min(8, (8 * (to - from)) / natural);
		const width = font.widthOfTextAtSize(line, size);
		page.drawText(line, {
			x: align === 'right' ? to - width : from,
			y: height - down + 3.4,
			size,
			font
		});
	}
	return document.save();
};
