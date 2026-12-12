import { BigDecimal as D } from 'effect';
import type { PlainDate, Row } from '@norbital-ai/fuselage';

export type CashShare = {
	readonly before: string;
	readonly through: string;
	readonly total: string;
	readonly last: PlainDate;
};

/** Active receipts and refunds only. Offsets clear balances but don't represent cash.
 * Each month is independent of later receipts. A refund reverses the portion already earned. */
export function cashShare(
	totalText: string | null,
	payments: readonly Pick<Row<'source_payments'>, 'amount' | 'settled_on' | 'active' | 'kind'>[],
	month: string
): CashShare | null {
	if (!totalText) return null;
	const total = D.fromStringUnsafe(totalText);
	if (D.isZero(total)) return null;
	const zero = D.fromBigInt(0n);
	let before = zero;
	let through = zero;
	let last: PlainDate | null = null;
	for (const p of payments) {
		if (!p.active || (p.kind !== 'receipt' && p.kind !== 'refund')) continue;
		const date = p.settled_on.slice(0, 7);
		if (date > month) continue;
		const cash = D.fromStringUnsafe(p.amount);
		if (date < month) before = D.sum(before, cash);
		else if (!last || p.settled_on > last) last = p.settled_on;
		through = D.sum(through, cash);
	}
	const cap = (cash: D.BigDecimal) => {
		const signed = D.isNegative(total) ? D.negate(cash) : cash;
		if (!D.isPositive(signed)) return '0';
		return D.format(D.isGreaterThan(signed, D.abs(total)) ? D.abs(total) : signed);
	};
	const opening = cap(before);
	const closing = cap(through);
	if (!last || opening === closing) return null;
	return { before: opening, through: closing, total: D.format(D.abs(total)), last };
}

/** Round cumulative entitlements, then subtract. Splitting one receipt across months
 * can never lose a cent or pay the fixed-rate part twice, even for a nonlinear rule. */
export function cashPortion(full: D.BigDecimal, share: CashShare, scale: number) {
	const total = D.fromStringUnsafe(share.total);
	const earned = (amount: string) =>
		D.round(D.divideUnsafe(D.multiply(full, D.fromStringUnsafe(amount)), total), {
			scale,
			mode: 'half-from-zero'
		});
	return D.scale(D.subtract(earned(share.through), earned(share.before)), scale);
}
