import type { Id, Row } from '@norbital-ai/fuselage';
import { BigDecimal } from 'effect';

export const orderDeliveries = (order: Id<'orders'>) =>
	({
		transactions: {
			where: { order: { eq: order }, kind: { eq: 'delivery' }, status: { eq: 'issued' } },
			// A corrected source sweep refreshes the first live page even if its quantities stayed the same.
			fields: ['items', 'source_updated_at'],
			limit: 100
		}
	}) as const;

/** Delivered quantity per order line and unit, keyed `<line id>/<unit>`. */
export function deliveredByLine(deliveries: readonly Pick<Row<'transactions'>, 'items'>[]) {
	const quantities = new Map<string, BigDecimal.BigDecimal>();
	for (const delivery of deliveries)
		for (const item of delivery.items ?? []) {
			const key = `${item.order_line_id}/${item.unit}`;
			quantities.set(
				key,
				BigDecimal.sum(
					quantities.get(key) ?? BigDecimal.fromBigInt(0n),
					BigDecimal.fromStringUnsafe(item.quantity)
				)
			);
		}
	return quantities;
}

export type FulfillmentUnitGroup = {
	readonly unit: string;
	readonly delivered: BigDecimal.BigDecimal;
	readonly agreed: BigDecimal.BigDecimal;
};

/** Delivered vs agreed quantities across an order's lines, grouped by storage unit. */
export function orderFulfillmentTotals(
	lines: readonly Pick<Row<'order_lines'>, 'id' | 'quantity' | 'unit'>[],
	delivered: ReadonlyMap<string, BigDecimal.BigDecimal>
) {
	const zero = BigDecimal.fromBigInt(0n);
	const byUnit = new Map<
		string,
		{ delivered: BigDecimal.BigDecimal; agreed: BigDecimal.BigDecimal }
	>();
	let complete = lines.length > 0;
	let anyDelivered = false;
	for (const line of lines) {
		const qtyDelivered = delivered.get(`${line.id}/${line.unit}`) ?? zero;
		const qtyAgreed = BigDecimal.fromStringUnsafe(line.quantity);
		if (BigDecimal.isPositive(qtyDelivered)) anyDelivered = true;
		if (!BigDecimal.isPositive(qtyAgreed) || BigDecimal.isLessThan(qtyDelivered, qtyAgreed))
			complete = false;
		const existing = byUnit.get(line.unit);
		if (existing) {
			existing.delivered = BigDecimal.sum(existing.delivered, qtyDelivered);
			existing.agreed = BigDecimal.sum(existing.agreed, qtyAgreed);
		} else {
			byUnit.set(line.unit, { delivered: qtyDelivered, agreed: qtyAgreed });
		}
	}
	const groups: FulfillmentUnitGroup[] = [...byUnit.entries()].map(([unit, totals]) => ({
		unit,
		delivered: totals.delivered,
		agreed: totals.agreed
	}));
	return { groups, complete, anyDelivered };
}
