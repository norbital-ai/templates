import { BigDecimal as D } from 'effect';

/**
 * What each receipt or refund of an invoice line earns of `full`, the commission on the whole line, in the order
 * Kingdee matched them. A refund takes back what was earned; money beyond the line earns nothing. What is earned so
 * far is rounded and the part before it taken off, so that splitting a receipt never loses a cent or pays one twice.
 */
export function receiptPortions(
	full: D.BigDecimal,
	gross: string,
	receipts: readonly string[],
	scale: number
): readonly D.BigDecimal[] {
	const total = D.fromStringUnsafe(gross);
	const zero = D.fromBigInt(0n);
	if (D.isZero(total)) return receipts.map(() => zero);
	const size = D.abs(total);
	const earned = (cash: D.BigDecimal) => {
		// a credit note is negative, and so is the money that settles it
		const settled = D.isNegative(total) ? D.negate(cash) : cash;
		if (!D.isPositive(settled)) return zero;
		return D.round(D.divideUnsafe(D.multiply(full, D.min(settled, size)), size), {
			scale,
			mode: 'half-from-zero'
		});
	};
	let cash = zero;
	return receipts.map((amount) => {
		const before = earned(cash);
		cash = D.sum(cash, D.fromStringUnsafe(amount));
		return D.scale(D.subtract(earned(cash), before), scale);
	});
}
