import type { JsonObject } from '../../../../lib/foundation.js';
import type { Line } from './annual_documents.js';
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

const MONEY = new Intl.NumberFormat('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (value: number) => MONEY.format(cents(value));

/** One answer on the form: where its dotted line starts and ends, and how far down the page it is, in points. */
type Answer = readonly [value: string, from: number, to: number, down: number, align?: 'right'];

const LEFT_COLUMN = [143, 293] as const;
const RIGHT_COLUMN = [434, 556] as const;
const OFFICER = [332, 554] as const;

/**
 * What one person's Form EA says, where it says it on LHDN's blank page (C.P.8A, Pin. 2024, `tax-forms/form-ea.pdf`:
 * `assets/tax-forms/SOURCE.md`), in the page's points. An answer HRMS does not hold stays empty.
 */
export const eaAnswers = (
	person: TaxPerson,
	form: {
		readonly serial: number;
		readonly year: string;
		readonly company: TaxCompany;
		readonly child_reliefs: JsonObject;
		readonly issued: string;
	}
): readonly Line[] => {
	const { company } = form;
	const child = children(person, form.child_reliefs);
	const amount = (value: number, down: number): Answer => [money(value), 488, 553, down, 'right'];
	const box = (name: string, down: number) => amount(boxTotal(person.items, name), down);
	const taken = (name: string, down: number) => amount(takenOf(person, name), down);
	const labels = (name: string) =>
		[...new Set(person.items.filter((item) => item.box === name).map((item) => item.label))].join(
			', '
		);
	const answers: readonly Answer[] = [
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
	// each sits 3.4 points above its dotted line, as wide as the line runs
	return answers.map(([value, from, to, down, align]) => [
		from,
		down - 3.4,
		to - from,
		value,
		align === 'right'
	]);
};
