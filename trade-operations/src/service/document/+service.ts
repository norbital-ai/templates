// Pure zero-runtime-dep document template validation, version selection, HTML escaping, and CNY uppercase amount wording service.
import type { Row } from '@norbital-ai/fuselage';

type DocumentTemplate = Row<'document_templates'>;
export type DocumentKind = DocumentTemplate['kind'];

const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const variables = ['reference', 'title', 'agreement', 'version'] as const;

export type DocumentTemplateProblem = 'Agreement required' | 'Unknown variable';

/** Validates a document template body: requires `{agreement}` and only allowed placeholder variables. */
export function documentTemplateProblem(body: string): DocumentTemplateProblem | null {
	if (!body.trim() || !body.includes('{agreement}')) return 'Agreement required';
	for (const [, key] of body.matchAll(/\{([^{}]+)\}/g))
		if (!variables.some((name) => name === key)) return 'Unknown variable';
	return null;
}

/** What a contract preview prints as: a sales contract, or a purchase contract. */
export const contractKind = (direction: Row<'orders'>['direction']): DocumentKind =>
	direction === 'purchasing' ? 'purchase_contract' : 'sales_contract';

/** Newest version first; an upgraded workspace's equal versions order by id. */
export const newestFirst = (
	a: Pick<DocumentTemplate, 'id' | 'version'>,
	b: Pick<DocumentTemplate, 'id' | 'version'>
) => Number(b.version) - Number(a.version) || compareAscii(b.id, a.id);

/** A case's current layout in one language: its newest published version. */
export function currentTemplate<
	T extends Pick<DocumentTemplate, 'id' | 'kind' | 'locale' | 'status' | 'version'>
>(rows: readonly T[], kind: DocumentKind, locale: DocumentTemplate['locale']) {
	return rows
		.filter((row) => row.status === 'published' && row.kind === kind && row.locale === locale)
		.sort(newestFirst)[0];
}

export const escape = (text: string) =>
	text
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;');

export function paragraphs(text: string) {
	return text
		.split('\n')
		.map((line) => `<p>${line ? escape(line) : '<br>'}</p>`)
		.join('');
}

const digits = '零壹贰叁肆伍陆柒捌玖';
const places = ['', '拾', '佰', '仟'];

/** Financial uppercase CNY, from the retained value in fen. Returns `null` when malformed or >= 1e12. */
export function cnyInWords(total: string): string | null {
	const [, sign, integer, cents = ''] = /^(-?)(\d{1,12})(?:\.(\d{1,2}))?$/.exec(total) ?? [];
	if (integer === undefined) return null;
	const whole = integer.padStart(12, '0');
	const fraction = cents.padEnd(2, '0');
	let result = '';
	let zero = false;
	for (let i = 0; i < whole.length; i++) {
		const digit = Number(whole[i]);
		const position = whole.length - i - 1;
		if (digit) {
			if (zero) result += '零';
			result += digits.charAt(digit) + (places[position % 4] ?? '');
		}
		zero = digit === 0 && result !== '';
		if (position % 4 === 0 && /[1-9]/.test(whole.slice(i - 3, i + 1)))
			result += ['', '万', '亿'][position / 4];
	}
	const jiao = Number(fraction[0]);
	const fen = Number(fraction[1]);
	if (!result && !jiao && !fen) return '零元整';
	const yuan = result ? result + '元' : '';
	const jiaoText = jiao ? digits[jiao] + '角' : '';
	const fenText = fen ? (yuan && !jiao ? '零' : '') + digits[fen] + '分' : '整';
	return (sign === '-' ? '负' : '') + yuan + jiaoText + fenText;
}
