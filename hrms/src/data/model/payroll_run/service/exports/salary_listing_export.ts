import ExcelJSBrowser from 'exceljs/dist/exceljs.bare.min.js';
import { Schema } from 'effect';
import { PayslipBreakdown } from '../payslip_breakdown.js';
import {
	addDetailSheet,
	addPeopleSheet,
	IDENTITY_FILL,
	monthOf,
	styleHeader,
	uniqueSheetName,
	type Figure,
	type XlsxWorkbook
} from './xlsx_sheet.js';

/** A run per sheet, one signed column per catalogue item and party, plus its saved payroll totals. */
type Person = {
	readonly position: string;
	readonly department: string;
	readonly code: string;
	readonly name: string;
	readonly identity: string;
	readonly joined: string;
	readonly left: string;
	readonly breakdown: PayslipBreakdown;
	readonly gross: number;
	readonly net: number;
	/** Every tax the payslip withholds: the scheme's and any the authority directs on top (its stored `tax_withheld`). */
	readonly tax: number;
	readonly contributions: number;
	readonly employer: number;
};
export type Sheet = {
	readonly company: string;
	readonly currency: string;
	readonly period: string;
	readonly offCycle: boolean;
	readonly people: readonly Person[];
};

const amount = (value: unknown): number => {
	if (value == null || (typeof value === 'string' && value.trim() === ''))
		throw new Error('The salary listing needs every saved payslip total.');
	// a decimal reads as its exact text
	const number = typeof value === 'number' ? value : Number(String(value ?? ''));
	if (!Number.isFinite(number))
		throw new Error('The salary listing contains an invalid saved amount.');
	return number;
};
const text = (value: unknown) => (typeof value === 'string' ? value : '');
const dayOf = (value: unknown) => (typeof value === 'string' ? value.slice(0, 10) : '');

/**
 * What the listing reads: the runs, their payslips (each with its stint as it stood at the period's end) and the
 * people's stints.
 */
export type ListingRead = {
	readonly runs: readonly {
		readonly id: string;
		readonly period: unknown;
		readonly kind: unknown;
		readonly entity_id?: { readonly name?: unknown } | null;
		readonly currency: unknown;
	}[];
	readonly slips: readonly {
		readonly payroll_run_id: unknown;
		readonly employee_id: unknown;
		readonly gross_earnings: unknown;
		readonly net_pay: unknown;
		readonly tax_withheld: unknown;
		readonly employee_statutory: unknown;
		readonly employer_cost: unknown;
		readonly breakdown: unknown;
		readonly employment_id?: {
			readonly employee_number?: unknown;
			readonly employee_id?: { readonly name?: unknown } | null;
			readonly service_started_on?: unknown;
			readonly terms?: { readonly job_title?: unknown; readonly department?: unknown } | null;
			readonly payroll?: { readonly identity_number?: unknown } | null;
		} | null;
	}[];
	readonly stints: readonly {
		readonly employee_id: unknown;
		readonly effective_range: { readonly from: unknown; readonly to?: unknown };
	}[];
};

