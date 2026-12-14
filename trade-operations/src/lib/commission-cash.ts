import { BigDecimal as D } from 'effect';
import type { PlainDate, Row } from '@norbital-ai/fuselage';

type Allocation = NonNullable<Row<'commission_payouts'>['allocations']>[number];
export type CashShare = {
	readonly allocation?: Allocation;
	readonly before: string;
	readonly through: string;
	readonly total: string;
	readonly last: PlainDate;
};

/** Active receipts and refunds only. Offsets clear balances but don't represent cash.
 * Each month is independent of later receipts. A refund reverses the portion already earned. */
export function cashShare<
	P extends Pick<Row<'source_payments'>, 'amount' | 'settled_on' | 'active' | 'kind'>
>(
	totalText: string | null,
	payments: readonly P[],
	month: string,
	settled?: (p: P) => boolean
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
		if (date < month || settled?.(p)) before = D.sum(before, cash);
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

// A paid receipt belongs to its physical invoice detail across every owner and
// month. Move same-month paid cash into opening, including when a date moves.
// Keep cumulative rounding and never refill settled principal after a void/reimport.
export function remainingShare(
	line: string,
	gross: string,
	parts: readonly (Pick<Row<'source_payments'>, 'amount' | 'settled_on' | 'active' | 'kind'> & {
		payment: string;
	})[],
	month: string,
	history: readonly Allocation[]
): CashShare | null {
	const used = new Set(history.flatMap((a) => a.receipts.map((r) => r.payment)));
	const receipts = parts
		.filter((p) => p.settled_on.slice(0, 7) === month && !used.has(p.payment))
		.map(({ payment, amount }) => ({ payment, amount }))
		.sort((a, b) => a.payment.localeCompare(b.payment) || a.amount.localeCompare(b.amount));
	if (!receipts.length) return null;
	const share = cashShare(gross, parts, month, (p) => used.has(p.payment));
	if (!share) return null;
	let before = D.fromStringUnsafe(share.before);
	let through = D.fromStringUnsafe(share.through);
	if (D.isGreaterThan(through, before) && history.length) {
		const paid = (rows: readonly Allocation[]) =>
			D.sumAll(
				rows.map((a) => D.subtract(D.fromStringUnsafe(a.through), D.fromStringUnsafe(a.before)))
			);
		const earned = paid(history.filter((a) => a.period <= month));
		if (D.isGreaterThan(earned, before)) before = earned;
		const room = D.subtract(D.fromStringUnsafe(share.total), paid(history));
		const cap = D.sum(before, room);
		if (D.isGreaterThan(through, cap)) through = cap;
		if (!D.isGreaterThan(through, before)) return null;
	}
	const values = { before: D.format(before), through: D.format(through), total: share.total };
	return { ...values, last: share.last, allocation: { line, period: month, ...values, receipts } };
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
