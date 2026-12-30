// Client PageContext read helper for the pricing floor monthly book.
import type { CurrencyCode } from '@norbital-ai/fuselage';
import type { PageContextFor } from '@norbital-ai/fuselage/page';
import { priceBookFilter } from '../service/price_book/+service.js';

/** One month's dated book in one currency, and each product it prices once (not once per price). */
export const priceBookReads = (
	ctx: PageContextFor<{ query: { pricing_floors: 'prices'; products: 'default' } }>,
	group: string,
	currency: CurrencyCode,
	month: string
) => {
	const book = priceBookFilter(group, currency, month);
	return {
		pricing_floors: ctx.query.pricing_floors({
			name: 'prices',
			where: book,
			order_by: { effective_on: 'asc' },
			limit: 10_000
		}),
		products: ctx.query.products({
			name: 'default',
			where: { pricing_floors: { some: book } },
			limit: 10_000,
			omit: ['source', 'pricing_floors']
		})
	};
};