/** Each run's sheet, in period order, its people by employee code. */
export const sheetsOf = ({ runs, slips, stints }: ListingRead): readonly Sheet[] => {
	const joined = new Map<string, string>();
	const left = new Map<string, string>();
	for (const [person, rows] of Map.groupBy(stints, (row) => String(row.employee_id))) {
		const ordered = rows.toSorted((a, b) =>
			dayOf(a.effective_range.from).localeCompare(dayOf(b.effective_range.from))
		);
		joined.set(person, dayOf(ordered[0]?.effective_range.from));
		// someone has left when their latest stint ends
		const to = ordered.at(-1)?.effective_range.to;
		if (to != null) left.set(person, dayOf(to));
	}
	const byRun = Map.groupBy(slips, (slip) => String(slip.payroll_run_id));
	return runs
		.toSorted((a, b) => String(a.period).localeCompare(String(b.period)))
		.map((run): Sheet => ({
			company: text(run.entity_id?.name),
			currency: text(run.currency),
			period: String(run.period),
			offCycle: run.kind === 'OFF_CYCLE',
			people: (byRun.get(run.id) ?? [])
				.map((slip): Person => {
					const contract = slip.employment_id;
					const breakdown = Schema.decodeUnknownOption(PayslipBreakdown)(slip.breakdown);
					if (contract == null || breakdown._tag === 'None')
						throw new Error(
							'A payslip is missing its employment or saved breakdown; the salary listing was not exported.'
						);
					for (const line of breakdown.value.lines)
						if (!Number.isFinite(line.amount) || line.amount < 0)
							throw new Error(
								'A payslip contains an invalid saved line; the salary listing was not exported.'
							);
					const person = String(slip.employee_id);
					return {
						position: text(contract.terms?.job_title),
						department: text(contract.terms?.department),
						code: text(contract.employee_number),
						name: text(contract.employee_id?.name),
						identity: text(contract.payroll?.identity_number),
						joined: dayOf(contract.service_started_on) || (joined.get(person) ?? ''),
						left: left.get(person) ?? '',
						breakdown: breakdown.value,
						gross: amount(slip.gross_earnings),
						net: amount(slip.net_pay),
						tax: amount(slip.tax_withheld),
						contributions: amount(slip.employee_statutory),
						employer: amount(slip.employer_cost)
					};
				})
				.toSorted((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }))
		}));
};

type Line = PayslipBreakdown['lines'][number];
/** `group` is the group row's text above it: the subtotal's name, or empty for a total that stands alone. */
type Column = Figure<Person> & { readonly group: string };
const STATUTORY = 'statutory_contribution_catalog';
/** Light fills a band takes in turn, and the deeper one its closing subtotal takes. */
const BANDS = [
	['FFE2F0D9', 'FFC6E0B4'],
	['FFDDEBF7', 'FFBDD7EE'],
	['FFFFF2CC', 'FFFFE699'],
	['FFFCE4D6', 'FFF8CBAD'],
	['FFEDE7F6', 'FFD1C4E9'],
	['FFE0F2F1', 'FFB2DFDB']
] as const;
const TOTAL_FILL = 'FFD9D9D9';
const EMPLOYER_FILL = 'FFF2F2F2';
const signed = (line: Line) => (line.direction === 'DEDUCT' ? -line.amount : line.amount);
const keyOf = (line: Line) => JSON.stringify([line.source, line.code, line.party]);
const lineColumn = (group: string, header: string, fill: string, value: Column['value']) => ({
	group,
	header,
	fill,
	width: 14,
	total: false,
	value
});
/** A closing or summary figure: wider, in a deeper fill. */
const closing = (header: string, value: Column['value'], group = '', fill = TOTAL_FILL) => ({
	...lineColumn(group, header, fill, value),
	width: 16,
	total: true
});

/**
 * The sheet's columns, read off its payslips: the subtotal chain in the order the law runs it, each band with the lines
 * any payslip posts to it, then the summary totals.
 */
