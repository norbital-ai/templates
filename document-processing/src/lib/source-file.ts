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
