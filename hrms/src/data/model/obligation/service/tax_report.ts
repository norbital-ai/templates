import ExcelJSBrowser from 'exceljs/dist/exceljs.bare.min.js';
import {
	styleDetailSheet,
	type XlsxWorkbook
} from '../../payroll_run/service/exports/xlsx_sheet.js';
import type { TaxYear } from './tax_people.js';
import { boxTotal, cents, LEFT_OUT } from './tax_return.js';

const HEADER = 'FFE7E6E6';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The boxes of IR8A in the form's order, as it names them; a box not named here shows as the law's data writes it. */
const BOX_NAMES: Readonly<Record<string, string>> = {
	salary: 'a) Gross salary',
	bonus: 'b) Bonus',
	director_fees: "c) Director's fees",
	allowances: 'd1) Allowances',
	commission: 'd2) Commission',
	lump_sum: 'd3(a) Notice pay, gratuity',
	loss_of_office: 'd3(b) Loss of office',
	cpf: 'Employee CPF',
	donations: 'Donations',
	mosque_fund: 'Mosque Building Fund'
};
const itemsForSG = (tax: TaxYear) =>
	tax.people.some((p) => p.items.some((i) => i.box === 'cpf' || i.box === 'mosque_fund'));
const ORDER = Object.keys(BOX_NAMES);

/**
 * Where every figure of a form comes from: each person's boxes in the form's order, each box's pay items by month and
 * then its total. What the form leaves out comes last.
 */
export const reportOf = (tax: TaxYear): XlsxWorkbook => {
	const workbook = new ExcelJSBrowser.Workbook();
	const sheet = workbook.addWorksheet(tax.year, {
		views: [{ state: 'frozen', ySplit: 1, xSplit: 2 }]
	});
	sheet.columns = [
		{ header: 'Employee no.', width: 14 },
		{ header: 'Name', width: 34 },
		{ header: 'Box', width: 26 },
		{ header: 'Pay item', width: 34 },
		...MONTHS.map((header) => ({ header, width: 11 })),
		{ header: 'Total', width: 13 }
	];
	const sg = itemsForSG(tax);
	for (const person of tax.people) {
		const boxes = [...new Set(person.items.map((item) => item.box))].toSorted(
			(a, b) =>
				Number(a === LEFT_OUT) - Number(b === LEFT_OUT) ||
				ORDER.indexOf(a) - ORDER.indexOf(b) ||
				a.localeCompare(b)
		);
		for (const box of boxes) {
			const name =
				box === LEFT_OUT
					? 'Not on the form'
					: sg
						? (BOX_NAMES[box] ?? box)
						: box.replaceAll('_', ' ');
			for (const item of person.items.filter((one) => one.box === box))
				sheet.addRow([
					person.number,
					person.name,
					name,
					item.label,
					...item.months.map((value) => value || null),
					cents(item.months.reduce((all, value) => all + value, 0))
				]);
			if (box !== LEFT_OUT)
				sheet.addRow([
					person.number,
					person.name,
					name,
					'Total',
					...MONTHS.map(() => null),
					boxTotal(person.items, box)
				]).font = { bold: true };
		}
	}
	for (let column = 5; column <= 17; column++) sheet.getColumn(column).numFmt = '#,##0.00';
	styleDetailSheet(sheet, 17, 20, HEADER);
	return workbook;
};
