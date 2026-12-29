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

const accessOf = (ctx: PageContext): TradeCatalogAccess => {
	const { catalog } = ctx;
	return {
		isAdmin: ctx.actor?.kind === 'member' && ctx.actor.admin,
		policies: ctx.policies,
		hasPurchaseOrders: Boolean(catalog?.source_purchase_orders),
		hasFullPricedOrders: Boolean(
			catalog?.orders &&
			catalog.orders.query === undefined &&
			catalog.order_lines &&
			catalog.order_lines.query === undefined &&
			catalog.transactions &&
			catalog.source_payments
		),
		hasTradeLines: Boolean(catalog?.trade_lines && catalog.trade_lines.query === undefined)
	};
};

/** Whoever only buys: they see no sales, nor what customers owe. */
export const buysOnly = (ctx: PageContext) => isBuyerOnly(accessOf(ctx));

/** The dates the reader's lines can be counted by: orders with their prices, and the documents their policies read. */
export const basesFor = (ctx: PageContext, direction: TradeDirection): readonly TradeBasis[] =>
	availableTradeBases(accessOf(ctx), direction);
