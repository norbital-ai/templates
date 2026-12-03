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
	readonly remaining: BigDecimal.BigDecimal;
};

export type FulfillmentLine = Pick<Row<'order_lines'>, 'id' | 'quantity' | 'unit'> & {
	readonly shipped_quantity?: string | null;
	readonly line_closed?: boolean | null;
};

const ZERO = BigDecimal.fromBigInt(0n);

/** Shipped/received quantity for one order line: Kingdee's `shipped_quantity` when synced, else local deliveries. */
export function lineShipped(
	line: FulfillmentLine,
	delivered: ReadonlyMap<string, BigDecimal.BigDecimal>
): BigDecimal.BigDecimal {
	if (line.shipped_quantity !== undefined && line.shipped_quantity !== null) {
		const parsed = BigDecimal.fromString(line.shipped_quantity);
		if (parsed._tag === 'Some') return parsed.value;
	}
	return delivered.get(`${line.id}/${line.unit}`) ?? ZERO;
}

/** Remaining open balance for one order line: zero once closed in Kingdee or fully fulfilled. */
export function lineBalance(
	line: FulfillmentLine,
	delivered: ReadonlyMap<string, BigDecimal.BigDecimal>
): BigDecimal.BigDecimal {
	if (line.line_closed === true) return ZERO;
	const agreed = BigDecimal.fromStringUnsafe(line.quantity);
	const shipped = lineShipped(line, delivered);
	const diff = BigDecimal.subtract(agreed, shipped);
	return BigDecimal.isPositive(diff) ? diff : ZERO;
}

/** Delivered vs agreed quantities across an order's lines, grouped by storage unit. */
export function orderFulfillmentTotals(
	lines: readonly FulfillmentLine[],
	delivered: ReadonlyMap<string, BigDecimal.BigDecimal>
) {
	const byUnit = new Map<
		string,
		{
			delivered: BigDecimal.BigDecimal;
			agreed: BigDecimal.BigDecimal;
			remaining: BigDecimal.BigDecimal;
		}
	>();
	let complete = lines.length > 0;
	let anyDelivered = false;
	for (const line of lines) {
		const qtyDelivered = lineShipped(line, delivered);
		const qtyAgreed = BigDecimal.fromStringUnsafe(line.quantity);
		const qtyRemaining = lineBalance(line, delivered);
		if (BigDecimal.isPositive(qtyDelivered)) anyDelivered = true;
		if (
			line.line_closed !== true &&
			(!BigDecimal.isPositive(qtyAgreed) || BigDecimal.isLessThan(qtyDelivered, qtyAgreed))
		)
			complete = false;
		const existing = byUnit.get(line.unit);
		if (existing) {
			existing.delivered = BigDecimal.sum(existing.delivered, qtyDelivered);
			existing.agreed = BigDecimal.sum(existing.agreed, qtyAgreed);
			existing.remaining = BigDecimal.sum(existing.remaining, qtyRemaining);
		} else {
			byUnit.set(line.unit, {
				delivered: qtyDelivered,
				agreed: qtyAgreed,
				remaining: qtyRemaining
			});
		}
	}
	const groups: FulfillmentUnitGroup[] = [...byUnit.entries()].map(([unit, totals]) => ({
		unit,
		delivered: totals.delivered,
		agreed: totals.agreed,
		remaining: totals.remaining
	}));
	return { groups, complete, anyDelivered };
}
