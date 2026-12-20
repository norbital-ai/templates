import type { PlainDate, ReadAnswer } from '@norbital-ai/fuselage';
import { BigDecimal } from 'effect';
import { currencyDigits, fixedDecimal } from './purchase-listing.js';
import { displayUnit, qtyToDisplay } from './unit-display.js';

/** From a day up to another. */
type Range = { readonly from: PlainDate; readonly until: PlainDate };
/** A sale: an order to a customer written in the range, never one archived here or voided in Kingdee. */
const sold = ({ from, until }: Range) =>
	({
		direction: { eq: 'sales' },
		voided: { eq: false },
		ordered_on: { gte: from, lt: until }
	}) as const;

/** What a range's sales orders add up to. An order without a line sold nothing: it is not counted. */
export const salesTotalsRead = (range: Range) =>
	({
		orders: { where: { ...sold(range), line_count: { gt: 0 } }, aggregate: { count: true } },
		order_lines: {
			where: { order: { is: sold(range) } },
			aggregate: { by: ['unit', 'currency'], sum: ['quantity', 'total'] },
			limit: 10000
		}
	}) as const;

/** What sales add up to: quantities in the unit shown (tonnes for kilograms), never added across units or currencies. */
export type SalesTotals = {
	readonly orders: number;
	readonly quantity: readonly { readonly unit: string; readonly quantity: string }[];
	readonly revenue: readonly { readonly currency: string; readonly revenue: string }[];
};

export const salesTotals = (
	answer: ReadAnswer<ReturnType<typeof salesTotalsRead>>,
	locale: string
): SalesTotals => {
	const lines = answer.order_lines.rows.map(({ key, sum }) => ({
		unit: displayUnit(key.unit, locale) || key.unit,
		currency: key.currency,
		quantity: qtyToDisplay(sum?.quantity, key.unit) ?? '0',
		revenue: sum?.total ?? '0'
	}));
	const sum = (values: readonly string[], scale: number) =>
		fixedDecimal(BigDecimal.sumAll(values.map(BigDecimal.fromStringUnsafe)), scale);
	return {
		orders: answer.orders.count ?? 0,
		quantity: [...Map.groupBy(lines, ({ unit }) => unit)].map(([unit, held]) => ({
			unit,
			quantity: sum(
				held.map(({ quantity }) => quantity),
				3
			)
		})),
		revenue: [...Map.groupBy(lines, ({ currency }) => currency)].map(([currency, held]) => ({
			currency,
			revenue: sum(
				held.map(({ revenue }) => revenue),
				currencyDigits(currency)
			)
		}))
	};
};
