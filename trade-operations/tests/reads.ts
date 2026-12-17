// The reads the pages make, as a test caller makes them: each former declared query is the page's read request
// (`src/lib`) answered under the caller's authority, then the same pure helper the page and the file sync call.
import { BigDecimal, Effect, Schema } from 'effect';
import type { Id, PlainDate } from '@norbital-ai/fuselage';
import type { Typed } from './test-runtime.js';
import { inventoryCost, inventoryCostRead } from '../src/lib/lot-cost.js';
import { commissionRead, monthOf, readCommission } from '../src/lib/monthly-commission.js';
import { fixedDecimal } from '../src/lib/purchase-listing.js';
import {
	documentRead,
	orderDocument,
	type OrderPreviewMode
} from '../src/lib/order-document/order-document.js';
import { numeric } from '../src/lib/commercial.js';
import {
	logisticsStockAvailabilityRead,
	stockAvailabilityRead
} from '../src/lib/stock-availability.js';
import {
	arAging,
	commissionLines,
	commissionFloorFields,
	commercialSalesRead,
	readAging,
	readSalesAnalysis,
	reportFields,
	reportLayers,
	salesDetail,
	type SalesBasis
} from '../src/lib/reports.js';
type Reader = Pick<Typed, 'query'>;
/** The message key a page's helper refuses with. */
class Refusal extends Schema.TaggedError<Refusal>()('Refusal', { message: Schema.String }) {}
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
/** Each synced sales order's commission on its agreed lines, under the rule it was synced with. */
export const commissionOf = Effect.fnUntraced(function* (
	as: Reader,
	input: { order?: Id<'orders'> | null } = {}
) {
	const { orders, pricing_floors, warehouses } = yield* as.query({
		orders: {
			where: {
				direction: { eq: 'sales' },
				linked: { eq: true },
				...(input.order ? { id: { eq: input.order } } : {})
			},
			fields: reportFields,
			...reportLayers
		},
		pricing_floors: { fields: commissionFloorFields },
		warehouses: { fields: ['group_code'] }
	});
	return orders.rows.map((order) => {
		const lines = commissionLines(order, undefined, {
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
export const salesDetailOf = Effect.fnUntraced(function* (
	as: Reader,
	range: { from?: PlainDate | null; to?: PlainDate | null } = {}
) {
	if (range.from && range.to && range.from > range.to)
		return yield* new Refusal({ message: 'errors.report_range' });
	return salesDetail(yield* as.query(commercialSalesRead), range);
});
/** The sales lines of a range on one basis, as the analysis page reads them, without its billing or purchase chain. */
export const salesOf = (
	as: Reader,
	range: { from: PlainDate | null; to: PlainDate | null; basis: SalesBasis },
	commercial = false
) => readSalesAnalysis(as, range, commercial, { collection: false, purchases: false });
/** Stock and its product identities come from the same snapshot, including commitment-only products. */
export const stockOf = Effect.fnUntraced(function* (as: Reader, logistics = false) {
	if (logistics) return yield* as.query(logisticsStockAvailabilityRead);
	return yield* as.query(stockAvailabilityRead);
});
export const agingOf = Effect.fnUntraced(function* (as: Reader, input: { as_of: PlainDate }) {
	return arAging(yield* readAging(as, input.as_of), input.as_of);
});
/** A month's commission table, as the analysis page reads it. */
export const commissionTableOf = Effect.fnUntraced(function* (
	as: Reader,
	input: { period: string; commercial?: boolean; limit?: number }
) {
	const period = monthOf(input.period);
	const commercial = input.commercial ?? false;
	const request = commissionRead(period, commercial, input.limit);
	return yield* readCommission(as, request, yield* as.query(request), period, commercial);
});
export const inventoryCostOf = Effect.fnUntraced(function* (
	as: Reader,
	input: Parameters<typeof inventoryCost>[1] & { product: Id<'products'> }
) {
	return inventoryCost(yield* as.query(inventoryCostRead(input.product)), input);
});
