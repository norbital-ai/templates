import ExcelJSBrowser from 'exceljs/dist/exceljs.bare.min.js';
import type { JsonObject } from '../../../../../service/contracts/io.js';
import type { PayslipBreakdown } from '../payslip_breakdown.js';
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

type Line = PayslipBreakdown['lines'][number];

/** One worked day with overtime, rest/holiday work, or banked time-off hours. */
type OvertimeDay = {
	readonly date: string;
	readonly dayType: string;
	readonly holiday: string;
	readonly workedHours: number;
	readonly overtimeHours: number;
	readonly bankedHours: number;
};

/** One employee's overtime: the hours of their days, and the pay their saved payslip holds for it. */
export type OvertimePerson = {
	readonly code: string;
	readonly name: string;
	readonly department: string;
	readonly position: string;
	readonly overtimeHours: number;
	readonly bankedHours: number;
	/** The payslip's overtime lines, one for an earlier period tagged with it. */
	readonly lines: readonly Line[];
	readonly days: readonly OvertimeDay[];
};

/** One run's summary sheet in the overtime report workbook. */
export type OvertimeSheet = {
	readonly company: string;
	readonly currency: string;
	readonly jurisdiction: string;
	readonly period: string;
	readonly payGroup: string;
	readonly attendance: { readonly from: string; readonly to: string };
	readonly people: readonly OvertimePerson[];
};

const roundNum = (value: number): number => Math.round(value * 1_000_000) / 1_000_000;
const signed = (line: Line) => (line.direction === 'DEDUCT' ? -line.amount : line.amount);

/**
 * A person's hours over a run's attendance, from their days as payroll reads them (`attended`): the overtime and the
 * hours banked as time off, and each day that has some or was worked on a rest day or a holiday.
 */
export const hoursOf = (
	days: readonly JsonObject[],
	holidayNames: ReadonlyMap<string, string>
): Pick<OvertimePerson, 'overtimeHours' | 'bankedHours' | 'days'> => {
	let overtimeHours = 0;
	let bankedHours = 0;
	const detailDays: OvertimeDay[] = [];
	for (const day of days.toSorted((a, b) => String(a.date).localeCompare(String(b.date)))) {
		const date = String(day.date ?? '');
		const dayType = typeof day.day_type === 'string' ? day.day_type : '';
		const holidayKind = typeof day.holiday_kind === 'string' ? day.holiday_kind : '';
		const holiday = holidayNames.get(date) ?? holidayKind;
		const workedHours = roundNum(Number(day.worked_hours ?? 0));
		const ot = roundNum(Number(day.overtime_hours ?? 0));
		const banked = roundNum(Number(day.time_off_hours ?? 0));
		overtimeHours += ot;
		bankedHours += banked;
		if (ot > 0 || banked > 0 || (workedHours > 0 && (dayType === 'REST' || holidayKind !== ''))) {
			detailDays.push({
				date,
				dayType,
				holiday,
				workedHours,
				overtimeHours: ot,
				bankedHours: banked
			});
		}
	}

	return {
		overtimeHours: roundNum(overtimeHours),
		bankedHours: roundNum(bankedHours),
		days: detailDays
	};
};

const activePeopleOf = (sheet: OvertimeSheet): readonly OvertimePerson[] =>
	sheet.people
		.filter((person) => person.lines.length > 0 || person.days.length > 0)
		.toSorted((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));

const amountFor = (person: OvertimePerson, code: string): number =>
	roundNum(
		person.lines
			.filter((line) => line.code === code)
			.reduce((total, line) => total + signed(line), 0)
	);

const totalPayOf = (person: OvertimePerson): number =>
	roundNum(person.lines.reduce((total, line) => total + signed(line), 0));

const IDENTITY = [
	{ header: 'EMPLOYEE CODE', width: 16, value: (p: OvertimePerson) => p.code },
	{ header: 'NAME', width: 30, value: (p: OvertimePerson) => p.name },
	{ header: 'DEPARTMENT', width: 22, value: (p: OvertimePerson) => p.department },
	{ header: 'POSITION', width: 24, value: (p: OvertimePerson) => p.position }
] as const;

const HOURS_FILL = 'FFF2F2F2';
const CATALOG_FILL = 'FFE2F0D9';
const TOTAL_FILL = 'FFC6E0B4';
const BANKED_FILL = 'FFFFF2CC';
const ACCOUNTING = '#,##0.00;(#,##0.00);"-"';
const THIN = { style: 'thin' as const, color: { argb: 'FFBFBFBF' } };
const HEAD = 5;
const FROZEN = 2;

