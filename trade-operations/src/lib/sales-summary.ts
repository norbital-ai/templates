import type { PlainDate, ReadAnswer } from '@norbital-ai/fuselage';
import { BigDecimal, Schema } from 'effect';
import { displayUnit, plainDecimal, qtyToDisplay } from './unit-display.js';

/** From a day up to another; a side left open has no bound. */
type Range = { readonly from: PlainDate | null; readonly until: PlainDate | null };
/** A sale: an order to a customer written in the range, never one archived here or voided in Kingdee. */
const sold = ({ from, until }: Range) =>
	({
		direction: { eq: 'sales' },
		voided: { eq: false },
		...(from || until
			? { ordered_on: { ...(from ? { gte: from } : {}), ...(until ? { lt: until } : {}) } }
			: {})
	}) as const;

/** What a range's sales orders add up to. */
export const salesTotalsRead = (range: Range) =>
	({
		orders: { where: sold(range), aggregate: { count: true } },
		order_lines: {
			where: { order: { is: sold(range) } },
			aggregate: { by: ['unit', 'currency'], sum: ['quantity', 'total'] },
			limit: 10000
		}
	}) as const;

/** Every line of a range's sales orders, with what it can be counted by: its product, customer, salesperson and day. */
export const salesLinesRead = (range: Range) =>
	({
		orders: { where: sold(range), aggregate: { count: true } },
		order_lines: {
			where: { order: { is: sold(range) } },
			fields: ['product', 'product_spec', 'product_name', 'unit', 'currency', 'quantity', 'total'],
			order: { fields: ['party', 'party_name', 'owner', 'owner_name', 'ordered_on'] },
			limit: 10000
		}
	}) as const;
type SalesLinesAnswer = ReadAnswer<ReturnType<typeof salesLinesRead>>;

/** What sales add up to: quantities in the unit shown (tonnes for kilograms), never added across units or currencies. */
export type SalesTotals = {
	readonly orders: number;
	readonly quantity: readonly { readonly unit: string; readonly quantity: string }[];
	readonly revenue: readonly { readonly currency: string; readonly revenue: string }[];
};
export const salesGroups = ['model', 'customer', 'salesperson', 'date'] as const;
export const SalesGroup = Schema.Literals(salesGroups);
export type SalesGroup = typeof SalesGroup.Type;
/** What one product, customer, salesperson or day sold, in the unit and currency its lines share. */
export type SalesRow = {
	/** The product, customer or salesperson's id, or the day. */
	readonly key: string;
	/** A product's spec (its name where it has none), a customer's or salesperson's name, or the day. */
	readonly name: string | null;
	readonly orders: number;
	readonly unit: string;
	readonly currency: string;
	readonly quantity: string;
	readonly revenue: string;
};

type Sold = {
	readonly unit: string;
	readonly currency: string;
	readonly quantity: BigDecimal.BigDecimal;
	readonly revenue: BigDecimal.BigDecimal;
};
const ZERO = BigDecimal.fromBigInt(0n);
const decimal = (value: string | null | undefined) =>
	value ? BigDecimal.fromStringUnsafe(value) : ZERO;
const sum = <R>(rows: readonly R[], value: (row: R) => BigDecimal.BigDecimal) =>
	plainDecimal(BigDecimal.sumAll(rows.map(value)));
const totals = (orders: number, lines: readonly Sold[]): SalesTotals => ({
	orders,
	quantity: [...Map.groupBy(lines, (line) => line.unit)].map(([unit, group]) => ({
		unit,
		quantity: sum(group, (line) => line.quantity)
	})),
	revenue: [...Map.groupBy(lines, (line) => line.currency)].map(([currency, group]) => ({
		currency,
		revenue: sum(group, (line) => line.revenue)
	}))
});

export const salesTotals = (
	answer: ReadAnswer<ReturnType<typeof salesTotalsRead>>,
	locale: string
): SalesTotals =>
	totals(
		answer.orders.count ?? 0,
		answer.order_lines.rows.map(({ key, sum }) => ({
			unit: displayUnit(key.unit, locale) || key.unit,
			currency: key.currency,
			quantity: decimal(qtyToDisplay(sum?.quantity, key.unit)),
			revenue: decimal(sum?.total)
		}))
	);

/**
 * A range's sales counted one way: a row for each product, customer, salesperson or day, the most sold first (days in
 * their order), and what they all add up to.
 */
export function salesBy(
	answer: SalesLinesAnswer,
	group: SalesGroup,
	locale: string
): { readonly rows: readonly SalesRow[]; readonly totals: SalesTotals } {
	const lines = answer.order_lines.rows.flatMap((line) => {
		const { order } = line;
		if (!order) return [];
		const [key, name]: readonly [string, string | null] =
			group === 'model'
				? [line.product, line.product_spec || line.product_name]
				: group === 'customer'
					? [order.party, order.party_name ?? null]
					: group === 'salesperson'
						? [order.owner, order.owner_name ?? null]
						: [order.ordered_on, order.ordered_on];
		return [
			{
				key,
				name,
				order: order.id,
				unit: displayUnit(line.unit, locale) || line.unit,
				currency: line.currency,
				quantity: decimal(qtyToDisplay(line.quantity, line.unit)),
				revenue: decimal(line.total)
			}
		];
	});
	const rows = [
		...Map.groupBy(lines, (line) => JSON.stringify([line.key, line.unit, line.currency])).values()
	].flatMap((held) => {
		const [first] = held;
		return first
			? [
					{
						// a product or customer renamed between two orders is still one row
						key: first.key,
						name: first.name,
						orders: new Set(held.map((line) => line.order)).size,
						unit: first.unit,
						currency: first.currency,
						quantity: BigDecimal.sumAll(held.map((line) => line.quantity)),
						revenue: BigDecimal.sumAll(held.map((line) => line.revenue))
					}
				]
			: [];
	});
	return {
		rows: rows
			.sort((a, b) =>
				group === 'date'
					? a.key.localeCompare(b.key)
					: BigDecimal.Order(b.quantity, a.quantity) ||
						(a.name ?? '').localeCompare(b.name ?? '') ||
						a.currency.localeCompare(b.currency)
			)
			.map((row) => ({
				...row,
				quantity: plainDecimal(row.quantity),
				revenue: plainDecimal(row.revenue)
			})),
		totals: totals(answer.orders.count ?? 0, lines)
	};
}
