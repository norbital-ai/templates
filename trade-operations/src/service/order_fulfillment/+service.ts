// Pure zero-runtime-dep order fulfillment and delivery quantity reconciliation service.
import {
	DECIMAL_ZERO,
	addDecimal,
	cmpDecimal,
	parseDecimal,
	parseDecimalUnsafe,
	subDecimal,
	type Id,
	type PlainDate,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import type { Row } from '@norbital-ai/fuselage';

export const fulfillmentLines = (order: Id<'orders'>) =>
	({
		name: 'logistics',
		where: { order: { eq: order } },
		limit: 200,
		omit: ['product', 'order']
	}) as const;

export const orderDeliveries = (order: Id<'orders'>) =>
	({
		name: 'row',
		where: { order: { eq: order }, kind: { eq: 'delivery' }, status: { eq: 'issued' } },
		limit: 100
	}) as const;

/** The batch a date typed at an order's head moves: its only one, as saving does. Several batches keep their own dates. */
export const batchMovedTo = <B extends { readonly date: PlainDate }>(
	date: PlainDate,
	batches: readonly B[]
): B | null => {
	const [only] = batches;
	return only && batches.length === 1 && only.date !== date ? only : null;
};

/** Delivered quantity per order line and unit, keyed `<line id>/<unit>`. */
export function deliveredByLine(
	deliveries: readonly Pick<Row<'transactions'>, 'items'>[]
): ReadonlyMap<string, ScaledDecimal> {
	const quantities = new Map<string, ScaledDecimal>();
	for (const delivery of deliveries)
		for (const item of delivery.items ?? []) {
			const key = `${item.order_line_id}/${item.unit}`;
			quantities.set(
				key,
				addDecimal(quantities.get(key) ?? DECIMAL_ZERO, parseDecimalUnsafe(item.quantity))
			);
		}
	return quantities;
}

export type FulfillmentLineInput = Pick<Row<'order_lines'>, 'id' | 'quantity' | 'unit'> & {
	readonly shipped_quantity?: string | null;
	readonly line_closed?: boolean | null;
};

/** The posted movement and remaining work are independent. Closing an order never ships the shortfall. */
export function fulfillmentLine(
	agreedText: string | null,
	postedText: string | null | undefined,
	issued: ScaledDecimal | undefined,
	ended: boolean
): {
	readonly delivered: ScaledDecimal;
	readonly remaining: ScaledDecimal;
	readonly complete: boolean;
	readonly over: boolean;
} {
	const agreed = agreedText == null ? undefined : parseDecimal(agreedText);
	const posted = postedText == null ? undefined : parseDecimal(postedText);
	// A linked document is only a fallback. The order includes stock-outs made via other routes.
	const delivered = posted ?? issued ?? DECIMAL_ZERO;
	const positive = agreed !== undefined && cmpDecimal(agreed, DECIMAL_ZERO) > 0;
	const complete = positive && cmpDecimal(delivered, agreed) >= 0;
	const over = positive && cmpDecimal(delivered, agreed) > 0;
	const remaining =
		!ended && agreed !== undefined && cmpDecimal(agreed, delivered) > 0
			? subDecimal(agreed, delivered)
			: DECIMAL_ZERO;
	return { delivered, remaining, complete, over };
}

/** Delivered vs agreed quantities across an order's lines, grouped by storage unit. */
export function orderFulfillmentTotals(
	lines: readonly FulfillmentLineInput[],
	delivered: ReadonlyMap<string, ScaledDecimal>,
	orderEnded: boolean
): {
	readonly groups: readonly {
		readonly unit: string;
		readonly delivered: ScaledDecimal;
		readonly agreed: ScaledDecimal;
		readonly remaining: ScaledDecimal;
	}[];
	readonly complete: boolean;
	readonly anyDelivered: boolean;
} {
	const byUnit = new Map<
		string,
		{
			delivered: ScaledDecimal;
			agreed: ScaledDecimal;
			remaining: ScaledDecimal;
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
		const qtyAgreed = parseDecimalUnsafe(line.quantity);
		if (cmpDecimal(qtyDelivered, DECIMAL_ZERO) > 0) anyDelivered = true;
		if (!filled) complete = false;
		const existing = byUnit.get(line.unit);
		if (existing) {
			existing.delivered = addDecimal(existing.delivered, qtyDelivered);
			existing.agreed = addDecimal(existing.agreed, qtyAgreed);
			existing.remaining = addDecimal(existing.remaining, qtyRemaining);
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
