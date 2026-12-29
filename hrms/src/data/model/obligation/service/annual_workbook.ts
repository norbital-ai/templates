import Excel from 'exceljs/dist/exceljs.bare.min.js';
import { isIsoDate } from '../../../../service/foundation/+service.js';
import {
	type XlsxWorkbook,
	styleDetailSheet
} from '../../payroll_run/service/exports/xlsx_sheet.js';
import {
	phFigures,
	type Review,
	type Extras,
	amount,
	employerId,
	facts,
	fiscalFields,
	included,
	pay,
	tin,
	withheld
} from './annual.js';
import { type TaxPerson, at, text } from './tax_schema.js';
import { cents } from './tax_return.js';
import { escaped } from './ir8a.js';
import { digits } from './lhdn.js';
import { reportOf } from './tax_report.js';

export const excelBytes = async (w: XlsxWorkbook) => new Uint8Array(await w.xlsx.writeBuffer());
function sheet(w: XlsxWorkbook, title: string, headers: string[], rows: (string | number)[][]) {
	const s = w.addWorksheet(title, { views: [{ state: 'frozen', ySplit: 1, xSplit: 2 }] });
	s.columns = headers.map((header, i) => ({
		header,
		width: i === 1 ? 32 : Math.max(17, Math.min(header.length + 3, 28))
	}));
	for (const row of rows) s.addRow(row);
	styleDetailSheet(s, headers.length, 33, 'FF19435C');
	s.getRow(1).eachCell((c) => {
		c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
	});
	for (let i = 2; i <= s.rowCount; i++)
		s.getRow(i).eachCell((cell) => {
			if (typeof cell.value === 'number') cell.numFmt = '#,##0.00;[Red](#,##0.00);-';
			if (i % 2 === 0)
				cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF0F6FA' } };
		});
	return s;
}
/** How to fill the workbook in: under every law, and under the law whose forms ask more. */
const HOW: Readonly<Record<string, Readonly<Record<string, string>>>> = {
	every: {
		Employer: 'Check registration on the Employer sheet. Use digits including leading zeros.',
		Employees:
			'Fill only applicable fields. Keep employee numbers and names unchanged. Enter 0 when a required amount is zero.',
		Dates:
			'Enter YYYY-MM-DD as text. Use Y or N for elections. Use values only, without spreadsheet formulas.',
		'Annual amounts':
			'Enter approved annual amounts outside payroll. Do not repeat amounts already included in the detailed report.'
	},
	SG: {
		Bonus:
			'Enter Contractual or the actual payment date. For multiple grants or payment dates, finish in the IRAS portal.',
		Benefits:
			'Use the taxable insurance, car benefit and other values for Appendix 8A. Enter each equity plan as ESOP or ESOW.'
	},
	ID: {
		BPA1: 'Use the 16-digit tax ID, 22-digit TKU and PTKP code. Insurance and other taxable pay supplement the payroll lines.'
	},
	PH: {
		2316: 'Exempt benefits are the exempt portion of benefits excluding the separate 13th-month cap. Annual tax uses the payroll schedule. Check the difference against the year-end adjustment.'
	}
};
export const inputBook = (r: Review, x: Extras) => {
	const w = new Excel.Workbook(),
		fields = fiscalFields[r.country] ?? [];
	const place = r.country === 'PH' ? { RDO: x.company?.rdo ?? '', ZIP: x.company?.zip ?? '' } : {};
	const company = sheet(
		w,
		'Employer',
		['Year', 'Employer', 'Tax registration', 'Jurisdiction', ...Object.keys(place)],
		[[r.tax.year, r.tax.company.name, employerId(r, x), r.country, ...Object.values(place)]]
	);
	for (const c of company.columns) c.numFmt = '@';
	const s = sheet(
		w,
		'Employees',
		['Employee no.', 'Name', ...fields],
		r.tax.people
			.filter((p) => included(r.country, p))
			.map((p) => [p.number, p.name, ...fields.map((k) => facts(x, p)[k] ?? '')])
	);
	for (const column of s.columns) column.numFmt = '@';
	sheet(
		w,
		'Instructions',
		['Field', 'How to complete'],
		[...Object.entries(HOW.every ?? {}), ...Object.entries(HOW[r.country] ?? {})]
	).getColumn(2).width = 125;
	return w;
};
const WORDS =
	'Previous employer|Previous address|Share plan|Issuer UEN|Issuer name|Address|Benefit description|PTKP|Passport|Resident or Foreign|Prior slip|Income code'.split(
		'|'
	);
