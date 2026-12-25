import { Decimal, type PlainDate, type Row } from '@norbital-ai/fuselage';
import { BigDecimal, type Effect } from 'effect';
import { ordersIn, type OrderScope } from './order-scope.js';
import { currencyDigits } from './purchase-listing.js';
import type { Reader } from './reads.js';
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
export const orderTotalsReads = <E>(
	{ query }: Reader<E>,
	direction: Row<'orders'>['direction'],
	range: Range,
	scope: OrderScope
) => ({
	orders: query.orders({
		name: 'row',
		where: traded(direction, range, scope),
		aggregate: { count: true }
	}),
	lines: query.order_lines({
		name: 'default',
		where: { order: { is: traded(direction, range, scope) } },
		aggregate: { by: ['unit', 'currency'], sum: ['quantity', 'total'] },
		limit: 10_000
	})
});
type Reads = ReturnType<typeof orderTotalsReads>;

/** What orders add up to: quantities in the unit shown (tonnes for kilograms), never added across units or currencies. */
export type OrderTotals = {
	readonly orders: number;
	readonly quantity: readonly { readonly unit: string; readonly quantity: string }[];
	readonly amount: readonly { readonly currency: string; readonly amount: string }[];
};

export const orderTotals = (
	orders: Effect.Success<Reads['orders']>,
	held: Effect.Success<Reads['lines']>,
	locale: string
): OrderTotals => {
	const lines = held.rows.map(({ key, sum }) => ({
		unit: displayUnit(key.unit, locale) || key.unit,
		currency: key.currency,
		quantity: qtyToDisplay(sum?.quantity, key.unit) ?? '0',
		amount: sum?.total ?? '0'
	}));
	const sum = (values: readonly string[], scale: number) =>
		Decimal.text(BigDecimal.sumAll(values.map(BigDecimal.fromStringUnsafe)), scale);
	return {
		orders: orders.count ?? 0,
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
