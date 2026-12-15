import type { PageContext } from '@norbital-ai/fuselage/page';
import type { Id, ReadAnswer } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import {
	documentRead,
	documentSource,
	orderDocument,
	type OrderPreviewMode
} from '../../../lib/order-document/order-document.js';

/** One order's document as a PDF, from its `documentRead`; a sales document carries the seller's stamp unless `stamp` is off. */
export const orderPdf = (
	ctx: PageContext,
	answer: ReadAnswer<ReturnType<typeof documentRead>>,
	order: Id<'orders'>,
	stamp: boolean,
	mode: OrderPreviewMode
) =>
	Effect.gen(function* () {
		const document = yield* orderDocument(answer, order, mode);
		const source = yield* documentSource(
			{ ...document, stamp: stamp ? document.stamp : null },
			(asset) => ctx.file_bytes(asset)
		);
		const bytes = yield* ctx.preview_pdf(source, { page: 'A4' });
		return { document, bytes: new Uint8Array(bytes) };
	});
