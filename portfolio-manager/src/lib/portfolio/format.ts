import { BigDecimal, DateTime } from 'effect';

export type D = BigDecimal.BigDecimal;

export const ZERO = BigDecimal.fromBigInt(0n);
export const ONE = BigDecimal.fromBigInt(1n);
export const HUNDRED = BigDecimal.fromBigInt(100n);

export const dec = (value: string | number): D => BigDecimal.fromStringUnsafe(String(value));

export const roundDecimal = (value: D, scale: number): D =>
	BigDecimal.scale(BigDecimal.round(value, { scale, mode: 'half-from-zero' }), scale);

export const formatDecimal = (value: D, scale = 2): string =>
	BigDecimal.format(roundDecimal(value, scale));

export const formatNumberDecimal = (value: number, scale = 2): string =>
	formatDecimal(BigDecimal.fromNumberUnsafe(value), scale);

export const roundNumber = (value: number, scale = 2): number =>
	BigDecimal.toNumberUnsafe(roundDecimal(BigDecimal.fromNumberUnsafe(value), scale));

const MONEY_FORMAT = new Intl.NumberFormat('en-US', {
	minimumFractionDigits: 2,
	maximumFractionDigits: 2
});

export const formatMoneyAmount = (value: D): string =>
	MONEY_FORMAT.format(BigDecimal.toNumberUnsafe(roundDecimal(value, 2)));

export const zonedDateOf = (instant: string, tz: string): string =>
	DateTime.formatIsoDate(DateTime.makeZonedUnsafe(instant, { timeZone: tz }));
