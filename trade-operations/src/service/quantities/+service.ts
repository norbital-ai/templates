// Pure zero-runtime-dep exact decimal units, SI mass conversions, regions, currency digits, and quantity formatting.
import {
	DECIMAL_ZERO,
	cmpDecimal,
	divDecimal,
	formatDecimalFixed,
	formatDecimalPlain,
	mulDecimal,
	parseDecimal,
	parseDecimalUnsafe,
	roundDecimal,
	subDecimal,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';

export const DEFAULT_STOCK_FRESH_MINUTES = 30;
export const KILOGRAMS: ReadonlySet<string> = new Set(['kg', 'kgs', '公斤', '千克']);
export const TONNES: ReadonlySet<string> = new Set(['t', 'mt', 'tonne', 'tonnes', '吨', '公吨']);

const ONE: ScaledDecimal = { value: 1n, scale: 0 };
const THOUSAND: ScaledDecimal = { value: 1000n, scale: 0 };
const MILLI: ScaledDecimal = { value: 1n, scale: 3 };

const ZERO_DIGIT_CURRENCIES: ReadonlySet<string> = new Set([
	'BIF',
	'CLP',
	'DJF',
	'GNF',
	'ISK',
	'JPY',
	'KMF',
	'KRW',
	'PYG',
	'RWF',
	'UGX',
	'VND',
	'VUV',
	'XAF',
	'XOF',
	'XPF'
]);
const THREE_DIGIT_CURRENCIES: ReadonlySet<string> = new Set([
	'BHD',
	'IQD',
	'JOD',
	'KWD',
	'LYD',
	'OMR',
	'TND'
]);
const FOUR_DIGIT_CURRENCIES: ReadonlySet<string> = new Set(['CLF', 'UYW']);

/** ISO 4217 minor-unit digits for `currency` (deterministic, locale-independent). */
export function currencyDigits(currency: string): number {
	const code = currency.trim().toUpperCase();
	if (ZERO_DIGIT_CURRENCIES.has(code)) return 0;
	if (THREE_DIGIT_CURRENCIES.has(code)) return 3;
	if (FOUR_DIGIT_CURRENCIES.has(code)) return 4;
	return 2;
}

const normUnit = (unit: string | null | undefined): string =>
	unit?.normalize('NFKC').trim().toLowerCase() ?? '';

/** Exact SI mass ratio `from -> to`, or `null` when incompatible. */
export function unitRatio(from: string, to: string): ScaledDecimal | null {
	const a = normUnit(from);
	const b = normUnit(to);
	if (!a || !b) return null;
	if (a === b) return ONE;
	if (KILOGRAMS.has(a) && KILOGRAMS.has(b)) return ONE;
	if (TONNES.has(a) && TONNES.has(b)) return ONE;
	if (TONNES.has(a) && KILOGRAMS.has(b)) return THOUSAND;
	if (KILOGRAMS.has(a) && TONNES.has(b)) return MILLI;
	return null;
}

const decimalOf = (value: string | number | null | undefined): ScaledDecimal | null => {
	const raw = value === null || value === undefined ? '' : String(value).trim();
	if (raw === '') return null;
	return parseDecimal(raw) ?? null;
};

/** Exact plain decimal string without trailing fractional zeros or scientific notation. */
export const plainDecimal = (value: string | ScaledDecimal): string =>
	formatDecimalPlain(typeof value === 'string' ? parseDecimalUnsafe(value) : value);

/** Whether a unit string represents kilograms (stored in KG, shown/edited in tonnes). */
export const isKgUnit = (unit: string | null | undefined): boolean => KILOGRAMS.has(normUnit(unit));

/** Whether a unit string represents metric tonnes. */
export const isTonneUnit = (unit: string | null | undefined): boolean => TONNES.has(normUnit(unit));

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
	if (!isKgUnit(unit)) return formatDecimalPlain(parsed);
	const divided = divDecimal(parsed, THOUSAND, 6, 'half-from-zero');
	return divided === undefined ? null : formatDecimalPlain(divided);
}

/** Converts a user-entered display quantity (tonnes for kg products) back to storage quantity (KG, scale 3). */
export function qtyToStorage(
	display: string | number | null | undefined,
	unit: string | null | undefined
): string | null {
	const parsed = decimalOf(display);
	if (parsed === null) return null;
	if (!isKgUnit(unit)) return formatDecimalPlain(roundDecimal(parsed, 3, 'half-from-zero'));
	return formatDecimalPlain(roundDecimal(mulDecimal(parsed, THOUSAND), 3, 'half-from-zero'));
}

