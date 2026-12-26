import { PlainDate } from '@norbital-ai/fuselage';
import { BigDecimal, DateTime, Option } from 'effect';

export type Rounding = 'nearest_cent' | 'down_to_cent';
export type DayBasis = 'actual_360' | 'actual_365';

export const RATE_ANCHOR = 'USD';

export type FxRateRow = {
	readonly currency: string;
	readonly rate_date: string;
	readonly usd_per_unit: string;
};

export const ZERO = BigDecimal.fromBigInt(0n);
export const decimal = (value: string | number) => BigDecimal.fromStringUnsafe(String(value));
export const sum = (values: Iterable<BigDecimal.BigDecimal>) => BigDecimal.sumAll(values);

export function usdOn(currency: string, on: string, rates: readonly FxRateRow[]): string | null {
	if (currency === RATE_ANCHOR) return '1';
	let best: FxRateRow | undefined;
	for (const r of rates)
		if (
			r.currency === currency &&
			r.rate_date <= on &&
			(best === undefined || r.rate_date > best.rate_date)
		)
			best = r;
	return best && BigDecimal.isPositive(decimal(best.usd_per_unit)) ? best.usd_per_unit : null;
}
export const text = (value: BigDecimal.BigDecimal, scale = 2) =>
	BigDecimal.format(
		BigDecimal.scale(BigDecimal.round(value, { scale, mode: 'half-from-zero' }), scale)
	);
export const ratio = (a: BigDecimal.BigDecimal, b: BigDecimal.BigDecimal) =>
	Option.getOrNull(BigDecimal.divide(a, b));

export const money = (value: BigDecimal.BigDecimal, rounding: Rounding = 'nearest_cent') =>
	BigDecimal.scale(
		BigDecimal.round(value, {
			scale: 2,
			mode: rounding === 'down_to_cent' ? 'to-zero' : 'half-from-zero'
		}),
		2
	);

const at = (date: string) => DateTime.makeUnsafe(`${date}T00:00:00Z`);
export const daysBetween = (from: string, to: string) =>
	PlainDate.diffDays(PlainDate.unsafe(to), PlainDate.unsafe(from));
export const addDays = (date: string, days: number): PlainDate =>
	PlainDate.addDays(PlainDate.unsafe(date), days);
export const monthEnd = (date: string): PlainDate =>
	PlainDate.unsafe(DateTime.formatIsoDateUtc(DateTime.endOf(at(date), 'month')));
export const monthStart = (date: string): PlainDate => PlainDate.unsafe(`${date.slice(0, 7)}-01`);
export const addMonths = (date: string, months: number): PlainDate =>
	PlainDate.unsafe(DateTime.formatIsoDateUtc(DateTime.add(at(monthStart(date)), { months })));

export const tenorDays = (start: string | null, due: string | null) =>
	start === null || due === null ? null : daysBetween(start, due);

export function interest(
	principal: string | null,
	rate_pct: string | null,
	days: number | null,
	basis: DayBasis,
	rounding: Rounding = 'nearest_cent'
): string | null {
	if (principal === null || rate_pct === null || days === null) return null;
	const raw = BigDecimal.divideUnsafe(
		BigDecimal.multiply(BigDecimal.multiply(decimal(principal), decimal(rate_pct)), decimal(days)),
		decimal(100 * (basis === 'actual_365' ? 365 : 360))
	);
	return text(money(raw, rounding));
}

export function accruedDays(start: string | null, due: string | null, as_of: string) {
	if (start === null || due === null || as_of < start) return 0;
	return Math.min(daysBetween(start, as_of) + 1, daysBetween(start, due));
}
