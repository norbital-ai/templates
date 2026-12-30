import { Decimal } from '@norbital-ai/fuselage';
import { BigDecimal, Option } from 'effect';
import { download_blob } from '@norbital-ai/ui';
import { currencyDigits } from '../service/quantities/+service.js';

type XlsxNumericFormat =
	| { readonly kind: 'number'; readonly scale?: number }
	| { readonly kind: 'money'; readonly currencyField: string; readonly scale?: number }
	| { readonly kind: 'money'; readonly currencyField?: never; readonly scale: number };

/** A minimal on-demand XLSX writer: one inline-string sheet, no dependencies, no stored file. */
export type XlsxColumn =
	| {
			readonly field: string;
			readonly label?: string;
			readonly format?: undefined;
	  }
	| {
			readonly field: string;
			readonly label?: string;
			readonly format: XlsxNumericFormat;
	  };

const encoder = new TextEncoder();
const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();
const crc32 = (bytes: Uint8Array) => {
	let c = 0xffffffff;
	for (const byte of bytes) c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
};
export const xml = (value: string) =>
	value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&apos;');
export const columnName = (index: number) => {
	let name = '';
	for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
		name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
	return name;
};
const parseDecimal = (value: unknown): BigDecimal.BigDecimal | null => {
	if (typeof value === 'number')
		return Number.isFinite(value) ? BigDecimal.fromNumberUnsafe(value) : null;
	if (value === null || value === undefined || typeof value === 'boolean') return null;
	const trimmed = String(value).trim();
	if (!trimmed) return null;
	const parsed = BigDecimal.fromString(trimmed);
	return Option.isSome(parsed) ? parsed.value : null;
};
const cellXml = (
	reference: string,
	value: unknown,
	column?: XlsxColumn,
	row?: { readonly [field: string]: unknown }
) => {
	if (value === null || value === undefined) return '';
	const format = column?.format;
	const decimal = format && typeof value !== 'boolean' ? parseDecimal(value) : null;
	if (decimal !== null && format) {
		const rowCurrency =
			format.kind === 'money' &&
			format.currencyField &&
			typeof row?.[format.currencyField] === 'string'
				? String(row[format.currencyField]).trim()
				: '';
		const scale =
			format.scale !== undefined
				? format.scale
				: rowCurrency
					? currencyDigits(rowCurrency)
					: undefined;
		const formatted =
			scale !== undefined ? Decimal.text(decimal, scale) : BigDecimal.format(decimal);
		return `<c r="${reference}"><v>${formatted}</v></c>`;
	}
	const text = typeof value === 'boolean' ? (value ? 'TRUE' : 'FALSE') : String(value);
	return `<c r="${reference}" t="inlineStr"><is><t xml:space="preserve">${xml(text)}</t></is></c>`;
};
const sheetXml = (
	columns: readonly XlsxColumn[],
	rows: readonly { readonly [field: string]: unknown }[]
) => {
	const header = columns
		.map((column, index) => cellXml(`${columnName(index)}1`, column.label ?? column.field))
		.join('');
	const body = rows
		.map((row, rowIndex) =>
			columns
				.map((column, columnIndex) =>
					cellXml(`${columnName(columnIndex)}${rowIndex + 2}`, row[column.field], column, row)
				)
				.join('')
		)
		.map((cells, rowIndex) => `<row r="${rowIndex + 2}">${cells}</row>`)
		.join('');
	return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1">${header}</row>${body}</sheetData></worksheet>`;
};
/** A stored (uncompressed) zip archive of `files`. */
export const zip = (files: readonly { readonly name: string; readonly bytes: Uint8Array }[]) => {
	const local: Uint8Array[] = [];
	const central: Uint8Array[] = [];
	let offset = 0;
	for (const file of files) {
		const name = encoder.encode(file.name);
		const data = file.bytes;
		const crc = crc32(data);
		const header = new Uint8Array(30 + name.length);
		const view = new DataView(header.buffer);
		view.setUint32(0, 0x04034b50, true);
		view.setUint16(4, 20, true);
		view.setUint16(6, 0, true);
		view.setUint16(8, 0, true);
		view.setUint16(10, 0, true);
		view.setUint16(12, 0x21, true);
		view.setUint32(14, crc, true);
		view.setUint32(18, data.length, true);
		view.setUint32(22, data.length, true);
		view.setUint16(26, name.length, true);
		view.setUint16(28, 0, true);
		header.set(name, 30);
		local.push(header, data);
		const entry = new Uint8Array(46 + name.length);
		const entryView = new DataView(entry.buffer);
		entryView.setUint32(0, 0x02014b50, true);
		entryView.setUint16(4, 20, true);
		entryView.setUint16(6, 20, true);
		entryView.setUint16(8, 0, true);
		entryView.setUint16(10, 0, true);
		entryView.setUint16(12, 0, true);
		entryView.setUint16(14, 0x21, true);
		entryView.setUint32(16, crc, true);
		entryView.setUint32(20, data.length, true);
		entryView.setUint32(24, data.length, true);
		entryView.setUint16(28, name.length, true);
		entryView.setUint16(30, 0, true);
		entryView.setUint16(32, 0, true);
		entryView.setUint16(34, 0, true);
		entryView.setUint16(36, 0, true);
		entryView.setUint32(38, 0, true);
		entryView.setUint32(42, offset, true);
		entry.set(name, 46);
		central.push(entry);
		offset += header.length + data.length;
	}
	const directory = central.reduce((size, entry) => size + entry.length, 0);
	const end = new Uint8Array(22);
	const endView = new DataView(end.buffer);
	endView.setUint32(0, 0x06054b50, true);
	endView.setUint16(8, files.length, true);
	endView.setUint16(10, files.length, true);
	endView.setUint32(12, directory, true);
	endView.setUint32(16, offset, true);
	const parts = [...local, ...central, end];
	const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
	let at = 0;
	for (const part of parts) {
		bytes.set(part, at);
		at += part.length;
	}
	return bytes;
};
export type XlsxSheet = {
	readonly name: string;
	readonly columns: readonly XlsxColumn[];
	readonly rows: readonly { readonly [field: string]: unknown }[];
};

