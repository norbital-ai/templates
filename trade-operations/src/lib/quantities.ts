import { BigDecimal, DateTime, Option } from 'effect';
import { PlainDate, type PlainDate as FuselagePlainDate } from '@norbital-ai/fuselage';
import { numeric, unitRatio } from './commercial.js';

export const DEFAULT_STOCK_FRESH_MINUTES = 30;

const ZERO = BigDecimal.fromBigInt(0n);

/** The region a warehouse is in: its group's code, else the warehouse on its own. */
export function regionKeyOf(
	warehouse: { readonly id: string; readonly group_code?: string | null } | null | undefined
): string | null {
	if (!warehouse) return null;
	const code = warehouse.group_code?.trim();
	return code ? `group:${code}` : `warehouse:${warehouse.id}`;
}

/** Human-readable display label for a canonical `regionKeyOf` value. */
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
	if (regionKey.startsWith('group:')) {
		const code = regionKey.slice('group:'.length);
		const named = warehouses.find((w) => w.group_code?.trim() === code && w.group_name?.trim());
		return named?.group_name?.trim() ?? code;
	}
	if (regionKey.startsWith('warehouse:')) {
		const id = regionKey.slice('warehouse:'.length);
		return warehouses.find((w) => w.id === id)?.name ?? id;
	}
	return regionKey;
}

/** Pure calendar day addition on ISO `YYYY-MM-DD` dates without local timezone drift. */
export function addDays(date: FuselagePlainDate, days: number): FuselagePlainDate {
	const dt = DateTime.makeUnsafe(date);
	return PlainDate.unsafe(DateTime.formatIsoDateUtc(DateTime.add(dt, { days })));
}

export const normalizeUnit = (unit: string | null | undefined): string | null =>
	unit?.normalize('NFKC').trim().toLowerCase() || null;

/** Converts `qty` expressed in `fromUnit` into `toUnit` (exact SI mass conversion or identical unit), or `null` if incompatible. */
export function toBaseQty(
	qty: string | BigDecimal.BigDecimal,
	fromUnit: string | null | undefined,
	toUnit: string | null | undefined
): BigDecimal.BigDecimal | null {
	const from = fromUnit?.normalize('NFKC').trim();
	const to = toUnit?.normalize('NFKC').trim();
	if (!from || !to) return null;
	const ratio = unitRatio(from, to);
	if (ratio === null) return null;
	const value = typeof qty === 'string' ? BigDecimal.fromString(qty.trim()) : Option.some(qty);
	if (Option.isNone(value)) return null;
	if (BigDecimal.equals(ratio, BigDecimal.fromBigInt(1n))) return value.value;
	return BigDecimal.scale(
		BigDecimal.round(BigDecimal.multiply(value.value, ratio), { scale: 6 }),
		6
	);
}

/** Open remaining quantity of an order line: `0` when closed or over-shipped, else `quantity - coalesce(shipped, 0)`. */
export function computeOpenQty(line: {
	readonly quantity: string;
	readonly shipped_quantity?: string | null;
	readonly line_closed?: boolean | null;
}): BigDecimal.BigDecimal {
	if (line.line_closed === true) return ZERO;
	const qty = BigDecimal.fromString(line.quantity.trim());
	if (Option.isNone(qty)) return ZERO;
	const shipped =
		line.shipped_quantity != null && line.shipped_quantity.trim() !== ''
			? Option.getOrElse(BigDecimal.fromString(line.shipped_quantity.trim()), () => ZERO)
			: ZERO;
	const diff = BigDecimal.subtract(qty.value, shipped);
	return BigDecimal.isLessThanOrEqualTo(diff, ZERO) ? ZERO : diff;
}

// one formatter for each number of decimals a quantity is written with: building one costs more than formatting
const plain = new Map<number, Intl.NumberFormat>();
const plainWith = (decimals: number) => {
	const held = plain.get(decimals);
	if (held) return held;
	const made = new Intl.NumberFormat('en', {
		useGrouping: false,
		minimumFractionDigits: 0,
		maximumFractionDigits: decimals
	});
	plain.set(decimals, made);
	return made;
};
const three = new Intl.NumberFormat('en', {
	useGrouping: false,
	minimumFractionDigits: 3,
	maximumFractionDigits: 3
});

/** Formats a BigDecimal to plain decimal text without trailing noise. */
export function formatQty(value: BigDecimal.BigDecimal, maxScale = 3): string {
	const rounded =
		value.scale > maxScale
			? BigDecimal.scale(BigDecimal.round(value, { scale: maxScale }), maxScale)
			: value;
	return plainWith(Math.max(0, rounded.scale)).format(numeric(BigDecimal.format(rounded)));
}

/** Fixed-scale 3-decimal wire string for `decimal(scale: 3)` storage fields. */
export function fixedQty3(value: BigDecimal.BigDecimal): string {
	const scaled = BigDecimal.scale(BigDecimal.round(value, { scale: 3 }), 3);
	return three.format(numeric(BigDecimal.format(scaled)));
}
