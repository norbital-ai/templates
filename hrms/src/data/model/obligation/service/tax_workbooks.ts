import ExcelJSBrowser from 'exceljs/dist/exceljs.bare.min.js';
import { numberOf } from '../../../../lib/foundation.js';
import {
	styleDetailSheet,
	uniqueSheetName,
	type XlsxWorkbook
} from '../../payroll_run/service/exports/xlsx_sheet.js';
import {
	digits,
	grossOf,
	identityCard,
	lhdnDay,
	marital,
	passport,
	registration,
	spouse,
	takenOf
} from './lhdn.js';
import { at, text, type TaxCompany, type TaxPerson, type TaxYear } from './tax_people.js';
import { boxTotal, cents, LEFT_OUT, type BoxItem } from './tax_return.js';

const HEADER = 'FFE7E6E6';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** How each form names the boxes the law's data places items in; a box it does not name shows as written. */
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
	mosque_fund: 'Mosque Building Fund',
	[LEFT_OUT]: 'Not on the form'
};

/** Where every figure comes from: one line for each person's pay item, by month, under the box it counts in. */
export const workingsOf = (tax: TaxYear): XlsxWorkbook => {
	const workbook = new ExcelJSBrowser.Workbook();
	const sheet = workbook.addWorksheet(`Workings ${tax.year}`, {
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
	for (const person of tax.people) {
		const ordered = person.items.toSorted(
			(a, b) =>
				Number(a.box === LEFT_OUT) - Number(b.box === LEFT_OUT) || a.box.localeCompare(b.box)
		);
		for (const item of ordered)
			sheet.addRow([
				person.number,
				person.name,
				BOX_NAMES[item.box] ?? item.box,
				item.label,
				...item.months.map((value) => value || null),
				cents(item.months.reduce((all, value) => all + value, 0))
			]);
	}
	for (let column = 5; column <= 17; column++) sheet.getColumn(column).numFmt = '#,##0.00';
	styleDetailSheet(sheet, 17, 20, HEADER);
	return workbook;
};

type Section = readonly [
	title: string,
	rows: readonly (readonly [field: string, value: string | number])[]
];

const sheetOf = (title: string, name: string, sections: readonly Section[]): XlsxWorkbook => {
	const workbook = new ExcelJSBrowser.Workbook();
	const sheet = workbook.addWorksheet(uniqueSheetName(`${title} ${name}`, new Set()));
	sheet.columns = [{ width: 46 }, { width: 60 }];
	for (const [heading, rows] of sections) {
		const row = sheet.addRow([heading]);
		row.font = { bold: true };
		row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER } };
		for (const [field, value] of rows) {
			const added = sheet.addRow([field, value]);
			added.getCell(1).alignment = { vertical: 'top', wrapText: true };
			added.getCell(2).alignment = { vertical: 'top', horizontal: 'left', wrapText: true };
			if (typeof value === 'number') added.getCell(2).numFmt = '#,##0.00';
		}
		sheet.addRow([]);
	}
	return workbook;
};

const employer = (company: TaxCompany): Section => [
	'Employer',
	[
		['Name', company.name],
		['Address', company.address],
		['E number', digits(company.parameters.lhdn_employer_number)],
		['Telephone', text(company.parameters.telephone)]
	]
];

const yesNo = (value: unknown): string => (value === true ? 'Yes' : 'No');

