// Direct-import formal verification of document reader grounding, value sanitization, person-place retention, and titling.
import type { DocumentType } from '../document_type/+service.ts';
import {
	answerSchema,
	boxBetween,
	checkPath,
	isUserReadableFailure,
	keptPlaces,
	prompt,
	reading,
	sanitizeValues,
	selectPagesToPicture,
	titleOf,
	type Place,
	type ReadFile
} from './+service.ts';

type GroundingMode = 'quoted_text' | 'ungrounded_quote' | 'unreadable_page';
type FileState = 'kept' | 'deleted';

let groundingMode: GroundingMode = 'quoted_text';
let fileState: FileState = 'kept';

export function setReadingCase(gm: GroundingMode, fs: FileState) {
	groundingMode = gm;
	fileState = fs;
}

const FILE_ID = 'file-1';
const DOC_TYPE: DocumentType & { readonly guidance: string | null } = {
	sections: [
		{
			key: 'header',
			title: 'Header',
			repeats: false,
			fields: [
				{ key: 'vendor', title: 'Vendor', type: 'text', required: true },
				{ key: 'total', title: 'Total', type: 'number', required: true }
			]
		}
	],
	named_by: ['header.vendor'],
	guidance: 'Read carefully.',
	rules: null,
	lookups: null,
	semantic_checks: [{ name: 'Signed', question: 'Is it signed?', severity: 'error' }]
};

/** Reader sanitizes coerced types, grounds semantic passes on readable pages, keeps person marks on live files, and titles reliably. */
export function readingGroundingAndRetentionSound() {
	const files: readonly ReadFile[] = [
		{
			id: FILE_ID,
			title: 'invoice.pdf',
			pages: 1,
			text: 'Acme Corp Total 42 Signed by CEO',
			pictured: []
		}
	];
	const schema = answerSchema(DOC_TYPE);
	if (typeof schema !== 'object' || schema === null) return false;
	const promptText = prompt('Invoice', DOC_TYPE, files, []);
	if (!promptText.includes('Is it signed?')) return false;

	const sanitized = sanitizeValues(DOC_TYPE.sections, {
		header: { vendor: 123, total: '42.5' }
	});
	if (typeof sanitized !== 'object' || sanitized === null || !('header' in sanitized)) return false;

	const quote = groundingMode === 'ungrounded_quote' ? 'Hallucinated' : 'Signed by CEO';
	const result = reading(
		{
			values: { header: { vendor: 'Acme Corp', total: '42' } },
			places: [{ path: 'header.total', file: 1, page: 1, quote: 'Total 42' }],
			answers: [{ name: 'Signed', answer: 'yes', finding: 'Signed', file: 1, page: 1, quote }],
			unreadable:
				groundingMode === 'unreadable_page' ? [{ file: 1, page: 1, reason: 'blurry' }] : []
		},
		DOC_TYPE,
		files
	);

	const semantic = result.checks.find((c) => c.kind === 'semantic');
	if (semantic === undefined) return false;
	if (groundingMode === 'quoted_text' && semantic.status !== 'pass') return false;
	if (groundingMode !== 'quoted_text' && semantic.problem !== 'no_evidence') return false;
	if (checkPath('Signed') !== 'check:Signed') return false;

	const personMark: Place = {
		path: 'header.total',
		file: FILE_ID,
		page: 1,
		by: 'person',
		quote: 'Total 42'
	};
	const kept = keptPlaces(result.places, [personMark], fileState === 'kept' ? files : []);
	const keptTotal = kept.find((p) => p.path === 'header.total');
	if (fileState === 'kept' && keptTotal?.by !== 'person') return false;
	if (fileState === 'deleted' && keptTotal?.by === 'person') return false;

	const titled = titleOf(DOC_TYPE, result.values, files);
	const fallback = titleOf(DOC_TYPE, {}, files);
	if (titled !== 'Acme Corp' || fallback !== 'invoice') return false;

	const drawn = boxBetween(
		{ left: 10, top: 20, width: 100, height: 200 },
		{ x: 60, y: 120 },
		{ x: 20, y: 40 }
	);
	if (
		drawn === null ||
		drawn.x < 0 ||
		drawn.y < 0 ||
		drawn.x + drawn.w > 1 ||
		drawn.y + drawn.h > 1
	)
		return false;
	if (
		boxBetween(
			{ left: 0, top: 0, width: 100, height: 100 },
			{ x: 10, y: 10 },
			{ x: 10.1, y: 10.1 }
		) !== null
	)
		return false;

	const smallPages = selectPagesToPicture('application/pdf', 3, [2], 2);
	const largePages = selectPagesToPicture('application/pdf', 20, [4, 9], 5);
	const nonPdfPages = selectPagesToPicture('text/plain', 3, [1], 5);
	if (smallPages.length !== 2 || largePages.length !== 2 || nonPdfPages.length !== 0) return false;

	return (
		!isUserReadableFailure('Unavailable') &&
		!isUserReadableFailure('FacilityFailure', 'timeout') &&
		isUserReadableFailure('FacilityFailure', 'unsupported') &&
		isUserReadableFailure('ParseError')
	);
}