const columnsOf = (sheet: Sheet): readonly Column[] => {
	const kind = new Map<string, string>();
	const chain: { code: string; name: string }[] = [];
	for (const person of sheet.people) {
		for (const scheme of person.breakdown.statutory) kind.set(scheme.code, scheme.kind);
		for (const point of person.breakdown.checkpoints)
			if (!chain.some((known) => known.code === point.code))
				chain.push({ code: point.code, name: point.name });
	}
	const lines = new Map<string, Line>();
	for (const person of sheet.people)
		for (const line of person.breakdown.lines)
			// A current-period line supplies the label and band when a carried correction or back-pay line moved subtotals.
			if (
				!lines.has(keyOf(line)) ||
				(line.period === undefined && line.back_pay_period === undefined)
			)
				lines.set(keyOf(line), line);
	const sum = (key: string) => (person: Person) =>
		person.breakdown.lines
			.filter((own) => keyOf(own) === key)
			.reduce((total, own) => total + signed(own), 0);
	const header = (line: Line) =>
		(line.source === STATUTORY ? line.code.replace(/_EMPLOYER$/, '') : line.label)
			.replaceAll('_', ' ')
			.toUpperCase();
	// Catalogue identity keeps the order stable when amounts, refunds or earlier-period lines change.
	const rank = (line: Line) => (line.source === STATUTORY ? 1 : 0);
	const order = ([, left]: [string, Line], [, right]: [string, Line]) =>
		rank(left) - rank(right) ||
		left.source.localeCompare(right.source) ||
		left.code.localeCompare(right.code) ||
		left.party.localeCompare(right.party);
	const employee = [...lines].filter(([, line]) => line.party !== 'EMPLOYER');
	const known = new Set(chain.map((band) => band.code));
	const bands = [
		...chain,
		// a line on a subtotal no payslip reports closes nowhere: it still shows, in a band of its own
		...[...new Set(employee.map(([, line]) => line.subtotal))]
			.filter((code) => !known.has(code))
			.map((code) => ({ code, name: '' }))
	];
	const columns: Column[] = [];
	const gross = closing('GROSS PAY', (person) => person.gross);
	const withheld = (person: Person) => person.tax;
	let taxPlaced = false,
		painted = 0;
	for (const band of bands) {
		const own = employee.filter(([, line]) => line.subtotal === band.code).toSorted(order);
		if (own.length === 0) continue;
		if (!columns.includes(gross) && own.some(([, line]) => line.source === STATUTORY))
			columns.push(gross);
		const [fill = BANDS[0][0], deep = BANDS[0][1]] = BANDS[painted++ % BANDS.length] ?? [];
		const group = band.name.toUpperCase();
		const close = (person: Person) =>
			person.breakdown.checkpoints.find((point) => point.code === band.code)?.value ?? 0;
		for (const [key, line] of own) columns.push(lineColumn(group, header(line), fill, sum(key)));
		// A catalogue already named for the subtotal keeps its own column, even when its amount changes.
		if (
			group !== '' &&
			!own.some(([, line]) => header(line) === group) &&
			!['GROSS PAY', 'NET PAY', 'TOTAL TAX WITHHELD'].includes(group)
		)
			columns.push(closing(`${group} (PERIOD ONLY)`, close, group, deep));
		if (
			!taxPlaced &&
			own.some(([, line]) => line.source === STATUTORY && kind.get(line.code) === 'TAX')
		) {
			taxPlaced = true;
			columns.push(closing('TOTAL TAX WITHHELD', withheld, group, deep));
		}
	}
	if (!columns.includes(gross)) columns.push(gross);
	// A month may withhold an instructed instalment even when the calculated tax has no line.
	if (!taxPlaced) columns.push(closing('TOTAL TAX WITHHELD', withheld));
	columns.push(closing('NET PAY', (person) => person.net));
	const employer = [...lines].filter(([, line]) => line.party === 'EMPLOYER').toSorted(order);
	// Employer refunds retain their saved direction, just as employee refunds do.
	for (const [key, line] of employer)
		columns.push(lineColumn("EMPLOYER'S PORTION", header(line), EMPLOYER_FILL, sum(key)));
	// This is the existing cash-outlay summary, using saved totals rather than pricing any line again.
	columns.push(
		closing(
			'COST TO COMPANY',
			(person) => person.net + person.contributions + person.tax + person.employer
		)
	);
	return columns;
};

const ACCOUNTING = '_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)';
const THIN = { style: 'thin', color: { argb: 'FF808080' } } as const;
const IDENTITY = [
	{ header: 'POSITION', width: 24, value: (person: Person) => person.position },
	{ header: 'DEPARTMENT', width: 20, value: (person: Person) => person.department },
	{ header: 'EMPLOYEE CODE', width: 15, value: (person: Person) => person.code },
	{ header: 'NAME', width: 34, value: (person: Person) => person.name },
	{ header: 'IC / ID NO.', width: 18, value: (person: Person) => person.identity },
	{ header: 'DATE JOIN', width: 13, date: true, value: (person: Person) => person.joined },
	{ header: 'LAST DAY', width: 13, date: true, value: (person: Person) => person.left }
] as const;
/** Frozen through NAME, as the listings are read across. */
const FROZEN = 4;
const HEAD = 4;

