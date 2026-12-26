import type { AutomationCtx, FileRef, ValueOf } from '@norbital-ai/fuselage';

export const DEFAULT_PO_DOCUMENT_KIND = 'purchase_order' as const;

export const PRINTED = {
	kind: 'object',
	many: true,
	optional: true,
	fields: {
		field: { kind: 'text' },
		page: { kind: 'int', optional: true },
		text: { kind: 'text' }
	}
} as const;
export type Printed = NonNullable<ValueOf<typeof PRINTED>>[number];
export const CITE =
	'For every value you give, add an entry to `printed`: the name of its field, the page it is printed on, and the words there, copied.';

export const blank = <V>(current: V | null, value: V | null | undefined) =>
	(current === null || current === '') && value != null ? value : current;

const MAX_SINGLE_INFER_FILES = 16;

export function* documentSource(
	file: FileRef,
	owner:
		| 'bank_document_read'
		| 'facility_form_read'
		| 'purchase_order_read'
		| 'fx_document_read'
		| 'fx_proposal_read',
	ctx: AutomationCtx
) {
	const parsed = yield* ctx.convert.ingest(file, { for: owner, pictures: true });
	const images = [...(parsed.images ?? [])];
	if (
		parsed.kind === 'document' &&
		parsed.index.no_text !== undefined &&
		images.length < MAX_SINGLE_INFER_FILES
	) {
		const pages = parsed.index.no_text.includes('…')
			? Array.from({ length: parsed.index.pages }, (_, i) => i + 1)
			: parsed.index.no_text.split(', ').flatMap((range) => {
					const [first = 1, last = first] = range.split('–').map(Number);
					return Array.from({ length: last - first + 1 }, (_, i) => first + i);
				});
		for (const page of pages) {
			if (images.length >= MAX_SINGLE_INFER_FILES) break;
			const picture = yield* ctx.convert.ingest(file, { for: owner, page });
			images.push(...(picture.images ?? []));
		}
	}
	return {
		text: parsed.kind === 'document' ? parsed.html : JSON.stringify(parsed.json),
		files: images.slice(0, MAX_SINGLE_INFER_FILES)
	};
}
