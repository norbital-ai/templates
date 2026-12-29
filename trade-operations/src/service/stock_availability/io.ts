// Thin `Reader` query adapter for live stock availability, open lines, and Kingdee commitments.
import type { Id } from '@norbital-ai/fuselage';
import type { Reader } from '../reads/io.js';
import { ledgersRead, openLinesRead } from './+service.js';

export const stockReads = <E>(
	ctx: Reader<E>,
	products?: readonly Id<'products'>[],
	commitmentsQuery: 'default' | 'summary' = 'default'
) => ({
	sys_integration: ctx.query.sys_integration(ledgersRead),
	products: ctx.query.products({
		name: 'stock',
		...(products ? { where: { id: { in: products } } } : {}),
		limit: 10_000
	}),
	commercial_settings: ctx.query.commercial_settings({
		name: 'logistics',
		where: { code: { eq: 'default' } },
		limit: 1
	}),
	warehouses: ctx.query.warehouses({ name: 'row', limit: 10_000 }),
	stock_snapshots: ctx.query.stock_snapshots({
		name: 'row',
		...(products ? { where: { product: { in: products } } } : {}),
		aggregate: { by: ['source', 'product', 'warehouse', 'unit'], sum: ['on_hand'] },
		limit: 10_000
	}),
	order_lines: ctx.query.order_lines({
		...openLinesRead,
		where: { ...openLinesRead.where, ...(products ? { product: { in: products } } : {}) },
		as_of: 'approved'
	}),
	source_stock_commitments:
		commitmentsQuery === 'summary'
			? ctx.query.source_stock_commitments({ name: 'summary', limit: 1000 })
			: ctx.query.source_stock_commitments({ name: 'default', limit: 1000 })
});
