import type { Row } from '@norbital-ai/fuselage';
import en from '../i18n/+messages.js';
import zh from '../i18n/+zh.messages.js';
import { checkReason, type Check, type CheckMessageKey } from './checks.js';
import type { DocumentType } from './document-type.js';
import { corrected, isValueCorrected, valuesOf, written, type Value } from './values.js';

const CATALOG = { en, zh } as const;
const ORDER = { fail: 0, warn: 1, pass: 2 } as const;
export type ReportLanguage = keyof typeof CATALOG;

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

const escape = (value: string) =>
	value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;');

const formatMessage = (template: string, values?: Readonly<Record<string, string>>): string =>
	values === undefined
		? template
		: template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? '');

const row = (cells: readonly string[], widths: readonly number[] = []) =>
	`<tr>${cells.map((cell, index) => `<td${widths[index] === undefined ? '' : ` width="${widths[index]}%"`}>${escape(cell)}</td>`).join('')}</tr>`;
const pair = (cells: readonly string[]) => row(cells, [40, 60]);
const table = (head: readonly string[], rows: readonly string[]) =>
	`<table>${head.length > 0 ? `<thead><tr>${head.map((cell) => `<th>${escape(cell)}</th>`).join('')}</tr></thead>` : ''}<tbody>${rows.join('')}</tbody></table>`;

export type ReportDocument = Pick<
	Row<'documents'>,
	'doc_no' | 'title' | 'status' | 'extracted' | 'corrections' | 'checks' | 'review_note'
> & {
	readonly type: Pick<DocumentType, 'sections'> & { readonly title: string };
	readonly reviewer: string | null;
};

export function report(document: ReportDocument, language: ReportLanguage): string {
	const messages = CATALOG[language];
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
		return written(one, language, words) + (changed ? ' *' : '');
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
		return `<h2>${escape(title)}</h2>${body}`;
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
			? `<p>${escape(messages['check.none'])}</p>`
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
	return `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><title>${escape(name)}</title></head><body>${table([], facts.map(pair))}${sections.join('')}${
		anyCorrected ? `<p>${escape(messages['report.changed'])}</p>` : ''
	}<h2>${escape(messages['tab.checks'])}</h2>${checksHtml}</body></html>`;
}

export const fileName = (document: Pick<ReportDocument, 'doc_no' | 'title'>) =>
	[document.doc_no, document.title?.trim() ?? '']
		.join(' ')
		.replace(/[^\p{L}\p{N}]+/gu, '-')
		.replace(/^-|-$/g, '') || document.doc_no;
