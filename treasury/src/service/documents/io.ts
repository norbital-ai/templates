import type { AutomationCtx, FileRef } from '@norbital-ai/fuselage';
import { MAX_SINGLE_INFER_FILES } from './+service.js';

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
	for (const page of parsed.kind === 'document' ? parsed.index.no_text : []) {
		if (images.length >= MAX_SINGLE_INFER_FILES) break;
		const picture = yield* ctx.convert.ingest(file, { for: owner, page });
		images.push(...(picture.images ?? []));
	}
	return {
		text:
			parsed.kind === 'document'
				? parsed.html
				: JSON.stringify(parsed.kind === 'sheets' ? parsed.sheets : parsed.json),
		files: images.slice(0, MAX_SINGLE_INFER_FILES)
	};
}
