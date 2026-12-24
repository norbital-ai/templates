import { Decimal } from '@norbital-ai/fuselage';
import { BigDecimal, Option } from 'effect';
import { currencyDigits } from './purchase-listing.js';

export const KILOGRAMS = new Set(['kg', 'kgs', '公斤', '千克']);
export const TONNES = new Set(['t', 'mt', 'tonne', 'tonnes', '吨', '公吨']);
const THOUSAND = BigDecimal.fromBigInt(1000n);

const normalize = (unit: string | null | undefined): string =>
	unit?.normalize('NFKC').trim().toLowerCase() ?? '';

/** A stored or typed amount; `null` for none, or for what is no number. */
const decimalOf = (value: string | number | null | undefined) => {
	const raw = value === null || value === undefined ? '' : String(value).trim();
	return raw === '' ? null : Option.getOrNull(BigDecimal.fromString(raw));
};
/** Exact plain decimal string without trailing fractional zeros or scientific notation. */
export const plainDecimal = (value: BigDecimal.BigDecimal): string =>
	BigDecimal.format(BigDecimal.normalize(value));

/** Whether a unit string represents kilograms (stored in KG, shown/edited in tonnes). */
export const isKgUnit = (unit: string | null | undefined): boolean =>
	KILOGRAMS.has(normalize(unit));

/** Whether a unit string represents metric tonnes. */
export const isTonneUnit = (unit: string | null | undefined): boolean =>
	TONNES.has(normalize(unit));

/** User-facing unit label: `吨` (zh) or `MT` (en) for kg/tonne units; verbatim otherwise. */
export function displayUnit(unit: string | null | undefined, locale: string): string {
	if (isKgUnit(unit) || isTonneUnit(unit))
		return locale.toLowerCase().startsWith('zh') ? '吨' : 'MT';
	return unit?.trim() ?? '';
}

/** Default unit for new pricing floors: `吨` for kg (or unset) products, verbatim otherwise. */
export function floorDefaultUnit(productUnit: string | null | undefined): string {
	const trimmed = productUnit?.trim();
	if (!trimmed || isKgUnit(trimmed)) return '吨';
	return trimmed;
}

/** Converts a stored quantity (KG for kg products) to user-facing display quantity (tonnes). */
export function qtyToDisplay(
	stored: string | number | null | undefined,
	unit: string | null | undefined
): string | null {
	const parsed = decimalOf(stored);
	if (parsed === null) return null;
	if (!isKgUnit(unit)) return plainDecimal(parsed);
	return plainDecimal(
		BigDecimal.scale(BigDecimal.round(BigDecimal.divideUnsafe(parsed, THOUSAND), { scale: 6 }), 6)
	);
}

/** Converts a user-entered display quantity (tonnes for kg products) back to storage quantity (KG, scale 3). */
export function qtyToStorage(
	display: string | number | null | undefined,
	unit: string | null | undefined
): string | null {
	const parsed = decimalOf(display);
	if (parsed === null) return null;
	if (!isKgUnit(unit))
		return plainDecimal(BigDecimal.scale(BigDecimal.round(parsed, { scale: 3 }), 3));
	return plainDecimal(
		BigDecimal.scale(BigDecimal.round(BigDecimal.multiply(parsed, THOUSAND), { scale: 3 }), 3)
	);
}

/** Converts a stored unit price (per KG for kg products) to user-facing price (per tonne). */
export function priceToDisplay(
	stored: string | number | null | undefined,
	unit: string | null | undefined
): string | null {
	const parsed = decimalOf(stored);
	if (parsed === null) return null;
	if (!isKgUnit(unit)) return plainDecimal(parsed);
	return plainDecimal(
		BigDecimal.scale(BigDecimal.round(BigDecimal.multiply(parsed, THOUSAND), { scale: 8 }), 8)
	);
}

/** A price as a report tells it: for one of the unit people read, to the currency's cents. */
export function shownPrice(
	stored: string | null | undefined,
	unit: string | null | undefined,
	currency: string
): string | null {
	const price = priceToDisplay(stored, unit);
	return price && Decimal.text(BigDecimal.fromStringUnsafe(price), currencyDigits(currency));
}

/** Converts a user-entered unit price (per tonne for kg products) back to storage price (per KG, scale 4). */
export function priceToStorage(
	display: string | number | null | undefined,
	unit: string | null | undefined
): string | null {
	const parsed = decimalOf(display);
	if (parsed === null) return null;
	if (!isKgUnit(unit))
		return plainDecimal(BigDecimal.scale(BigDecimal.round(parsed, { scale: 4 }), 4));
	return plainDecimal(
		BigDecimal.scale(BigDecimal.round(BigDecimal.divideUnsafe(parsed, THOUSAND), { scale: 4 }), 4)
	);
}
