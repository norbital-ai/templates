import type { Row } from '@norbital-ai/fuselage';
import { checkReason, type CheckMessageKey } from '../checks/+service.ts';
import type { DocumentType } from '../document_type/+service.ts';
import { escapeHtml } from '../source_file/+service.ts';
import {
	corrected,
	isValidIsoDate,
	isValueCorrected,
	valuesOf,
	type Value
} from '../values/+service.ts';

const ORDER = { fail: 0, warn: 1, pass: 2 } as const;

export type ReportLanguage = 'en' | 'zh';

const STATUS_KEY = {
	needs_review: 'models.documents.fields.status.needs_review',
	approved: 'models.documents.fields.status.approved',
	rejected: 'models.documents.fields.status.rejected',
	reading: 'models.documents.fields.status.reading',
	failed: 'models.documents.fields.status.failed'
} as const;

const CHECK_STATUS_KEY = {
	pass: 'report.pass',
	warn: 'type.warning',
	fail: 'type.error'
} as const;

export type ReportMessageKey =
	| CheckMessageKey
	| (typeof STATUS_KEY)[keyof typeof STATUS_KEY]
	| (typeof CHECK_STATUS_KEY)[keyof typeof CHECK_STATUS_KEY]
	| 'values.yes'
	| 'values.no'
	| 'models.documents.fields.document_type_id'
	| 'models.documents.fields.status'
	| 'models.documents.fields.reviewed_by'
	| 'models.documents.fields.review_note'
	| 'check.none'
	| 'report.changed'
	| 'tab.checks';

export type ReportMessages = Readonly<Record<ReportMessageKey, string>>;

const EN_MONTHS = [
	'Jan',
	'Feb',
	'Mar',
	'Apr',
	'May',
	'Jun',
	'Jul',
	'Aug',
	'Sep',
	'Oct',
	'Nov',
	'Dec'
] as const;

function formatNumber(value: number): string {
	if (!Number.isFinite(value)) return '—';
	const negative = value < 0;
	const abs = Math.abs(value);
	const fixed = abs >= 1e21 ? String(abs) : abs.toFixed(10).replace(/\.?0+$/, '');
	const [intPart = '0', fracPart] = fixed.split('.');
	const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
	const sign = negative && fixed !== '0' ? '-' : '';
	return fracPart === undefined ? `${sign}${grouped}` : `${sign}${grouped}.${fracPart}`;
}

function formatIsoDate(value: string, language: ReportLanguage): string {
	const [y = '', m = '', d = ''] = value.split('-');
	const year = Number(y);
	const month = Number(m);
	const day = Number(d);
	if (language === 'zh') return `${year}年${month}月${day}日`;
	const monthName = EN_MONTHS[month - 1];
	return monthName === undefined ? value : `${monthName} ${day}, ${year}`;
}

function writtenDeterministic(
	{ value, field }: Pick<Value, 'value' | 'field'>,
	language: ReportLanguage,
	words: { readonly yes: string; readonly no: string }
): string {
	if (value === null) return '—';
	if (typeof value === 'boolean') return value ? words.yes : words.no;
	if (typeof value === 'object') return JSON.stringify(value);
	const text =
		typeof value === 'number'
			? formatNumber(value)
			: field.type === 'date' && isValidIsoDate(value)
				? formatIsoDate(value, language)
				: value;
	return field.unit ? `${text} ${field.unit}` : text;
}

const formatMessage = (template: string, values?: Readonly<Record<string, string>>): string =>
	values === undefined
		? template
		: template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? '');

const row = (cells: readonly string[], widths: readonly number[] = []) =>
	`<tr>${cells.map((cell, index) => `<td${widths[index] === undefined ? '' : ` width="${widths[index]}%"`}>${escapeHtml(cell)}</td>`).join('')}</tr>`;
const pair = (cells: readonly string[]) => row(cells, [40, 60]);
const table = (head: readonly string[], rows: readonly string[]) =>
	`<table>${head.length > 0 ? `<thead><tr>${head.map((cell) => `<th>${escapeHtml(cell)}</th>`).join('')}</tr></thead>` : ''}<tbody>${rows.join('')}</tbody></table>`;

export type ReportDocument = Pick<
	Row<'documents'>,
	'doc_no' | 'title' | 'status' | 'extracted' | 'corrections' | 'checks' | 'review_note'
> & {
	readonly type: Pick<DocumentType, 'sections'> & { readonly title: string };
	readonly reviewer: string | null;
};

export function report(
	document: ReportDocument,
	language: ReportLanguage,
	messages: ReportMessages
): string {
	const translate = (
		key: CheckMessageKey,
		values?: { readonly code: string; readonly read: string; readonly reference: string }
	) => formatMessage(messages[key], values);
	const corrections = document.corrections ?? [];
	const words = { yes: messages['values.yes'], no: messages['values.no'] };

	const values = valuesOf(document.type.sections, corrected(document.extracted, corrections));
	let anyCorrected = false;
	const shown = (one: Value) => {
		const changed = isValueCorrected(one, document.extracted, corrections);
		if (changed) anyCorrected = true;
		return writtenDeterministic(one, language, words) + (changed ? ' *' : '');
	};

	const sections = [...Map.groupBy(values, (one) => one.section)].map(([title, held]) => {
		const lines = Map.groupBy(held, (one) => one.line);
		const [first] = lines.values();
		const body = lines.has(null)
			? table(
					[],
					held.map((one) => pair([one.field.title, shown(one)]))
				)
			: table(
					(first ?? []).map((one) => one.field.title),
					[...lines.values()].map((line) => row(line.map(shown)))
				);
		return `<h2>${escapeHtml(title)}</h2>${body}`;
	});

	const trimmedTitle = document.title?.trim() ?? '';
	const name = trimmedTitle === '' ? document.doc_no : `${document.doc_no} · ${trimmedTitle}`;
	const facts = [
		[messages['models.documents.fields.document_type_id'], document.type.title],
		[messages['models.documents.fields.status'], messages[STATUS_KEY[document.status]]],
		...(document.reviewer === null
			? []
			: [[messages['models.documents.fields.reviewed_by'], document.reviewer]]),
		...(document.review_note?.trim()
			? [[messages['models.documents.fields.review_note'], document.review_note.trim()]]
			: [])
	];
	const checks = document.checks ?? [];
	const checksHtml =
		checks.length === 0
			? `<p>${escapeHtml(messages['check.none'])}</p>`
			: table(
					[],
					checks
						.toSorted((a, b) => ORDER[a.status] - ORDER[b.status])
						.map((check) =>
							row(
								[
									messages[CHECK_STATUS_KEY[check.status]],
									check.name,
									checkReason(check, translate)
								],
								[15, 45, 40]
							)
						)
				);
	// the converter prints the `<title>` as the page's heading
	return `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><title>${escapeHtml(name)}</title></head><body>${table([], facts.map(pair))}${sections.join('')}${
		anyCorrected ? `<p>${escapeHtml(messages['report.changed'])}</p>` : ''
	}<h2>${escapeHtml(messages['tab.checks'])}</h2>${checksHtml}</body></html>`;
}

export const fileName = (document: Pick<ReportDocument, 'doc_no' | 'title'>) =>
	[document.doc_no, document.title?.trim() ?? '']
		.join(' ')
		.replace(/[^\p{L}\p{N}]+/gu, '-')
		.replace(/^-|-$/g, '') || document.doc_no;
