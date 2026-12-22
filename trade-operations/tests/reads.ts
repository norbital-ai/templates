// The reads the pages make, as a test caller makes them: each former declared query is the page's read request
// (`src/lib`) answered under the caller's authority, then the same pure helper the page and the file sync call.
import { BigDecimal, Effect } from 'effect';
import { PlainDate, type Id } from '@norbital-ai/fuselage';
import type { Typed } from './test-runtime.js';
import { commissionRead, readCommission } from '../src/lib/monthly-commission.js';
import { firstOfMonth } from '../src/lib/period.js';
import { fixedDecimal } from '../src/lib/purchase-listing.js';
import {
	documentRead,
	orderDocument,
	type OrderPreviewMode
} from '../src/lib/order-document/order-document.js';
import {
	logisticsStockAvailabilityRead,
	stockAvailabilityRead
} from '../src/lib/stock-availability.js';
import { floorFields } from '../src/lib/commercial.js';
import { commissionRuleFields } from '../src/lib/commission-expressions.js';
import { commissionLines, reportFields, reportLayers } from '../src/lib/reports/commission.js';
import {
	tradeGroups,
	type TradeBy,
	type TradeDays,
	type TradeScope
} from '../src/lib/reports/trade.js';
type Reader = Pick<Typed, 'query'>;
export const documentOf = Effect.fnUntraced(function* (
	as: Reader,
	input: { order: Id<'orders'>; mode?: OrderPreviewMode }
) {
	return yield* orderDocument(
		yield* as.query(documentRead([input.order])),
		input.order,
		input.mode
	);
});
/** Each synced sales order's commission on its agreed lines, under the rule of its day. */
export const commissionOf = Effect.fnUntraced(function* (
	as: Reader,
	input: { order?: Id<'orders'> | null } = {}
) {
	const { orders, commission_rules, pricing_floors, warehouses } = yield* as.query({
		orders: {
			where: {
				direction: { eq: 'sales' },
				linked: { eq: true },
				...(input.order ? { id: { eq: input.order } } : {})
			},
			fields: reportFields,
			...reportLayers
		},
		commission_rules: { fields: commissionRuleFields },
		pricing_floors: { fields: floorFields },
		warehouses: { fields: ['group_code'] }
	});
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
				: fixedDecimal(BigDecimal.sumAll(lines.flatMap((line) => line.amount ?? [])), 2)
		};
	});
});
/** What was sold or bought in a period, counted one way, as its report asks it. */
export const tradeOf = (
	as: Reader,
	scope: TradeDays & Pick<TradeScope, 'direction' | 'basis'>,
	by: TradeBy = 'party'
) => {
	const asked = { ...scope, parties: null };
	return tradeGroups(asked, by).read(as, asked);
};
/** Stock and its product identities come from the same snapshot, including commitment-only products. */
export const stockOf = Effect.fnUntraced(function* (as: Reader, logistics = false) {
	if (logistics) return yield* as.query(logisticsStockAvailabilityRead);
	return yield* as.query(stockAvailabilityRead);
});
/** A month's commission table, as the analysis page reads it. */
export const commissionTableOf = Effect.fnUntraced(function* (
	as: Reader,
	input: { period: string; commercial?: boolean; owner?: Id<'sys_user'>; limit?: number }
) {
	const period = firstOfMonth(PlainDate.unsafe(input.period));
	const commercial = input.commercial ?? false;
	const request = commissionRead(period, input.limit);
	return (yield* readCommission(as, request, yield* as.query(request), period, {
		commercial,
		owner: input.owner ?? null
	})).rows;
});
