// The reads the pages make, as a test caller makes them: each former declared query is the page's read request
// (`src/lib`) answered under the caller's authority, then the same pure helper the page and the file sync call.
import { BigDecimal, Effect, Schema } from 'effect';
import type { Id, PlainDate } from '@norbital-ai/fuselage';
import type { Typed } from './test-runtime.js';
import { belowInventoryCost, quotationCostRead, quotationScopeRead } from '../src/lib/quotation.js';
import { inventoryCost, inventoryCostRead } from '../src/lib/lot-cost.js';
import { boardRead, completeCommissionBoard, monthOf } from '../src/lib/monthly-commission.js';
import { documentRead, orderDocument } from '../src/lib/order-document/order-document.js';
import { numeric } from '../src/lib/commercial.js';
import {
	logisticsStockAvailabilityRead,
	logisticsStockProductsRead,
	stockAvailabilityRead,
	stockProductsRead
} from '../src/app/operations/warehouse/stock-availability.js';
import {
	arAging,
	commissionCalculation,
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
/** A draft's quotation notices as its page reads them: the lines priced below remaining inventory cost. */
export const quotationOf = Effect.fnUntraced(function* (as: Reader, order: Id<'orders'>) {
	const scope = (yield* as.query(quotationScopeRead(order))).orders.rows[0];
	if (!scope) return yield* new Refusal({ message: 'errors.configuration_missing' });
	const answer = yield* as.query(quotationCostRead(scope));
	return { answer, below_inventory_cost: belowInventoryCost(answer) };
});
export const documentOf = Effect.fnUntraced(function* (as: Reader, input: { order: Id<'orders'> }) {
	return yield* orderDocument(yield* as.query(documentRead([input.order])), input.order);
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
				status: { eq: 'confirmed' },
				...(input.order ? { id: { eq: input.order } } : {})
			},
			fields: reportFields,
			...reportLayers
		},
		pricing_floors: { fields: commissionFloorFields },
		warehouses: { fields: ['group_code'] }
	});
	return yield* Effect.forEach(orders.rows, (order) =>
		commissionCalculation(order, undefined, {
			floors: pricing_floors.rows,
			warehouses: warehouses.rows
		}).pipe(
			Effect.map(({ amount }) => ({
				order: order.id,
				amount:
					amount &&
					new Intl.NumberFormat('en', {
						useGrouping: false,
						minimumFractionDigits: amount.scale,
						maximumFractionDigits: amount.scale
					}).format(numeric(BigDecimal.format(amount)))
			}))
		)
	);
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
/** The stock tab's two reads, as the page makes them: the summed lots and commitments, then the products they name. */
export const stockOf = Effect.fnUntraced(function* (as: Reader, logistics = false) {
	if (logistics) {
		const stock = yield* as.query(logisticsStockAvailabilityRead);
		return { ...stock, ...(yield* as.query(logisticsStockProductsRead(stock))) };
	}
	const stock = yield* as.query(stockAvailabilityRead);
	return { ...stock, ...(yield* as.query(stockProductsRead(stock))) };
});
export const agingOf = Effect.fnUntraced(function* (as: Reader, input: { as_of: PlainDate }) {
	return arAging(yield* readAging(as, input.as_of), input.as_of);
});
export const boardOf = Effect.fnUntraced(function* (
	as: Reader,
	input: { period: string; commercial?: boolean }
) {
	const period = monthOf(input.period);
	const request = boardRead(period, input.commercial);
	return yield* completeCommissionBoard(as, request, yield* as.query(request), period);
});
export const inventoryCostOf = Effect.fnUntraced(function* (
	as: Reader,
	input: Parameters<typeof inventoryCost>[1] & { product: Id<'products'> }
) {
	return inventoryCost(yield* as.query(inventoryCostRead(input.product)), input);
});
