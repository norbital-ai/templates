import type { Id, PlainDate, Row } from '@norbital-ai/fuselage';
import { BigDecimal } from 'effect';

export const fulfillmentLines = (order: Id<'orders'>, logistics: boolean) =>
	({
		order_lines: {
			...(logistics ? { output: 'logistics' as const } : {}),
			where: { order: { eq: order } },
			fields: ['id', 'product_name', 'quantity', 'unit', 'shipped_quantity', 'line_closed'],
			group: { fields: ['estimated_delivery_date'] },
			limit: 200
		}
	}) as const;

export const orderDeliveries = (order: Id<'orders'>) =>
	({
		transactions: {
			where: { order: { eq: order }, kind: { eq: 'delivery' }, status: { eq: 'issued' } },
			fields: ['items'],
			limit: 100
		}
	}) as const;

/**
 * The batch a date typed at a new order's head moves: its only one, as saving moves a stored order's. Several batches
 * keep their own dates.
 */
export const batchMovedTo = <B extends { readonly estimated_delivery_date: PlainDate }>(
	date: PlainDate,
	batches: readonly B[]
): B | null => {
	const [only] = batches;
	return only && batches.length === 1 && only.estimated_delivery_date !== date ? only : null;
};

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

type FulfillmentLine = Pick<Row<'order_lines'>, 'id' | 'quantity' | 'unit'> & {
	readonly shipped_quantity?: string | null;
	readonly line_closed?: boolean | null;
};

const ZERO = BigDecimal.fromBigInt(0n);

/** The posted movement and remaining work are independent. Closing an order never ships the shortfall. */
export function fulfillmentLine(
	agreedText: string | null,
	postedText: string | null | undefined,
	issued: BigDecimal.BigDecimal | undefined,
	ended: boolean
) {
	const raw = agreedText == null ? null : BigDecimal.fromString(agreedText);
	const agreed = raw?._tag === 'Some' ? raw.value : null;
	const posted = postedText == null ? null : BigDecimal.fromString(postedText);
	// A linked document is only a fallback. The order includes stock-outs made via other routes.
	const delivered = posted?._tag === 'Some' ? posted.value : (issued ?? ZERO);
	const positive = agreed !== null && BigDecimal.isPositive(agreed);
	const complete = positive && BigDecimal.isGreaterThanOrEqualTo(delivered, agreed);
	const over = positive && BigDecimal.isGreaterThan(delivered, agreed);
	const remaining =
		!ended && agreed !== null && BigDecimal.isGreaterThan(agreed, delivered)
			? BigDecimal.subtract(agreed, delivered)
			: ZERO;
	return { delivered, remaining, complete, over };
}

/** Delivered vs agreed quantities across an order's lines, grouped by storage unit. */
export function orderFulfillmentTotals(
	lines: readonly FulfillmentLine[],
	delivered: ReadonlyMap<string, BigDecimal.BigDecimal>,
	orderEnded: boolean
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
		const {
			delivered: qtyDelivered,
			remaining: qtyRemaining,
			complete: filled
		} = fulfillmentLine(
			line.quantity,
			line.shipped_quantity,
			delivered.get(`${line.id}/${line.unit}`),
			orderEnded || line.line_closed === true
		);
		const qtyAgreed = BigDecimal.fromStringUnsafe(line.quantity);
		if (BigDecimal.isPositive(qtyDelivered)) anyDelivered = true;
		if (!filled) complete = false;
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
	const groups = [...byUnit].map(([unit, totals]) => ({ unit, ...totals }));
	return { groups, complete, anyDelivered };
}
