// Pure zero-runtime-dep inventory stock aging, lot valuation, holder rollups, and age-bucket totals service.
import {
	DECIMAL_ZERO,
	PlainDate,
	addDecimal,
	cmpDecimal,
	formatDecimalFixed,
	mulDecimal,
	parseDecimalUnsafe,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import type { QueryRow, Row } from '@norbital-ai/fuselage';
import { currencyDigits, displayUnit, qtyToDisplay, unitRatio } from '../quantities/+service.js';

const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The oldest day of each age group; older stock is `over_180`, and a lot without a receipt is `unknown`. */
const AGE_GROUPS = [
	['0_30', 30],
	['31_90', 90],
	['91_180', 180]
] as const;

export const stockAges = ['0_30', '31_90', '91_180', 'over_180', 'unknown'] as const;
export type StockAge = (typeof stockAges)[number];

export const stockAgeOf = (days: number | null): StockAge =>
	days === null ? 'unknown' : (AGE_GROUPS.find(([, upTo]) => days <= upTo)?.[0] ?? 'over_180');

export const stockAgingRead = {
	name: 'lots',
	where: { on_hand: { ne: '0' } },
	limit: 10_000
} as const;

/** What each lot was bought for, for people who may see costs. */
export const lotPricesRead = { name: 'row', limit: 1000 } as const;

type StockLot = QueryRow<'stock_snapshots', 'lots'>;
type LotPrices = Pick<Row<'source_lot_costs'>, 'source' | 'currency' | 'entries'>;

const sumFixed = (amounts: readonly (string | null)[], digits: number): string => {
	let sum: ScaledDecimal = DECIMAL_ZERO;
	for (const amount of amounts) sum = addDecimal(sum, parseDecimalUnsafe(amount ?? '0'));
	return formatDecimalFixed(sum, digits);
};

/** Every lot in stock, oldest first, then those whose receipt is not known. */
export function stockAging(
	lots: readonly StockLot[],
	prices: readonly LotPrices[],
	today: PlainDate,
	locale: string
) {
	const key = (source: string, product: string | undefined, lot: string | null) =>
		JSON.stringify([source, product, lot?.trim()]);
	const priceOf = new Map(
		prices.flatMap(({ source, currency, entries }) =>
			entries.map(
				(entry) =>
					[key(source, entry.product_code, entry.lot_number), { ...entry, currency }] as const
			)
		)
	);
	return lots
		.map((lot) => {
			const price = priceOf.get(key(lot.source, lot.product?.external_code, lot.lot_number));
			const ratio = price && lot.unit ? unitRatio(lot.unit, price.unit) : null;
			const days = lot.received_on && PlainDate.diffDays(today, lot.received_on);
			return {
				$id: lot.id,
				code: lot.product?.source_number ?? null,
				product: lot.product?.name ?? '—',
				lot_number: lot.lot_number,
				warehouse: lot.warehouse?.name ?? '—',
				region: lot.warehouse?.group_name || lot.warehouse?.group_code || '—',
				quantity: qtyToDisplay(lot.on_hand, lot.unit),
				unit: displayUnit(lot.unit, locale),
				received_on: lot.received_on,
				days_held: days,
				arrived_on: lot.arrived_on,
				shipped_on: lot.shipped_on,
				currency: price?.currency ?? null,
				value:
					price && ratio
						? formatDecimalFixed(
								mulDecimal(
									mulDecimal(parseDecimalUnsafe(lot.on_hand), ratio),
									parseDecimalUnsafe(price.unit_cost)
								),
								currencyDigits(price.currency)
							)
						: null
			};
		})
		.sort(
			(a, b) =>
				(b.days_held ?? -1) - (a.days_held ?? -1) ||
				compareAscii(a.product, b.product) ||
				compareAscii(a.lot_number ?? '', b.lot_number ?? '')
		);
}
export type StockAgingRow = ReturnType<typeof stockAging>[number];

/** Which product or warehouse, in which unit, a lot counts towards. */
export const stockHolder = (row: StockAgingRow, by: 'product' | 'warehouse') =>
	JSON.stringify([row[by], by === 'product' ? row.code : row.region, row.unit]);

/** The lots of each product or warehouse added up, a unit at a time, the most held first. */
export const stockHeld = (rows: readonly StockAgingRow[], by: 'product' | 'warehouse') => {
	const groups = new Map<string, StockAgingRow[]>();
	for (const row of rows) {
		const k = stockHolder(row, by);
		const list = groups.get(k);
		if (list) list.push(row);
		else groups.set(k, [row]);
	}
	return [...groups]
		.flatMap(([key, held]) => {
			const [first] = held;
			if (!first) return [];
			const aged = (age: StockAge) => {
				const own = held.filter((row) => stockAgeOf(row.days_held) === age);
				return own.length === 0
					? null
					: sumFixed(
							own.map(({ quantity }) => quantity),
							3
						);
			};
			// a lot without a price leaves the value of the whole unknown
			const valued =
				first.currency !== null &&
				held.every((row) => row.value !== null && row.currency === first.currency);
			return [
				{
					key,
					name: first[by],
					code: by === 'product' ? first.code : first.region,
					unit: first.unit,
					lots: held.length,
					quantity: sumFixed(
						held.map(({ quantity }) => quantity),
						3
					),
					'0_30': aged('0_30'),
					'31_90': aged('31_90'),
					'91_180': aged('91_180'),
					over_180: aged('over_180'),
					unknown: aged('unknown'),
					oldest: held.reduce<number | null>(
						(most, { days_held: days }) => (days === null ? most : Math.max(most ?? 0, days)),
						null
					),
					currency: first.currency,
					value:
						valued && first.currency !== null
							? sumFixed(
									held.map(({ value }) => value),
									currencyDigits(first.currency)
								)
							: null
				}
			];
		})
		.sort(
			(a, b) =>
				cmpDecimal(parseDecimalUnsafe(b.quantity), parseDecimalUnsafe(a.quantity)) ||
				compareAscii(a.name, b.name)
		);
};
export type StockHeldRow = ReturnType<typeof stockHeld>[number];

/** How much is in stock per age group, for each unit. */
export const stockAgeTotals = (rows: readonly StockAgingRow[]) => {
	const byUnit = new Map<string, StockAgingRow[]>();
	for (const row of rows) {
		const list = byUnit.get(row.unit);
		if (list) list.push(row);
		else byUnit.set(row.unit, [row]);
	}
	return [...byUnit].map(([unit, held]) => ({
		unit,
		groups: stockAges.flatMap((age) => {
			const aged = held.filter((row) => stockAgeOf(row.days_held) === age);
			return aged.length === 0
				? []
				: [
						{
							age,
							lots: aged.length,
							quantity: sumFixed(
								aged.map(({ quantity }) => quantity),
								3
							)
						}
					];
		})
	}));
};