/** What CP22 asks of a new employee, in its order: HR copies it into e-CP22. An answer left empty is one HRMS does not hold. */
export const cp22Sheet = (person: TaxPerson, company: TaxCompany): XlsxWorkbook => {
	const terms = (name: string) => at(person.employment, 'terms', name);
	const allowances = terms('allowances');
	const allowance = Object.values(
		typeof allowances === 'object' && allowances !== null ? allowances : {}
	).reduce<number>((all, row) => all + (numberOf(at(row, 'amount')) ?? 0), 0);
	const rate =
		at(terms('rate'), 'unit') === 'MONTHLY' ? (numberOf(at(terms('rate'), 'amount')) ?? 0) : 0;
	const contract = text(at(person.employment, 'signed_contract_period', 'to'));
	return sheetOf('CP22', person.name, [
		employer(company),
		[
			'A. Employee',
			[
				['Full name', person.name],
				['Income tax no.', registration(person, 'PCB')],
				['Identity card no.', identityCard(person)],
				['Passport no.', passport(person)],
				['Citizenship', text(at(person.employment, 'payroll', 'nationality'))],
				['Gender', text(person.profile.gender)],
				['Date of birth', lhdnDay(text(person.profile.date_of_birth))],
				['Marital status', text(marital(person))],
				['Phone', text(person.profile.phone)],
				['Email', text(person.profile.email)],
				['Home address', text(person.profile.address)],
				['Starting date', lhdnDay(text(at(person.employment, 'effective_range', 'from')))],
				['Designation', text(terms('job_title'))],
				['Nature of employment', text(person.employment.engagement)],
				['Contract ends', lhdnDay(contract)]
			]
		],
		['B. Spouse', [['Name', text(spouse(person)?.name)]]],
		[
			'C. Monthly pay (RM)',
			[
				['Salary, fees, wages and overtime', rate],
				['Cash allowances', allowance],
				['Total', cents(rate + allowance)]
			]
		],
		[
			'D. Previous employer',
			[
				['Name', ''],
				['Address', '']
			]
		]
	]);
};

/** What CP21 asks of someone leaving Malaysia, in its order: HR copies it into e-SPC. */
export const cp21Sheet = (
	person: TaxPerson,
	company: TaxCompany,
	year: string,
	leaving: string
): XlsxWorkbook => {
	const start = person.joined ?? `${year}-01-01`;
	const period = `${lhdnDay(start)} to ${lhdnDay(person.left ?? leaving)}`;
	const leave = (item: BoxItem) => item.source === 'leave_catalog_entry' && item.box === 'B1a';
	const paid = cents(
		person.items
			.filter(leave)
			.flatMap((item) => item.months)
			.filter((amount) => amount > 0)
			.reduce((all, amount) => all + amount, 0)
	);
	return sheetOf('CP21', person.name, [
		employer(company),
		[
			'A. Employee',
			[
				['Full name', person.name],
				[
					'Starting date',
					lhdnDay(
						text(person.employment.service_started_on) ||
							text(at(person.employment, 'effective_range', 'from'))
					)
				],
				['Expected departure', lhdnDay(leaving)],
				['Identity card no.', identityCard(person)],
				['Passport no.', passport(person)],
				['Income tax no.', registration(person, 'PCB')],
				['Citizenship', text(at(person.employment, 'payroll', 'nationality'))],
				['Date of birth', lhdnDay(text(person.profile.date_of_birth))],
				['Place of birth', text(person.profile.birth_city)],
				['Nature of employment', text(at(person.employment, 'terms', 'job_title'))],
				['Phone', text(person.profile.phone)],
				['Email', text(person.profile.email)],
				['Home address', text(person.profile.address)],
				['Reason for leaving', ''],
				['Address outside Malaysia', ''],
				['Expected return', ''],
				[
					'Tax borne by the employer',
					yesNo(at(person.employment, 'terms', 'employer_bears_income_tax'))
				]
			]
		],
		[
			`B. Pay this year (RM), ${period}`,
			[
				['Salary, fees, wages and overtime', cents(boxTotal(person.items, 'B1a') - paid)],
				['Leave pay', paid],
				['Commission and bonus', boxTotal(person.items, 'B1b')],
				['Cash allowances', boxTotal(person.items, 'B1c')],
				['Arrears of earlier years', boxTotal(person.items, 'B2')],
				['Compensation for loss of employment', boxTotal(person.items, 'B6')],
				['Total', cents(grossOf(person))]
			]
		],
		[
			'C. Deductions this year (RM)',
			[
				['Monthly tax deductions (PCB)', takenOf(person, 'D1')],
				['Zakat', takenOf(person, 'D3')],
				['EPF', takenOf(person, 'E1')]
			]
		]
	]);
};