/** One run's sheet, laid out as the listing. */
const addSheet = (workbook: XlsxWorkbook, sheet: Sheet, name: string) => {
	const columns = columnsOf(sheet);
	const ws = addPeopleSheet(workbook, name, sheet.people, {
		titles: [
			sheet.company,
			`STAFF SALARY LISTING - ${monthOf(sheet.period)}${sheet.offCycle ? ' (OFF-CYCLE)' : ''}${
				sheet.currency === '' ? '' : ` (${sheet.currency})`
			}`
		],
		head: HEAD,
		frozen: FROZEN,
		zoom: 85,
		identity: IDENTITY,
		figures: columns,
		format: ACCOUNTING,
		border: THIN,
		total: 'TOTAL',
		round: (value) => value
	});

	// a group row above the column headers; a column with no group takes both rows
	const head = [
		...IDENTITY.map((column) => ({
			group: '',
			header: column.header,
			fill: IDENTITY_FILL
		})),
		...columns
	];
	for (let index = 0; index < head.length;) {
		const start = index;
		const group = head[index]?.group ?? '';
		if (group === '') {
			ws.mergeCells(HEAD - 1, start + 1, HEAD, start + 1);
			index++;
		} else {
			while (index < head.length && head[index]?.group === group) index++;
			if (index - start > 1) ws.mergeCells(HEAD - 1, start + 1, HEAD - 1, index);
			ws.getCell(HEAD - 1, start + 1).value = group;
		}
		for (let column = start; column < index; column++) {
			const entry = head[column];
			if (entry === undefined) continue;
			ws.getCell(HEAD, column + 1).value = entry.header;
			if (group === '') ws.getCell(HEAD - 1, column + 1).value = entry.header;
			for (const row of [HEAD - 1, HEAD])
				styleHeader(ws.getCell(row, column + 1), entry.fill, THIN);
		}
	}
	ws.getRow(HEAD - 1).height = 22;
	ws.getRow(HEAD).height = 48;
	ws.autoFilter = {
		from: { row: HEAD, column: 1 },
		to: { row: HEAD + sheet.people.length, column: head.length }
	};
};

/** Every saved line remains inspectable, including the period a correction belongs to. */
const addDetails = (workbook: XlsxWorkbook, sheets: readonly { sheet: Sheet; name: string }[]) =>
	addDetailSheet(
		workbook,
		'Line details',
		{ frozen: 4, headerHeight: 32 },
		[
			['RUN SHEET', 28],
			['EMPLOYEE CODE', 16],
			['NAME', 30],
			['RUN PERIOD', 16],
			['LINE PERIOD', 16],
			['SOURCE', 32],
			['CATALOGUE CODE', 24],
			['DESCRIPTION', 36],
			['PARTY', 16],
			['SUBTOTAL', 24],
			['DIRECTION', 16],
			['QUANTITY', 14, '0.####'],
			['UNIT', 14],
			['AMOUNT', 16, ACCOUNTING],
			['CURRENCY', 12],
			['COMPANY', 28]
		],
		sheets.flatMap(({ sheet, name }) =>
			sheet.people.flatMap((person) =>
				person.breakdown.lines.map((line) => [
					name,
					person.code,
					person.name,
					sheet.period,
					line.period ?? line.back_pay_period ?? sheet.period,
					line.source,
					line.code,
					line.label,
					line.party,
					line.subtotal,
					line.direction,
					line.quantity ?? null,
					line.unit ?? '',
					signed(line),
					sheet.currency,
					sheet.company
				])
			)
		)
	);

/** The listing of these runs and their saved line details as one workbook. */
export const workbookOf = (sheets: readonly Sheet[]) => {
	const workbook = new ExcelJSBrowser.Workbook();
	workbook.creator = 'Payroll';
	const taken = new Set<string>(['line details']);
	const named = sheets.map((sheet) => ({
		sheet,
		name: uniqueSheetName(`${monthOf(sheet.period)}${sheet.offCycle ? ' OFF-CYCLE' : ''}`, taken)
	}));
	for (const { sheet, name } of named) addSheet(workbook, sheet, name);
	addDetails(workbook, named);
	return workbook;
};
