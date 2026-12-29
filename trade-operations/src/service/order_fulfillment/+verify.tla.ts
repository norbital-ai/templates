// Direct-import formal verification of Trade Operations `src/service/order_fulfillment/+service.ts`.
// Proves delivered/remaining conservation, closed-order shortfall zeroing, fallback precedence, and batch move rules.
import {
	DECIMAL_ZERO,
	PlainDate,
	cmpDecimal,
	formatDecimalPlain,
	type Id
} from '@norbital-ai/fuselage/pure';
import {
	batchMovedTo,
	deliveredByLine,
	fulfillmentLine,
	fulfillmentLines,
	orderDeliveries,
	orderFulfillmentTotals
} from './+service.ts';

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

type ShippedCase = 'none' | 'partial' | 'exact' | 'over';
type FallbackMode = 'posted' | 'issued';

let shippedCase: ShippedCase = 'none';
let fallbackMode: FallbackMode = 'posted';
let ended = false;

export function setFulfillmentCase(s: ShippedCase, f: FallbackMode, e: boolean) {
	shippedCase = s;
	fallbackMode = f;
	ended = e;
}

/** Fulfillment conservation, closed-order remaining zeroing, fallback priority, and query specs hold. */
export function orderFulfillmentSound() {
	const orderId = testId<'orders'>('ord-1');
	const lineId = testId<'order_lines'>('line-1');
	if (
		fulfillmentLines(orderId).name !== 'unpriced' ||
		fulfillmentLines(orderId).where.order.eq !== orderId
	)
		return false;
	if (orderDeliveries(orderId).where.kind.eq !== 'delivery') return false;

	const d1 = PlainDate.make('2026-04-10');
	const d2 = PlainDate.make('2026-04-12');
	if (batchMovedTo(d2, [{ date: d1 }])?.date !== d1) return false;
	if (batchMovedTo(d2, [{ date: d1 }, { date: d2 }]) !== null) return false;

	const qtyText =
		shippedCase === 'none'
			? '0'
			: shippedCase === 'partial'
				? '4'
				: shippedCase === 'exact'
					? '10'
					: '12';
	const byLine = deliveredByLine([
		{
			items: [
				{
					order_line_id: lineId,
					product_name: 'Poly',
					quantity: qtyText,
					unit: 'kg'
				}
			]
		}
	]);
	const lineRes = fulfillmentLine(
		'10',
		fallbackMode === 'posted' ? qtyText : null,
		byLine.get(`${lineId}/kg`),
		ended
	);
	if (formatDecimalPlain(lineRes.delivered) !== qtyText) return false;
	if (ended && cmpDecimal(lineRes.remaining, DECIMAL_ZERO) !== 0) return false;
	if (!ended && shippedCase === 'partial' && formatDecimalPlain(lineRes.remaining) !== '6')
		return false;
	if (lineRes.complete !== (shippedCase === 'exact' || shippedCase === 'over')) return false;
	if (lineRes.over !== (shippedCase === 'over')) return false;

	const totals = orderFulfillmentTotals(
		[
			{
				id: lineId,
				quantity: '10',
				unit: 'kg',
				shipped_quantity: fallbackMode === 'posted' ? qtyText : null,
				line_closed: false
			}
		],
		byLine,
		ended
	);
	return (
		totals.groups.length === 1 &&
		totals.complete === lineRes.complete &&
		totals.anyDelivered === (shippedCase !== 'none')
	);
}