/** Converts a stored unit price (per KG for kg products) to user-facing price (per tonne). */
export function priceToDisplay(
	stored: string | number | null | undefined,
	unit: string | null | undefined
): string | null {
	const parsed = decimalOf(stored);
	if (parsed === null) return null;
	if (!isKgUnit(unit)) return formatDecimalPlain(parsed);
	return formatDecimalPlain(roundDecimal(mulDecimal(parsed, THOUSAND), 8, 'half-from-zero'));
}

/** A price as a report tells it: for one of the unit people read, to the currency's cents. */
export function shownPrice(
	stored: string | null | undefined,
	unit: string | null | undefined,
	currency: string
): string | null {
	const price = priceToDisplay(stored, unit);
	return price ? formatDecimalFixed(parseDecimalUnsafe(price), currencyDigits(currency)) : null;
}

/** Converts a user-entered unit price (per tonne for kg products) back to storage price (per KG, scale 4). */
export function priceToStorage(
	display: string | number | null | undefined,
	unit: string | null | undefined
): string | null {
	const parsed = decimalOf(display);
	if (parsed === null) return null;
	if (!isKgUnit(unit)) return formatDecimalPlain(roundDecimal(parsed, 4, 'half-from-zero'));
	const divided = divDecimal(parsed, THOUSAND, 4, 'half-from-zero');
	return divided === undefined ? null : formatDecimalPlain(divided);
}

/** The stock pool key for a warehouse: strictly per individual warehouse (`warehouse:<id>`). Warehouse region (`group_code`) applies only to pricing floors / costing structure. */
export function regionKeyOf(
	warehouse: { readonly id: string; readonly group_code?: string | null } | null | undefined
): string | null {
	if (!warehouse) return null;
	return `warehouse:${warehouse.id}`;
}

/** Human-readable display label for a canonical `regionKeyOf` value (individual warehouse name). */
export function regionLabelOf(
	regionKey: string | null,
	warehouses: readonly {
		readonly id: string;
		readonly name: string;
		readonly group_code?: string | null;
		readonly group_name?: string | null;
	}[]
): string | null {
	if (!regionKey) return null;
	if (regionKey.startsWith('warehouse:')) {
		const id = regionKey.slice('warehouse:'.length);
		return warehouses.find((w) => w.id === id)?.name ?? id;
	}
	if (regionKey.startsWith('group:')) {
		const code = regionKey.slice('group:'.length);
		const named = warehouses.find((w) => w.group_code?.trim() === code && w.group_name?.trim());
		return named?.group_name?.trim() ?? code;
	}
	return regionKey;
}

export const normalizeUnit = (unit: string | null | undefined): string | null =>
	unit?.normalize('NFKC').trim().toLowerCase() || null;

/** Converts `qty` expressed in `fromUnit` into `toUnit` (exact SI mass conversion or identical unit), or `null` if incompatible. */
export function toBaseQty(
	qty: string | ScaledDecimal,
	fromUnit: string | null | undefined,
	toUnit: string | null | undefined
): ScaledDecimal | null {
	const from = fromUnit?.normalize('NFKC').trim();
	const to = toUnit?.normalize('NFKC').trim();
	if (!from || !to) return null;
	const ratio = unitRatio(from, to);
	if (ratio === null) return null;
	const value = typeof qty === 'string' ? parseDecimal(qty.trim()) : qty;
	if (value === undefined) return null;
	if (cmpDecimal(ratio, ONE) === 0) return value;
	return roundDecimal(mulDecimal(value, ratio), 6, 'half-from-zero');
}

/** Open remaining quantity of an order line: `0` when closed or over-shipped, else `quantity - coalesce(shipped, 0)`. */
export function computeOpenQty(line: {
	readonly quantity: string;
	readonly shipped_quantity?: string | null;
	readonly line_closed?: boolean | null;
}): ScaledDecimal {
	if (line.line_closed === true) return DECIMAL_ZERO;
	const qty = parseDecimal(line.quantity.trim());
	if (qty === undefined) return DECIMAL_ZERO;
	const shipped =
		line.shipped_quantity != null && line.shipped_quantity.trim() !== ''
			? (parseDecimal(line.shipped_quantity.trim()) ?? DECIMAL_ZERO)
			: DECIMAL_ZERO;
	const diff = subDecimal(qty, shipped);
	return cmpDecimal(diff, DECIMAL_ZERO) <= 0 ? DECIMAL_ZERO : diff;
}

/** Formats a `ScaledDecimal` to plain decimal text without trailing noise. */
export function formatQty(value: ScaledDecimal, maxScale = 3): string {
	const rounded = value.scale > maxScale ? roundDecimal(value, maxScale, 'half-from-zero') : value;
	return formatDecimalPlain(rounded);
}

/** Fixed-scale 3-decimal wire string for `decimal(scale: 3)` storage fields. */
export function fixedQty3(value: ScaledDecimal): string {
	return formatDecimalFixed(value, 3, 'half-from-zero');
}
