import { PlainDate, type ReadAnswer, type Row } from '@norbital-ai/fuselage';
import { BigDecimal } from 'effect';
import { unitRatio } from './commercial.js';
import { currencyDigits, fixedDecimal } from './purchase-listing.js';
import { displayUnit, qtyToDisplay } from './unit-display.js';

/** The oldest day of each age group; older stock is `over_180`, and a lot without a receipt is `unknown`. */
const AGE_GROUPS = [
	['0_30', 30],
	['31_90', 90],
	['91_180', 180]
] as const;
export const stockAges = ['0_30', '31_90', '91_180', 'over_180', 'unknown'] as const;
type StockAge = (typeof stockAges)[number];
export const stockAgeOf = (days: number | null): StockAge =>
	days === null ? 'unknown' : (AGE_GROUPS.find(([, upTo]) => days <= upTo)?.[0] ?? 'over_180');

const lots = {
	fields: ['source', 'lot_number', 'unit', 'on_hand', 'received_on', 'arrived_on', 'shipped_on'],
	where: { on_hand: { ne: '0' } },
	product: { fields: ['external_code', 'source_number', 'name'] },
	warehouse: { fields: ['name', 'group_code', 'group_name'] },
	limit: 10_000
} as const;
export const stockAgingRead = { stock_snapshots: lots } as const;
export const salesStockAgingRead = {
	stock_snapshots: { ...lots, output: 'availability' }
} as const;
export const logisticsStockAgingRead = {
	stock_snapshots: { ...lots, output: 'logistics' }
} as const;
/** What each lot was bought for, for people who may see costs. */
export const lotPricesRead = {
	source_lot_costs: { fields: ['source', 'currency', 'entries'], limit: 1000 }
} as const;

type StockLot = ReadAnswer<typeof logisticsStockAgingRead>['stock_snapshots']['rows'][number];
type LotPrices = Pick<Row<'source_lot_costs'>, 'source' | 'currency' | 'entries'>;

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
						? fixedDecimal(
								BigDecimal.multiply(
									BigDecimal.multiply(BigDecimal.fromStringUnsafe(lot.on_hand), ratio),
									BigDecimal.fromStringUnsafe(price.unit_cost)
								),
								currencyDigits(price.currency)
							)
						: null
			};
		})
		.sort(
			(a, b) =>
				(b.days_held ?? -1) - (a.days_held ?? -1) ||
				a.product.localeCompare(b.product) ||
				(a.lot_number ?? '').localeCompare(b.lot_number ?? '')
		);
}
export type StockAgingRow = ReturnType<typeof stockAging>[number];

/** How much is in stock per age group, for each unit. */
export const stockAgeTotals = (rows: readonly StockAgingRow[]) =>
	[...Map.groupBy(rows, (row) => row.unit)].map(([unit, held]) => ({
		unit,
		groups: stockAges.flatMap((age) => {
			const aged = held.filter((row) => stockAgeOf(row.days_held) === age);
			return aged.length === 0
				? []
				: [
						{
							age,
							lots: aged.length,
							quantity: BigDecimal.format(
								BigDecimal.sumAll(
									aged.map((row) => BigDecimal.fromStringUnsafe(row.quantity ?? '0'))
								)
							)
						}
					];
		})
	}));