const addSummarySheet = (workbook: XlsxWorkbook, sheet: OvertimeSheet, name: string) => {
	const people = activePeopleOf(sheet);
	// a column for each overtime item the run's payslips hold; a line for an earlier period adds to its item's
	const catalog = [
		...new Set(people.flatMap((person) => person.lines.map((line) => line.code)))
	].toSorted();
	const figures: Figure<OvertimePerson>[] = [
		{
			header: 'OT HOURS',
			fill: HOURS_FILL,
			total: false,
			width: 14,
			value: (person) => person.overtimeHours
		},
		...catalog.map((code): Figure<OvertimePerson> => ({
			header: code.replaceAll('_', ' '),
			fill: CATALOG_FILL,
			total: false,
			width: Math.max(16, Math.min(28, code.length + 4)),
			value: (person) => amountFor(person, code)
		})),
		{
			header: 'TOTAL OVERTIME PAY',
			fill: TOTAL_FILL,
			total: true,
			width: 20,
			value: totalPayOf,
			// the catalogue columns, after OT HOURS
			...(catalog.length === 0 ? {} : { sums: [1, catalog.length] as const })
		}
	];
	if (people.some((person) => person.bankedHours > 0))
		figures.push({
			header: 'TIME-OFF BANKED (HRS)',
			fill: BANKED_FILL,
			total: false,
			width: 22,
			value: (person) => person.bankedHours
		});

	const groupSuffix = sheet.payGroup === '' ? '' : ` · ${sheet.payGroup.toUpperCase()}`;
	const currencySuffix = sheet.currency === '' ? '' : ` (${sheet.currency})`;
	const ws = addPeopleSheet(workbook, name, people, {
		titles: [
			sheet.company,
			`OVERTIME REPORT - ${monthOf(sheet.period)}${groupSuffix}${currencySuffix}`
		],
		head: HEAD,
		frozen: FROZEN,
		zoom: 90,
		identity: IDENTITY,
		figures,
		format: ACCOUNTING,
		border: THIN,
		total: 'GRAND TOTAL',
		round: roundNum
	});
	ws.getCell(3, 1).value = `Attendance cutoff: ${sheet.attendance.from} to ${sheet.attendance.to}${
		sheet.jurisdiction === '' ? '' : ` (${sheet.jurisdiction})`
	}. Hours are the roster as it stands today; pay is what the run's payslips hold.`;
	ws.getCell(3, 1).font = { italic: true, size: 10, color: { argb: 'FF595959' } };

	const header = ws.getRow(HEAD);
	header.height = 36;
	const heads = [...IDENTITY.map((column) => ({ ...column, fill: IDENTITY_FILL })), ...figures];
	for (const [at, column] of heads.entries()) {
		const cell = header.getCell(at + 1);
		cell.value = column.header;
		styleHeader(cell, column.fill, THIN);
	}
	if (people.length > 0)
		ws.autoFilter = {
			from: { row: HEAD, column: 1 },
			to: { row: HEAD + people.length, column: heads.length }
		};
};

const addDetailsSheet = (
	workbook: XlsxWorkbook,
	sheets: readonly { readonly sheet: OvertimeSheet; readonly name: string }[]
) =>
	addDetailSheet(
		workbook,
		'Daily details',
		{ frozen: 3, headerHeight: 30 },
		[
			['SHEET', 24],
			['PERIOD', 14],
			['PAY GROUP', 22],
			['ATTENDANCE CUTOFF', 25],
			['EMPLOYEE CODE', 16],
			['NAME', 30],
			['DEPARTMENT', 22],
			['WORK DATE', 14],
			['DAY TYPE', 12],
			['HOLIDAY', 24],
			['WORKED HRS', 13, '0.####'],
			['OVERTIME HRS', 14, '0.####'],
			['TIME-OFF BANKED (HRS)', 22, '0.####']
		],
		sheets.flatMap(({ sheet, name }) =>
			activePeopleOf(sheet).flatMap((person) =>
				person.days.map((day) => [
					name,
					sheet.period,
					sheet.payGroup,
					`${sheet.attendance.from} to ${sheet.attendance.to}`,
					person.code,
					person.name,
					person.department,
					day.date,
					day.dayType,
					day.holiday,
					day.workedHours,
					day.overtimeHours,
					day.bankedHours
				])
			)
		)
	);

/**
 * Every overtime line as its payslip holds it, under the period it belongs to: what a run pays for a month closed before
 * it shows here.
 */
const addLinesSheet = (
	workbook: XlsxWorkbook,
	sheets: readonly { readonly sheet: OvertimeSheet; readonly name: string }[]
) =>
	addDetailSheet(
		workbook,
		'Line details',
		{ frozen: 3, headerHeight: 30 },
		[
			['SHEET', 24],
			['PERIOD', 14],
			['PAY GROUP', 22],
			['ATTENDANCE CUTOFF', 25],
			['EMPLOYEE CODE', 16],
			['NAME', 30],
			['DEPARTMENT', 22],
			['LINE PERIOD', 14],
			['CATALOGUE CODE', 24],
			['AMOUNT', 16, ACCOUNTING]
		],
		sheets.flatMap(({ sheet, name }) =>
			activePeopleOf(sheet).flatMap((person) =>
				person.lines.map((line) => [
					name,
					sheet.period,
					sheet.payGroup,
					`${sheet.attendance.from} to ${sheet.attendance.to}`,
					person.code,
					person.name,
					person.department,
					line.period ?? line.back_pay_period ?? sheet.period,
					line.code,
					signed(line)
				])
			)
		)
	);

/** Builds the styled overtime report workbook: one sheet per run plus `Daily details` and `Line details`. */
export const overtimeWorkbookOf = (sheets: readonly OvertimeSheet[]) => {
	const workbook = new ExcelJSBrowser.Workbook();
	workbook.creator = 'HRMS';
	const taken = new Set<string>(['daily details', 'line details']);
	const periodCounts = new Map<string, number>();
	for (const sheet of sheets)
		periodCounts.set(sheet.period, (periodCounts.get(sheet.period) ?? 0) + 1);
	const named = sheets.map((sheet) => {
		const base = monthOf(sheet.period);
		const label =
			(periodCounts.get(sheet.period) ?? 0) > 1 && sheet.payGroup !== ''
				? `${base} - ${sheet.payGroup}`
				: base;
		return { sheet, name: uniqueSheetName(label, taken, { replace: ' ', fallback: 'Overtime' }) };
	});
	for (const { sheet, name } of named) addSummarySheet(workbook, sheet, name);
	addDetailsSheet(workbook, named);
	addLinesSheet(workbook, named);
	return workbook;
};
