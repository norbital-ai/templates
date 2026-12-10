// A document as a printed page: its values, its checks and the decision, in headings and tables the converter lays out.
import type { Row } from '@norbital-ai/fuselage';
import type { Check } from './checks.js';
import type { DocumentType } from './document-type.js';
import { corrected, valuesOf, written, type Value } from './values.js';

const WORDS = {
	en: {
		type: 'Document type',
		status: 'Status',
		needs_review: 'To review',
		approved: 'Approved',
		rejected: 'Rejected',
		reading: 'Being read',
		failed: 'Not read',
		decided: 'Decided by',
		note: 'Note',
		checks: 'Checks',
		pass: 'Passed',
		warn: 'Look again',
		fail: 'Failed',
		yes: 'Yes',
		no: 'No',
		changed: 'Values marked * were corrected by a person.',
		missing: 'Not found',
		unlisted: 'Not listed',
		against: 'against'
	},
	zh: {
		type: '文档类型',
		status: '状态',
		needs_review: '待审核',
		approved: '已批准',
		rejected: '已拒绝',
		reading: '读取中',
		failed: '未能读取',
		decided: '审核人',
		note: '备注',
		checks: '检查',
		pass: '通过',
		warn: '请再看',
		fail: '未通过',
		yes: '是',
		no: '否',
		changed: '标 * 的值由人工更正。',
		missing: '未找到',
		unlisted: '不在表中',
		against: '对照'
	}
} as const;
const ORDER = { fail: 0, warn: 1, pass: 2 } as const;
export type ReportLanguage = keyof typeof WORDS;

const escape = (value: string) =>
	value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const row = (cells: readonly string[], widths: readonly number[] = []) =>
	`<tr>${cells.map((cell, index) => `<td${widths[index] === undefined ? '' : ` width="${widths[index]}%"`}>${escape(cell)}</td>`).join('')}</tr>`;
/** A name and what it is. */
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
	const words = WORDS[language];
	const corrections = document.corrections ?? [];
	const shown = (one: Value) =>
		written(one, language, words) + (corrections.some(({ path }) => path === one.path) ? ' *' : '');

	const values = valuesOf(document.type.sections, corrected(document.extracted, corrections));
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
	const why = ({ problem, detail, code, read, reference }: Check) =>
		problem === 'no_value' || problem === 'no_code'
			? words.missing
			: problem === 'not_listed'
				? `${code ?? ''} ${words.unlisted}`
				: read != null && reference != null
					? `${read} ${words.against} ${reference}`
					: (detail ?? '');
	const name = document.title === null ? document.doc_no : `${document.doc_no} · ${document.title}`;
	const facts = [
		[words.type, document.type.title],
		[words.status, words[document.status]],
		...(document.reviewer === null ? [] : [[words.decided, document.reviewer]]),
		...(document.review_note ? [[words.note, document.review_note]] : [])
	];
	// the converter prints the `<title>` as the page's heading
	return `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><title>${escape(name)}</title></head><body>${table([], facts.map(pair))}${sections.join('')}${
		corrections.length > 0 ? `<p>${escape(words.changed)}</p>` : ''
	}<h2>${escape(words.checks)}</h2>${table(
		[],
		(document.checks ?? [])
			.toSorted((a, b) => ORDER[a.status] - ORDER[b.status])
			.map((check) => row([words[check.status], check.name, why(check)], [15, 45, 40]))
	)}</body></html>`;
}

/** A name a file system takes. */
export const fileName = (document: Pick<ReportDocument, 'doc_no' | 'title'>) =>
	[document.doc_no, document.title ?? '']
		.join(' ')
		.replace(/[^\p{L}\p{N}]+/gu, '-')
		.replace(/^-|-$/g, '');