/** Multi-sheet XLSX workbook writer: one zip archive containing N worksheets in order. */
export function xlsxMultiSheetWorkbook(sheets: readonly XlsxSheet[]) {
	const safe = sheets.map((s, idx) => ({
		name: xml((s.name.slice(0, 31) || `Sheet${idx + 1}`).replace(/[\\/*?:[\]]/g, '_')),
		columns: s.columns,
		rows: s.rows
	}));
	const overrides = safe
		.map(
			(_, idx) =>
				`<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
		)
		.join('');
	const sheetTags = safe
		.map((s, idx) => `<sheet name="${s.name}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`)
		.join('');
	const sheetRels = safe
		.map(
			(_, idx) =>
				`<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`
		)
		.join('');
	return zip(
		[
			{
				name: '[Content_Types].xml',
				text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${overrides}</Types>`
			},
			{
				name: '_rels/.rels',
				text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`
			},
			{
				name: 'xl/workbook.xml',
				text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetTags}</sheets></workbook>`
			},
			{
				name: 'xl/_rels/workbook.xml.rels',
				text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheetRels}</Relationships>`
			},
			...safe.map((s, idx) => ({
				name: `xl/worksheets/sheet${idx + 1}.xml`,
				text: sheetXml(s.columns, s.rows)
			}))
		].map(({ name, text }) => ({ name, bytes: encoder.encode(text) }))
	);
}

/** The report workbook: one sheet, the columns in the order the page shows them. */
export function xlsxWorkbook(
	name: string,
	columns: readonly XlsxColumn[],
	rows: readonly { readonly [field: string]: unknown }[]
) {
	return xlsxMultiSheetWorkbook([{ name, columns, rows }]);
}

type ReportColumnKind =
	| { readonly kind: 'money'; readonly currency?: string; readonly scale?: number }
	| { readonly kind: 'decimal'; readonly scale?: number }
	| { readonly kind: 'int' | 'number' }
	| {
			readonly kind:
				| 'text'
				| 'currency'
				| 'bool'
				| 'point'
				| 'date'
				| 'instant'
				| 'time'
				| 'period'
				| 'enum'
				| 'state'
				| 'seq'
				| 'sum'
				| 'count'
				| 'json'
				| 'file'
				| 'vector'
				| 'custom'
				| 'ref'
				| 'object'
				| 'union'
				| 'record';
	  };

/** A report's columns as its table declares them: a money or decimal kind writes a number at its scale. */
type ReportColumn = {
	readonly field: string;
	readonly label?: string;
	readonly kind?: ReportColumnKind;
};
const currencyColumnLabel = (field: string) => {
	if (field === 'currency') return 'Currency';
	if (field === 'billed_currency') return 'Invoice currency';
	if (field === 'cost_currency') return 'Cost currency';
	return field;
};
/** Maps report table columns into XLSX columns, appending explicit currency columns for money fields that lack one. */
export function reportColumnsToXlsx(columns: readonly (string | ReportColumn)[]): XlsxColumn[] {
	const existing = new Set<string>();
	const neededCurrencies = new Set<string>();
	const mapped: XlsxColumn[] = columns.map((column) => {
		const { field, label, kind }: ReportColumn =
			typeof column === 'string' ? { field: column } : column;
		existing.add(field);
		if (kind?.kind === 'money') {
			if (kind.currency) {
				neededCurrencies.add(kind.currency);
				return {
					field,
					label: label ?? field,
					format: {
						kind: 'money',
						currencyField: kind.currency,
						...(kind.scale !== undefined ? { scale: kind.scale } : {})
					}
				};
			}
			return {
				field,
				label: label ?? field,
				format: { kind: 'money', scale: kind.scale ?? 2 }
			};
		}
		if (kind?.kind === 'decimal') {
			return {
				field,
				label: label ?? field,
				format: {
					kind: 'number',
					...(kind.scale !== undefined ? { scale: kind.scale } : {})
				}
			};
		}
		if (kind?.kind === 'int' || kind?.kind === 'number') {
			return { field, label: label ?? field, format: { kind: 'number' } };
		}
		return { field, label: label ?? field };
	});
	for (const currencyField of neededCurrencies) {
		if (!existing.has(currencyField)) {
			mapped.push({ field: currencyField, label: currencyColumnLabel(currencyField) });
		}
	}
	return mapped;
}
export function downloadWorkbook(filename: string, bytes: Uint8Array<ArrayBuffer>) {
	download_blob(bytes, {
		name: filename,
		mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
	});
}
/** Downloads `rows` under `columns` as `<name>-<day>.xlsx`. */
export function downloadXlsx(
	name: string,
	day: string,
	columns: readonly (string | ReportColumn)[],
	rows: readonly { readonly [field: string]: unknown }[]
) {
	const bytes = xlsxWorkbook(name, reportColumnsToXlsx(columns), rows);
	downloadWorkbook(`${name}-${day}.xlsx`, bytes);
}
/** A table's toolbar action, `label`, that downloads all its rows: none while it has none. */
export const exportAction = (
	label: string,
	name: string,
	day: string,
	columns: readonly (string | ReportColumn)[],
	rows: readonly { readonly [field: string]: unknown }[] | null
) =>
	rows?.length
		? [
				{
					icon: 'lucide:file-spreadsheet',
					name: label,
					run: () => downloadXlsx(name, day, columns, rows)
				}
			]
		: [];
