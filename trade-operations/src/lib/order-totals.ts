import { Decimal, type PlainDate, type ReadAnswer, type Row } from '@norbital-ai/fuselage';
import { BigDecimal } from 'effect';
import { ordersIn, type OrderScope } from './order-scope.js';
import { currencyDigits } from './purchase-listing.js';
import { displayUnit, qtyToDisplay } from './unit-display.js';

/** From a day up to another; `null` is every day. */
type Range = { readonly from: PlainDate; readonly until: PlainDate } | null;
/** A sale or a purchase: an order written in the range, never one archived here or voided in Kingdee. */
const traded = (direction: Row<'orders'>['direction'], range: Range, scope: OrderScope) =>
	({
		...ordersIn[scope],
		direction: { eq: direction },
		voided: { eq: false },
		...(range === null ? {} : { ordered_on: { gte: range.from, lt: range.until } })
	}) as const;

/** What a range's sales or purchase orders add up to: how many the list shows, and what their lines hold. */
export const orderTotalsRead = (
	direction: Row<'orders'>['direction'],
	range: Range,
	scope: OrderScope
) =>
	({
		orders: {
			where: traded(direction, range, scope),
			aggregate: { count: true }
		},
		order_lines: {
			where: { order: { is: traded(direction, range, scope) } },
			aggregate: { by: ['unit', 'currency'], sum: ['quantity', 'total'] },
			limit: 10000
		}
	}) as const;

/** What orders add up to: quantities in the unit shown (tonnes for kilograms), never added across units or currencies. */
export type OrderTotals = {
	readonly orders: number;
	readonly quantity: readonly { readonly unit: string; readonly quantity: string }[];
	readonly amount: readonly { readonly currency: string; readonly amount: string }[];
};

export const orderTotals = (
	answer: ReadAnswer<ReturnType<typeof orderTotalsRead>>,
	locale: string
): OrderTotals => {
	const lines = answer.order_lines.rows.map(({ key, sum }) => ({
		unit: displayUnit(key.unit, locale) || key.unit,
		currency: key.currency,
		quantity: qtyToDisplay(sum?.quantity, key.unit) ?? '0',
		amount: sum?.total ?? '0'
	}));
	const sum = (values: readonly string[], scale: number) =>
		Decimal.text(BigDecimal.sumAll(values.map(BigDecimal.fromStringUnsafe)), scale);
	return {
		orders: answer.orders.count ?? 0,
		quantity: [...Map.groupBy(lines, ({ unit }) => unit)].map(([unit, held]) => ({
			unit,
			quantity: sum(
				held.map(({ quantity }) => quantity),
				3
			)
		})),
		amount: [...Map.groupBy(lines, ({ currency }) => currency)].map(([currency, held]) => ({
			currency,
			amount: sum(
				held.map(({ amount }) => amount),
				currencyDigits(currency)
			)
		}))
	};
};
