// Direct-import formal verification of exact BigInt decimal clamping, rounding, division, percentage, and carbon formatting.
import { cmpDecimal } from '@norbital-ai/fuselage/pure';
import {
	clampPct,
	divSafe,
	formatCarbon,
	formatTrimmed,
	HUNDRED,
	isPositiveDecimal,
	isZeroDecimal,
	moneyStr,
	nonNegative,
	ONE,
	pctOf,
	roundHalf,
	toDecimal,
	toNumber,
	ZERO
} from './+service.ts';

type RawVal = '-5' | '0' | '12.345' | '150' | '1500';
type DenVal = '0' | '2' | '3';

let rawVal: RawVal = '12.345';
let denVal: DenVal = '2';

export function setDecimalCase(rv: RawVal, dv: DenVal) {
	rawVal = rv;
	denVal = dv;
}

/** Decimal primitives stay exact, non-negative/pct clamped, zero-division safe, and half-from-zero rounded. */
export function decimalPrimitivesSound() {
	const d = toDecimal(rawVal);
	const den = toDecimal(denVal);
	if (isZeroDecimal(d) !== (rawVal === '0')) return false;
	if (isPositiveDecimal(d) !== (rawVal !== '-5' && rawVal !== '0')) return false;

	const nn = nonNegative(d);
	if (cmpDecimal(nn, ZERO) < 0) return false;
	const pct = clampPct(d);
	if (cmpDecimal(pct, ZERO) < 0 || cmpDecimal(pct, HUNDRED) > 0) return false;

	if (rawVal === '12.345') {
		if (moneyStr(roundHalf(d, 2)) !== '12.35') return false;
		if (formatTrimmed(d, 2) !== '12.35') return false;
	}
	if (toNumber(ONE) !== 1) return false;

	const q = divSafe(d, den);
	if (denVal === '0' && !isZeroDecimal(q)) return false;

	const tax = pctOf(toDecimal('100.00'), toDecimal('9'));
	if (moneyStr(tax) !== '9.00') return false;

	const carbon = formatCarbon(rawVal);
	if (rawVal === '1500' && !carbon.endsWith('tCO₂e')) return false;
	if (rawVal !== '1500' && !carbon.endsWith('kgCO₂e')) return false;
	return true;
}
