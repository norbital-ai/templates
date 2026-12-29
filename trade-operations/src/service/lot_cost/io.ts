// Thin `Reader` query adapter for a product's remaining inventory lots.
import type { Id } from '@norbital-ai/fuselage';
import type { Reader } from '../reads/io.js';

/** The remaining lots of one product a floor is compared with. */
export const inventoryReads = <E>(ctx: Reader<E>, product: Id<'products'>) => ({
	products: ctx.query.products({ name: 'stock', where: { id: { eq: product } }, limit: 1 }),
	lots: ctx.query.stock_snapshots({
		name: 'row',
		where: { product: { eq: product } },
		limit: 10_000
	})
});
