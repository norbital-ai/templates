// Client PageContext wrappers for trade report period and visible basis selection.
import type { PageContext } from '@norbital-ai/fuselage/page';
import type { Period } from '../../service/period/+service.js';
import {
	availableTradeBases,
	isBuyerOnly,
	type TradeBasis,
	type TradeCatalogAccess,
	type TradeDirection
} from '../../service/trade_reports/+service.js';

/** Which date counts, and the days counted: every one, or the step holding a day (`null` is today). */
export type TradePeriod = Period & { readonly basis: TradeBasis };

const accessOf = (ctx: PageContext): TradeCatalogAccess => ({
	isAdmin: ctx.for('admin') !== null,
	policies: [
		...(ctx.for('manager') !== null ? (['manager'] as const) : []),
		...(ctx.for('finance') !== null ? (['finance'] as const) : []),
		...(ctx.for('sales') !== null ? (['sales'] as const) : []),
		...(ctx.for('sales_all_orders') !== null ? (['sales_all_orders'] as const) : []),
		...(ctx.for('procurement') !== null ? (['procurement'] as const) : []),
		...(ctx.for('procurement_all_orders') !== null ? (['procurement_all_orders'] as const) : [])
	],
	hasPurchaseOrders: ctx.with({ query: { source_purchase_orders: 'row' } }) !== null,
	hasFullPricedOrders:
		ctx.with({
			query: {
				orders: 'report',
				order_lines: 'traded',
				transactions: 'row',
				source_payments: 'row'
			}
		}) !== null,
	hasTradeLines: ctx.with({ query: { trade_lines: 'default' } }) !== null
});

/** Whoever only buys: they see no sales, nor what customers owe. */
export const buysOnly = (ctx: PageContext) => isBuyerOnly(accessOf(ctx));

/** The dates the reader's lines can be counted by: orders with their prices, and the documents their policies read. */
export const basesFor = (ctx: PageContext, direction: TradeDirection): readonly TradeBasis[] =>
	availableTradeBases(accessOf(ctx), direction);
