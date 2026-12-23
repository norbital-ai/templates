import { download_blob } from '@norbital-ai/ui';
import ExcelJSBrowser from 'exceljs/dist/exceljs.bare.min.js';
import { DateTime, Option } from 'effect';

export type XlsxWorkbook = InstanceType<typeof ExcelJSBrowser.Workbook>;
type XlsxWorksheet = ReturnType<XlsxWorkbook['addWorksheet']>;
type XlsxCell = ReturnType<XlsxWorksheet['getCell']>;
type ThinSide = { readonly style: 'thin'; readonly color: { readonly argb: string } };
const LANDSCAPE = {
	orientation: 'landscape',
	fitToPage: true,
	fitToWidth: 1,
	fitToHeight: 0
} as const;

/** `2026-10` → `OCT 2026`, `2026-10-1` → `OCT 2026 1ST HALF`. */
export const monthOf = (period: string): string => {
	const match = /^(\d{4})-(\d{2})(?:-([12]))?$/.exec(period);
	if (match === null) return period.toUpperCase();
	const half = match[3] === undefined ? '' : match[3] === '1' ? ' 1ST HALF' : ' 2ND HALF';
	const month = DateTime.formatUtc(DateTime.makeUnsafe(`${match[1]}-${match[2]}-01`), {
		locale: 'en',
		month: 'short',
		year: 'numeric'
	});
	return `${month.toUpperCase()}${half}`;
};

/** Excel worksheet tab name: strips forbidden characters, caps at 31 chars, and disambiguates duplicates. */
export const uniqueSheetName = (
	raw: string,
	taken: Set<string>,
	options: { readonly replace?: string; readonly fallback?: string } = {}
): string => {
	const replace = options.replace ?? '-';
	const cleaned = raw.replaceAll(/[:\\/?*[\]]/g, replace);
	const base = options.fallback === undefined ? cleaned : cleaned.trim() || options.fallback;
	let name = options.fallback === undefined ? base.slice(0, 31) : base.slice(0, 31).trim();
	for (let suffix = 2; taken.has(name.toLowerCase()); suffix++) {
		const tag = ` (${suffix})`;
		const head = base.slice(0, 31 - tag.length);
		name = `${options.fallback === undefined ? head : head.trim()}${tag}`;
	}
	taken.add(name.toLowerCase());
	return name;
};

const solidFill = (argb: string) => ({
	type: 'pattern' as const,
	pattern: 'solid' as const,
	fgColor: { argb }
});

const boxBorder = (side: ThinSide) => ({
	top: side,
	left: side,
	bottom: side,
	right: side
});

/** A header cell, in its column's fill. */
export const styleHeader = (cell: XlsxCell, fill: string, border: ThinSide): void => {
	cell.font = { bold: true, size: 10 };
	cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
	cell.fill = solidFill(fill);
	cell.border = boxBorder(border);
};

/** The fill of the columns that say who a row is. */
export const IDENTITY_FILL = 'FFCCFFFF';
/** One figure of a person: a column of a people sheet. */
export type Figure<Person> = {
	readonly header: string;
	readonly fill: string;
	readonly width: number;
	/** A closing or summary figure: bold. */
	readonly total: boolean;
	readonly value: (person: Person) => number;
	/** The figures this one adds up on the sheet: the first and the last, by their place. */
	readonly sums?: readonly [first: number, last: number];
};
/**
 * A sheet of people under its two title lines: who each one is, then their figures, a row each, and the totals below. The
 * caller lays out the header row (`head`) and whatever stands above it.
 */
