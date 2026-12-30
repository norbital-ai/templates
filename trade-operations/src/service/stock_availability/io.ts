// Thin `Reader` query adapter for live stock availability, open lines, and Kingdee commitments.
import type { Id } from '@norbital-ai/fuselage';
import type { ReaderFor } from '../reads/io.js';
import { ledgersRead, openLinesRead } from './+service.js';

export type StockFullReader<E> = ReaderFor<
	E,
	{
		sys_integration: 'default';
		products: 'stock';
		commercial_settings: 'logistics';
		warehouses: 'row';
		stock_snapshots: 'row';
		order_lines: 'schedule';
		source_stock_commitments: 'default';
	}
>;

export function stockReads<E>(ctx: StockFullReader<E>, products?: readonly Id<'products'>[]) {
	return {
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
		source_stock_commitments: ctx.query.source_stock_commitments({
			name: 'default',
			limit: 1000
		})
	};
}
