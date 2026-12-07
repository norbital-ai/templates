import type { PageContext } from '@norbital-ai/fuselage/page';
import type { Id } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { documentRead, documentSource, orderDocument } from '../../../lib/order-document.js';

/** One order's document as a PDF; a sales document carries the seller's stamp unless `stamp` is off. */
export const orderPdf = (ctx: PageContext, order: Id<'orders'>, stamp: boolean) =>
	Effect.gen(function* () {
		const document = yield* orderDocument(yield* ctx.query(documentRead(order)));
		const source = yield* documentSource(
			{ ...document, stamp: stamp ? document.stamp : null },
			(asset) => ctx.file_bytes(asset)
		);
		const bytes = yield* ctx.preview_pdf(source, { page: 'A4' });
		return { document, bytes: new Uint8Array(bytes) };
	});
