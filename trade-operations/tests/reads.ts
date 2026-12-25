// The reads the pages make, as a test caller makes them: each former declared query is the page's read request
// (`src/lib`) answered under the caller's authority, then the same pure helper the page and the file sync call.
import { BigDecimal, Effect } from 'effect';
import { Decimal, PlainDate, type Id } from '@norbital-ai/fuselage';
import type { Caller } from '@norbital-ai/fuselage-cli/test';
import { readCommission } from '../src/lib/monthly-commission.js';
import { firstOfMonth } from '../src/lib/period.js';
import {
	orderDocument,
	readDocuments,
	type OrderPreviewMode
} from '../src/lib/order-document/order-document.js';
import { stockReads } from '../src/lib/stock-availability.js';
import { commissionLines } from '../src/lib/reports/commission.js';
import {
	tradeGroups,
	type TradeBy,
	type TradeDays,
	type TradeScope
} from '../src/lib/reports/trade.js';
type Reader = Pick<Caller, 'query'>;
export const documentOf = Effect.fnUntraced(function* (
	as: Reader,
	input: { order: Id<'orders'>; mode?: OrderPreviewMode }
) {
	return yield* orderDocument(yield* readDocuments(as, [input.order]), input.order, input.mode);
});
/** Each synced sales order's commission on its agreed lines, under the rule of its day. */
export const commissionOf = Effect.fnUntraced(function* (
	as: Reader,
	input: { order?: Id<'orders'> | null } = {}
) {
	const { orders, commission_rules, pricing_floors, warehouses } = yield* Effect.all(
		{
			orders: as.query.orders({
				name: 'commission',
				where: {
					direction: { eq: 'sales' },
					linked: { eq: true },
					...(input.order ? { id: { eq: input.order } } : {})
				}
			}),
			commission_rules: as.query.commission_rules({ name: 'default' }),
			pricing_floors: as.query.pricing_floors({ name: 'row' }),
			warehouses: as.query.warehouses({ name: 'row' })
		},
		{ concurrency: 'unbounded' }
	);
	return orders.rows.map((order) => {
		const lines = commissionLines(order, {
			rules: commission_rules.rows,
			floors: pricing_floors.rows,
			warehouses: warehouses.rows
		});
		return {
			order: order.id,
			amount: lines.some((line) => line.amount === null)
				? null
				: Decimal.text(BigDecimal.sumAll(lines.flatMap((line) => line.amount ?? [])), 2)
		};
	});
});
/** What was sold or bought in a period, counted one way, as its report asks it. */
export const tradeOf = (
	as: Reader,
	scope: TradeDays & Pick<TradeScope, 'direction' | 'basis'>,
	by: TradeBy = 'party'
) => tradeGroups(as, { ...scope, parties: null }, by).once;
/** Stock and its product identities come from the same snapshot, including commitment-only products. */
export const stockOf = (as: Reader) => Effect.all(stockReads(as), { concurrency: 'unbounded' });
/** A month's commission table, as whoever may read what it is worked out from works it out. */
export const commissionTableOf = Effect.fnUntraced(function* (
	as: Reader,
	input: { period: string; owner?: Id<'sys_user'>; limit?: number }
) {
	const period = firstOfMonth(PlainDate.unsafe(input.period));
	return (yield* readCommission(as, period, {
		owner: input.owner ?? null,
		...(input.limit === undefined ? {} : { limit: input.limit })
	})).rows;
});
