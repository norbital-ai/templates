import type { PlainDate } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import type { PeriodStep } from '../../../lib/order-period.js';
import { tradeBases, type TradeBasis, type TradeDirection } from '../../../lib/reports/trade.js';

/** Which date counts, how long the period is, and a day inside it; `null` is today. */
export type TradePeriod = {
	readonly basis: TradeBasis;
	readonly step: PeriodStep;
	readonly on: PlainDate | null;
};

/** Whoever only buys: they see no sales, nor what customers owe. */
export const buysOnly = (ctx: PageContext) =>
	Boolean(ctx.catalog?.source_purchase_orders && !ctx.catalog.source_receivables) &&
	!(ctx.actor?.kind === 'member' && ctx.actor.admin) &&
	!ctx.policies.some((policy) => ['sales', 'manager', 'finance'].includes(policy));

/** The dates the reader's lines can be counted by: orders with their prices, and the documents their policies read. */
export const basesFor = (ctx: PageContext, direction: TradeDirection): readonly TradeBasis[] => {
	const { catalog } = ctx;
	if (direction === 'sales' && buysOnly(ctx)) return [];
	const priced = Boolean(
		catalog?.orders &&
		catalog.orders.output === undefined &&
		catalog.order_lines &&
		catalog.order_lines.output === undefined &&
		catalog.transactions &&
		catalog.source_payments
	);
	const documents =
		Boolean(catalog?.trade_lines && catalog.trade_lines.output === undefined) &&
		!(direction === 'sales' && buysOnly(ctx));
	const ordered = direction === 'sales' ? priced : Boolean(catalog?.source_purchase_orders);
	return tradeBases.filter((basis) => (basis === 'order' ? ordered : documents));
};
