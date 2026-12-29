// Direct-import formal verification of `./+service.ts` (template validation, version selection, HTML escaping, CNY words).
import type { Id } from '@norbital-ai/fuselage/pure';
import {
	cnyInWords,
	contractKind,
	currentTemplate,
	documentTemplateProblem,
	escape,
	newestFirst,
	paragraphs
} from './+service.ts';

type BodyCase = 'valid' | 'missing_agreement' | 'unknown_var';
type AmountCase = '0' | '100.50' | '-12.05' | 'bad';
type Dir = 'sales' | 'purchasing';

let bodyCase: BodyCase = 'valid';
let amountCase: AmountCase = '100.50';
let dir: Dir = 'sales';

export function setDocumentCase(b: BodyCase, a: AmountCase, d: Dir) {
	bodyCase = b;
	amountCase = a;
	dir = d;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

/** Template validator accepts only allowed variables with `{agreement}`, selector picks newest published, and HTML escapes safely. */
export function templateValidationSelectionAndCnySound() {
	const body =
		bodyCase === 'valid'
			? '{title}\n{agreement}\n{reference} v{version}'
			: bodyCase === 'missing_agreement'
				? '{title} only'
				: '{agreement} {bogus}';
	const problem = documentTemplateProblem(body);
	if (bodyCase === 'valid' && problem !== null) return false;
	if (bodyCase === 'missing_agreement' && problem !== 'Agreement required') return false;
	if (bodyCase === 'unknown_var' && problem !== 'Unknown variable') return false;

	const kind = contractKind(dir);
	if (kind !== (dir === 'purchasing' ? 'purchase_contract' : 'sales_contract')) return false;

	const rows = [
		{
			id: testId<'document_templates'>('t1'),
			kind,
			locale: 'zh' as const,
			status: 'published' as const,
			version: '1'
		},
		{
			id: testId<'document_templates'>('t2'),
			kind,
			locale: 'zh' as const,
			status: 'published' as const,
			version: '2'
		},
		{
			id: testId<'document_templates'>('t3'),
			kind,
			locale: 'zh' as const,
			status: 'draft' as const,
			version: '3'
		}
	];
	const picked = currentTemplate(rows, kind, 'zh');
	if (picked?.version !== '2') return false;
	const [r0, r1] = rows;
	if (!r0 || !r1 || newestFirst(r0, r1) <= 0) return false;

	const esc = escape('<script>&"\'');
	if (esc.includes('<') || esc.includes('>')) return false;
	if (paragraphs('a\n\nb') !== '<p>a</p><p><br></p><p>b</p>') return false;

	const words = cnyInWords(amountCase);
	if (amountCase === '0') return words === '零元整';
	if (amountCase === '100.50') return words === '壹佰元伍角整';
	if (amountCase === '-12.05') return words === '负壹拾贰元零伍分';
	return words === null;
}