export const addPeopleSheet = <Person>(
	workbook: XlsxWorkbook,
	name: string,
	people: readonly Person[],
	layout: {
		readonly titles: readonly [string, string];
		readonly head: number;
		readonly frozen: number;
		readonly zoom: number;
		readonly identity: readonly {
			readonly header: string;
			readonly width: number;
			readonly date?: boolean;
			readonly value: (person: Person) => string;
		}[];
		readonly figures: readonly Figure<Person>[];
		readonly format: string;
		readonly border: ThinSide;
		readonly total: string;
		readonly round: (value: number) => number;
	}
): XlsxWorksheet => {
	const { head, identity, figures, format, border } = layout;
	const ws = workbook.addWorksheet(name, {
		views: [{ state: 'frozen', xSplit: layout.frozen, ySplit: head, zoomScale: layout.zoom }],
		pageSetup: LANDSCAPE
	});
	const width = identity.length + figures.length;
	ws.columns = [...identity, ...figures].map((column) => ({ width: column.width }));
	const [company, title] = layout.titles;
	ws.getCell(1, 1).value = company.toUpperCase();
	ws.getCell(1, 1).font = { bold: true, size: 14 };
	ws.getCell(2, 1).value = title;
	ws.getCell(2, 1).font = { bold: true, underline: true, size: 12 };

	for (const [index, person] of people.entries()) {
		const row = ws.getRow(head + 1 + index);
		for (const [at, column] of identity.entries()) {
			const value = column.value(person);
			const cell = row.getCell(at + 1);
			cell.value =
				column.date === true && value !== ''
					? DateTime.make(value).pipe(
							Option.map(DateTime.toDateUtc),
							Option.getOrElse(() => value)
						)
					: value;
			if (column.date === true) cell.numFmt = 'd mmm yyyy';
		}
		for (const [at, figure] of figures.entries()) {
			const cell = row.getCell(identity.length + at + 1);
			const result = figure.value(person);
			const [from, to] = (figure.sums ?? []).map(
				(place) => row.getCell(identity.length + place + 1).address
			);
			cell.value = from === undefined ? result : { formula: `SUM(${from}:${to})`, result };
			cell.numFmt = format;
			// the column's colour runs down its figures, so a band of them reads as one block
			cell.fill = solidFill(figure.fill);
			if (figure.total) cell.font = { bold: true };
		}
		for (let column = 1; column <= width; column++) row.getCell(column).border = boxBorder(border);
	}

	const last = head + people.length;
	const totals = ws.getRow(last + 1);
	totals.getCell(layout.frozen).value = layout.total;
	for (const [at, figure] of figures.entries()) {
		const cell = totals.getCell(identity.length + at + 1);
		const { letter } = ws.getColumn(identity.length + at + 1);
		cell.value = {
			formula: people.length === 0 ? '0' : `SUM(${letter}${head + 1}:${letter}${last})`,
			result: layout.round(people.reduce((total, person) => total + figure.value(person), 0))
		};
		cell.numFmt = format;
	}
	for (let column = 1; column <= width; column++) {
		const cell = totals.getCell(column);
		cell.font = { bold: true };
		cell.border = { top: border, bottom: { style: 'double', color: { argb: 'FF000000' } } };
	}
	return ws;
};

/** A sheet of one row a detail, under one header row; a column may state the number format of its figures. */
export const addDetailSheet = (
	workbook: XlsxWorkbook,
	name: string,
	layout: { readonly frozen: number; readonly headerHeight: number },
	columns: readonly (readonly [header: string, width: number, format?: string])[],
	rows: readonly (readonly (string | number | null)[])[]
): void => {
	const ws = workbook.addWorksheet(name, {
		views: [{ state: 'frozen', xSplit: layout.frozen, ySplit: 1 }],
		pageSetup: LANDSCAPE
	});
	ws.columns = columns.map(([header, width]) => ({ header, width }));
	for (const values of rows) {
		const row = ws.addRow([...values]);
		for (const [at, [, , format]] of columns.entries())
			if (format !== undefined) row.getCell(at + 1).numFmt = format;
	}
	styleDetailSheet(ws, columns.length, layout.headerHeight, IDENTITY_FILL);
};

export const styleDetailSheet = (
	ws: XlsxWorksheet,
	columnCount: number,
	headerHeight: number,
	fillArgb: string
): void => {
	ws.getRow(1).height = headerHeight;
	ws.getRow(1).eachCell((cell) => {
		cell.font = { bold: true };
		cell.fill = solidFill(fillArgb);
		cell.alignment = { vertical: 'middle', wrapText: true };
	});
	ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: ws.rowCount, column: columnCount } };
};

export const downloadWorkbook = async (workbook: XlsxWorkbook, filename: string): Promise<void> => {
	const bytes = await workbook.xlsx.writeBuffer();
	download_blob(new Uint8Array(bytes), {
		name: filename,
		mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
	});
};
