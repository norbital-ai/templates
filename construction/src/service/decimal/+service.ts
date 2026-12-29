/**
 * Exact zero-dependency BigInt `ScaledDecimal` arithmetic and display helpers shared across
 * commercial, BIM, and UI code. Zero IEEE-754 float math on monetary or decimal quantities.
 */
import {
	DECIMAL_ZERO,
	cmpDecimal,
	divDecimal,
	formatDecimalFixed,
	formatDecimalPlain,
	maxDecimal,
	minDecimal,
	mulDecimal,
	parseDecimal,
	roundDecimal,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';

export type DecimalLike = string | number | ScaledDecimal | null | undefined;

export const ZERO: ScaledDecimal = DECIMAL_ZERO;
export const ONE: ScaledDecimal = { value: 1n, scale: 0 };
export const HUNDRED: ScaledDecimal = { value: 100n, scale: 0 };
export const THOUSAND: ScaledDecimal = { value: 1000n, scale: 0 };

const isScaledDecimal = (value: unknown): value is ScaledDecimal =>
	typeof value === 'object' &&
	value !== null &&
	'value' in value &&
	'scale' in value &&
	typeof value.value === 'bigint' &&
	typeof value.scale === 'number';

export function toDecimal(value: DecimalLike): ScaledDecimal {
	if (isScaledDecimal(value)) return value;
	if (typeof value === 'string') {
		const trimmed = value.trim();
		if (trimmed === '') return ZERO;
		return parseDecimal(trimmed) ?? ZERO;
	}
	if (typeof value === 'number' && Number.isFinite(value)) {
		return parseDecimal(String(value)) ?? ZERO;
	}
	return ZERO;
}

/** Converts a decimal string or number to a finite number for non-monetary UI charts/ratios. */
export const toNumber = (value: DecimalLike): number =>
	Number(formatDecimalPlain(toDecimal(value)));

export const isZeroDecimal = (value: ScaledDecimal): boolean => value.value === 0n;

export const isPositiveDecimal = (value: ScaledDecimal): boolean => value.value > 0n;

export const nonNegative = (value: ScaledDecimal): ScaledDecimal => maxDecimal(ZERO, value);

export const clampPct = (value: ScaledDecimal): ScaledDecimal =>
	minDecimal(HUNDRED, maxDecimal(ZERO, value));

export const roundHalf = (value: ScaledDecimal, scale: number): ScaledDecimal =>
	roundDecimal(value, scale, 'half-from-zero');

export function formatTrimmed(value: ScaledDecimal, scale: number): string {
	return formatDecimalPlain(roundHalf(value, scale));
}

export function moneyStr(value: ScaledDecimal): string {
	return formatDecimalFixed(value, 2, 'half-from-zero');
}

export const divSafe = (num: ScaledDecimal, den: ScaledDecimal, scale = 12): ScaledDecimal =>
	den.value === 0n ? ZERO : (divDecimal(num, den, scale, 'half-from-zero') ?? ZERO);

export const pctOf = (base: ScaledDecimal, ratePct: ScaledDecimal): ScaledDecimal =>
	roundHalf(divSafe(mulDecimal(base, ratePct), HUNDRED), 2);

/** Embodied carbon for display: kgCO2e below one tonne, tCO2e from there up. */
export function formatCarbon(kg: DecimalLike): string {
	const value = toDecimal(kg);
	return cmpDecimal(value, THOUSAND) < 0
		? `${formatTrimmed(value, 0)} kgCO₂e`
		: `${formatTrimmed(divSafe(value, THOUSAND), 1)} tCO₂e`;
}