export const importInputs = async (r: Review, buffer: ArrayBuffer): Promise<Extras> => {
	if (buffer.byteLength > 5 * 1024 * 1024)
		throw new Error('The additional details workbook exceeds 5 MB.');
	const w = new Excel.Workbook();
	await w.xlsx.load(buffer);
	const e = w.getWorksheet('Employer'),
		s = w.getWorksheet('Employees'),
		fields = fiscalFields[r.country] ?? [];
	if (
		!s ||
		!e ||
		(typeof e.getCell('C2').value === 'object' && e.getCell('C2').value !== null) ||
		e.getCell('A2').text !== r.tax.year ||
		e.getCell('B2').text !== r.tax.company.name ||
		e.getCell('D2').text !== r.country ||
		fields.some((k, i) => s.getRow(1).getCell(i + 3).text !== k)
	)
		throw new Error('Use the additional details workbook for this employer and year.');
	const result: Extras = { company: { id: e.getCell('C2').text.trim() } };
	if (r.country === 'PH' && result.company) {
		result.company.rdo = e.getCell('E2').text.trim();
		result.company.zip = e.getCell('F2').text.trim();
	}
	const roster = r.tax.people.filter((p) => included(r.country, p));
	if (s.rowCount !== roster.length + 1)
		throw new Error('The employee list has changed. Download a new workbook.');
	for (let i = 2; i <= s.rowCount; i++) {
		const row = s.getRow(i),
			person = roster.find(
				(p) => p.number === row.getCell(1).text && p.name === row.getCell(2).text
			);
		if (!person || result[person.id]) throw new Error('Check the employee on row ' + i + '.');
		const extra: Record<string, string> = {};
		for (const [j, key] of fields.entries()) {
			const cell = row.getCell(j + 3),
				v = cell.text.trim();
			if (cell.formula) throw new Error('Use values only on row ' + i + '.');
			if (!v) continue;
			// a choice says "Y/N" in its name and a date "date"; of the rest some are words, and the others amounts
			const valid =
				typeof cell.value !== 'object' &&
				v.length <= 140 &&
				(key.includes('Y/N')
					? /^[YN]$/.test(v)
					: WORDS.includes(key) ||
						(key === 'Bonus date or Contractual' && v === 'Contractual') ||
						(/date/i.test(key) ? isIsoDate(v) : /^\d{1,22}(\.\d{1,6})?$/.test(v)));
			if (!valid) throw new Error('Row ' + i + ' · Check ' + key + '.');
			extra[key] = v;
		}
		result[person.id] = extra;
	}
	return result;
};
/** Each law's review sheet beside the detailed report: its name, its columns, and the boxes each column adds up. */
const REVIEW: Readonly<Record<string, string>> = {
	SG: 'IR8A review: Salary=salary|Bonus=bonus|Director fees=director_fees|Allowances=allowances|Commission=commission|8A benefits=benefits|8B gains=shares|CPF=cpf',
	MY: 'Form E and CP8D review: Salary=B1a|Fees=B1b|Allowances=B1c|Tax borne=B1d|ESOS=B1e|Arrears=B2|Benefits=B3|Accommodation=B4|Compensation=B6|Exempt=F|PCB=D1|CP38=D2|EPF=E1|SOCSO=E2',
	ID: 'BPA1 review: Wages=salary|Overtime=overtime|Allowances=allowances|THR=bonus|Natura=benefits|Insurance=employer_insurance|Employer tax=employer_tax|JHT and JP=social',
	JP: 'Salary payment report: Wages=salary+overtime+allowances|Bonus=bonus|Social=social|Commuting=commute',
	TH: 'PND1 Kor: Section 40(1)=salary+overtime+allowances+bonus|SSO=social|PVD=provident|Separate tax=separate_tax',
	TW: 'Annual withholding: Wages=salary+overtime+allowances|Bonus=bonus|Separate tax=separate_tax|Pension=pension',
	CN: 'IIT reconciliation: Wages=salary+allowances+overtime|Bonus=bonus|Insurance=social|Bonus tax=bonus_tax|Separate tax=separate_tax'
};
export function schedules(r: Review, x: Extras) {
	const { tax, country: c } = r;
	const w = reportOf(tax),
		people = tax.people.filter((p) => included(c, p));
	const lead = ['Employee no.', 'Name', 'Tax ID', 'Joined', 'Left'];
	const base = (p: TaxPerson) => [
		p.number,
		p.name,
		facts(x, p)['Employee TIN'] || facts(x, p)['Thai tax ID'] || tin(c, p),
		p.joined ?? '',
		p.left ?? ''
	];
	const fields = fiscalFields[c] ?? [];
	const common = (spec: string, filter = (p: TaxPerson) => p.id !== '') => {
		const [name = '', all = ''] = spec.split(': ');
		const columns = all.split('|').map((column) => column.split('='));
		return sheet(
			w,
			name,
			[...lead, ...columns.map(([title = '']) => title), 'Gross reviewed', 'Withheld', ...fields],
			people
				.filter(filter)
				.map((p) => [
					...base(p),
					...columns.map(([, boxes = '']) => amount(p, ...boxes.split('+'))),
					pay(c, p),
					withheld(c, p),
					...fields.map((k) => facts(x, p)[k] ?? '')
				])
		);
	};
	sheet(
		w,
		'Review',
		['Employee no.', 'Name', 'Scope', 'Pay and benefits', 'Withheld', 'Year'],
		tax.people.map((p) => [
			p.number,
			p.name,
			included(c, p) ? 'Included' : 'Separate reporting',
			pay(c, p),
			withheld(c, p),
			tax.year
		])
	);
	const review = REVIEW[c];
	if (review !== undefined) common(review);
	if (c === 'PH') {
		sheet(
			w,
			'1604-C Alphalist',
			[
				...lead,
				...'Gross|Exempt basic|Exempt bonus|De minimis|Contributions|Non-taxable|Present taxable|Previous taxable|Combined taxable|Tax due|Present tax|Previous tax|Combined tax|Due less withheld|Substituted filing'.split(
					'|'
				)
			],
			people.map((p) => {
				const v = facts(x, p),
					a = phFigures(r, p, v);
				return [
					...base(p),
					a.gross,
					a.exemptBasic,
					a.exempt,
					a.other,
					a.social,
					a.free,
					a.taxable,
					a.prior,
					cents(a.taxable + a.prior),
					a.due,
					a.tax,
					a.priorTax,
					cents(a.tax + a.priorTax),
					a.difference,
					v['Substituted filing Y/N'] ?? ''
				];
			})
		);
		sheet(
			w,
			'Substituted filing',
			[...lead, 'Present taxable', 'Withheld'],
			people
				.filter((p) => facts(x, p)['Substituted filing Y/N'] === 'Y')
				.map((p) => [...base(p), phFigures(r, p, facts(x, p)).taxable, withheld(c, p)])
		);
	}
	if (c === 'VN') {
		const resident = (p: TaxPerson) =>
			at(p.employment, 'terms', 'residency_status') !== 'NON_RESIDENT';
		common(
			'05-1 BK-QTT-TNCN: Wages=salary+allowances+overtime|Bonus=bonus|Insurance=social|Pension=pension',
			resident
		);
		common('05-2 BK-QTT-TNCN: Wages=salary+allowances+overtime|Bonus=bonus', (p) => !resident(p));
		sheet(
			w,
			'05-3 BK-QTT-TNCN',
			[...lead, 'Dependant', 'Relationship'],
			people.flatMap((p) => p.dependants.map((d) => [...base(p), text(d.name), text(d.relation)]))
		);
	}
	sheet(
		w,
		'Employer totals',
		['Year', 'Employer', 'People', 'Pay and benefits', 'Withheld', 'Scope'],
		[
			[
				tax.year,
				tax.company.name,
				people.length,
				cents(people.reduce((t, p) => t + pay(c, p), 0)),
				cents(people.reduce((t, p) => t + withheld(c, p), 0)),
				tax.closing ? 'Reconcile with portal' : 'Partial year'
			]
		]
	);
	return w;
}
// Element order and nil handling follow DJP's A1Bulk sample. Article21IncomeTax must be 0 in the converter.
export function bpa1(r: Review, x: Extras) {
	const tinCompany = employerId(r, x);
	const rows = r.tax.people
		.filter((p) => included('ID', p))
		.map((p) => {
			const v = facts(x, p),
				start = Number(p.joined?.slice(5, 7) ?? 1),
				end = Number(p.left?.slice(5, 7) ?? 12);
			const fields: Record<string, string | number | null> = {
				WorkForSecondEmployer: v['Second employer Y/N'] === 'Y' ? 'Yes' : 'No',
				TaxPeriodMonthStart: start,
				TaxPeriodMonthEnd: end,
				TaxPeriodYear: r.tax.year,
				CounterpartOpt: v['Resident or Foreign'] ?? '',
				CounterpartPassport: v.Passport || null,
				CounterpartTin: v['Employee TIN'] || digits(tin('ID', p)),
				TaxExemptOpt: v.PTKP ?? '',
				StatusOfWithholding: start === 1 && end === 12 ? 'FullYear' : 'PartialYear',
				CounterpartPosition: text(at(p.employment, 'terms', 'job_title')),
				TaxObjectCode: '21-100-01',
				NumberOfMonths: 0,
				SalaryPensionJhtTht: amount(p, 'salary'),
				GrossUpOpt: v['Gross up Y/N'] === 'Y' ? 'Yes' : 'No',
				IncomeTaxBenefit: Number(v['Tax allowance'] || 0),
				OtherBenefit: amount(p, 'allowances', 'overtime') + Number(v['Other taxable pay'] || 0),
				Honorarium: 0,
				InsurancePaidByEmployer: amount(p, 'employer_insurance') + Number(v.Insurance || 0),
				Natura: amount(p, 'benefits'),
				TantiemBonusThr: amount(p, 'bonus'),
				PensionContributionJhtThtFee: -amount(p, 'social'),
				Zakat: Number(v.Zakat || 0),
				PrevWhTaxSlip: v['Prior slip'] || null,
				TaxCertificate: 'N/A',
				Article21IncomeTax: 0,
				IDPlaceOfBusinessActivity: v.TKU ?? '',
				WithholdingDate: v['Withholding date'] ?? ''
			};
			return (
				'<A1>' +
				Object.entries(fields)
					.map(([key, value]) =>
						value === null
							? '<' + key + ' xsi:nil="true"/>'
							: '<' +
								key +
								'>' +
								escaped(String(typeof value === 'number' ? Math.round(value) : value)) +
								'</' +
								key +
								'>'
					)
					.join('') +
				'</A1>'
			);
		});
	return (
		'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<A1Bulk xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><TIN>' +
		escaped(tinCompany) +
		'</TIN><ListOfA1>' +
		rows.join('\n') +
		'</ListOfA1></A1Bulk>'
	);
}
