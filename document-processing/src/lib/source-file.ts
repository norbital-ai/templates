import type { IngestSheet } from '@norbital-ai/fuselage';

export const SOURCE_FILE = {
	kind: 'file',
	accept: [
		'application/pdf',
		'image/jpeg',
		'image/png',
		'text/plain',
		'text/csv',
		'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
		'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
	],
	max: '20MiB'
} as const;

export const escapeHtml = (value: string) =>
	value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;');

type Sheet = Pick<IngestSheet, 'name' | 'columns' | 'rows'>;

const cells = (row: Sheet['rows'][number], tag: 'td' | 'th') =>
	`<tr>${row.map((cell) => `<${tag}>${escapeHtml(String(cell ?? ''))}</${tag}>`).join('')}</tr>`;

export const sheetHtml = ({ name, columns, rows }: Sheet) =>
	`<h3>${escapeHtml(name)}</h3><table>${cells(columns, 'th')}${rows.map((row) => cells(row, 'td')).join('')}</table>`;

export function parseCsvSheet(text: string, name: string): Sheet {
	const rows: string[][] = [];
	let current: string[] = [];
	let cell = '';
	let quoted = false;
	const input = text.replace(/^\uFEFF/, '');

	for (let i = 0; i < input.length; i++) {
		const ch = input[i];
		if (quoted) {
			if (ch === '"' && input[i + 1] === '"') {
				cell += '"';
				i += 1;
			} else if (ch === '"') {
				quoted = false;
			} else {
				cell += ch;
			}
			continue;
		}
		if (ch === '"') {
			quoted = true;
		} else if (ch === ',') {
			current.push(cell);
			cell = '';
		} else if (ch === '\r' || ch === '\n') {
			if (ch === '\r' && input[i + 1] === '\n') i += 1;
			current.push(cell);
			if (current.some((value) => value !== '')) rows.push(current);
			current = [];
			cell = '';
		} else {
			cell += ch;
		}
	}
	if (cell !== '' || current.length > 0) {
		current.push(cell);
		if (current.some((value) => value !== '')) rows.push(current);
	}
	const [header = [], ...body] = rows;
	return { name, columns: header, rows: body };
}
