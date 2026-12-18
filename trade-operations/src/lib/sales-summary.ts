import type { Id, PlainDate, ReadAnswer } from '@norbital-ai/fuselage';
import { BigDecimal } from 'effect';
import { displayUnit, plainDecimal, qtyToDisplay } from './unit-display.js';

/**
 * The sales orders written from a day up to another, or every one: how many there are, and what their lines sold of
 * each product. An order archived here or voided in Kingdee is no sale.
 */
export const salesSummaryRead = (
	range: { readonly from: PlainDate; readonly until: PlainDate } | null
) => {
	const sold = {
		direction: { eq: 'sales' },
		voided: { eq: false },
		...(range ? { ordered_on: { gte: range.from, lt: range.until } } : {})
	} as const;
	return {
		orders: { where: sold, aggregate: { count: true } },
		order_lines: {
			where: { order: { is: sold } },
			aggregate: {
				by: ['product', 'product_spec', 'product_name', 'unit', 'currency'],
				sum: ['quantity', 'total']
			},
			limit: 10000
		}
	} as const;
};
type SalesSummaryAnswer = ReadAnswer<ReturnType<typeof salesSummaryRead>>;

/** What one product sold, in the unit and currency its lines share. */
export type ModelSales = {
	readonly product: Id<'products'>;
	/** The product's spec, or its name where it has none. */
	readonly model: string;
	readonly unit: string;
	readonly currency: string;
	readonly quantity: string;
	readonly revenue: string;
};
export type SalesSummary = {
	readonly orders: number;
	readonly quantity: readonly { readonly unit: string; readonly quantity: string }[];
	readonly revenue: readonly { readonly currency: string; readonly revenue: string }[];
	/** The most sold first. */
	readonly models: readonly ModelSales[];
};

const ZERO = BigDecimal.fromBigInt(0n);
const decimal = (value: string | null | undefined) =>
	value ? BigDecimal.fromStringUnsafe(value) : ZERO;
const totalBy = <R>(
	rows: readonly R[],
	key: (row: R) => string,
	value: (row: R) => BigDecimal.BigDecimal
) =>
	[...Map.groupBy(rows, key)].map(
		([name, group]) => [name, BigDecimal.sumAll(group.map(value))] as const
	);

/**
 * A period's sales as people read them: quantities in the unit shown (tonnes for kilograms), never added across units,
 * and money never added across currencies.
 */
export function salesSummary(answer: SalesSummaryAnswer, locale: string): SalesSummary {
	const sold = answer.order_lines.rows.map(({ key, sum }) => ({
		product: key.product,
		model: key.product_spec || key.product_name,
		unit: displayUnit(key.unit, locale) || key.unit,
		currency: key.currency,
		quantity: decimal(qtyToDisplay(sum?.quantity, key.unit)),
		revenue: decimal(sum?.total)
	}));
	// a product whose name changed between two orders is still one product
	const models = [
		...Map.groupBy(sold, (row) => JSON.stringify([row.product, row.unit, row.currency])).values()
	]
		.flatMap((rows) => {
			const [first] = rows;
			return first
				? [
						{
							...first,
							quantity: BigDecimal.sumAll(rows.map((row) => row.quantity)),
							revenue: BigDecimal.sumAll(rows.map((row) => row.revenue))
						}
					]
				: [];
		})
		.sort(
			(a, b) =>
				BigDecimal.Order(b.quantity, a.quantity) ||
				a.model.localeCompare(b.model) ||
				a.currency.localeCompare(b.currency)
		);
	return {
		orders: answer.orders.count ?? 0,
		quantity: totalBy(
			models,
			(row) => row.unit,
			(row) => row.quantity
		).map(([unit, quantity]) => ({ unit, quantity: plainDecimal(quantity) })),
		revenue: totalBy(
			models,
			(row) => row.currency,
			(row) => row.revenue
		).map(([currency, revenue]) => ({ currency, revenue: plainDecimal(revenue) })),
		models: models.map((row) => ({
			...row,
			quantity: plainDecimal(row.quantity),
			revenue: plainDecimal(row.revenue)
		}))
	};
}
