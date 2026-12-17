import type { Id, PlainDate, ReadAnswer } from '@norbital-ai/fuselage';
import { BigDecimal, Duration } from 'effect';
import { confirmedAt, feeds } from '../integration/kingdee/connection-status.js';
import {
	assessSupply,
	DEFAULT_STOCK_FRESH_MINUTES,
	formatQty,
	kingdeeOnlyLines,
	normalizeUnit,
	regionKeyOf,
	regionLabelOf,
	toBaseQty,
	type OpenLine
} from './stock-on-hand.js';

/** How far ahead the table looks for the first day a product runs short. */
const HORIZON_DAYS = 30;

/**
 * Stock by product and warehouse, and every open sales and purchase line. `stock_balance_history` is read only once a
 * row is opened.
 */
export const stockAvailabilityRead = {
	sys_integration: {
		where: { integration: { eq: 'kingdee' } },
		fields: ['name', 'active', 'status']
	},
	products: {
		fields: ['source', 'external_code', 'source_number', 'name', 'unit'],
		limit: 10000
	},
	commercial_settings: {
		where: { code: { eq: 'default' } },
		fields: ['stock_fresh_minutes'],
		limit: 1
	},
	warehouses: { fields: ['source', 'name', 'group_code', 'group_name', 'active'], limit: 10000 },
	stock_snapshots: {
		aggregate: { by: ['source', 'product', 'warehouse', 'unit'], sum: ['on_hand'] },
		limit: 10000
	},
	order_lines: {
		output: 'schedule' as const,
		where: {
			open_qty: { gt: '0' },
			order: { is: { active: { eq: true } } }
		},
		fields: ['order', 'group', 'product', 'unit', 'open_qty', 'created_at'],
		order: {
			fields: [
				'number',
				'direction',
				'ledger',
				'warehouse',
				'linked',
				'owner',
				'owner_name',
				'ordered_on',
				'estimated_delivery_date'
			]
		},
		group: { fields: ['sequence', 'label', 'estimated_delivery_date'] },
		limit: 10000
	},
	source_stock_commitments: {
		fields: ['source', 'observed_at', 'entries'],
		source: { fields: ['name'] },
		limit: 1000
	}
} as const;

export const logisticsStockAvailabilityRead = {
	...stockAvailabilityRead,
	products: { ...stockAvailabilityRead.products, output: 'logistics' },
	commercial_settings: { ...stockAvailabilityRead.commercial_settings, output: 'logistics' },
	stock_snapshots: { ...stockAvailabilityRead.stock_snapshots, output: 'logistics' }
} as const;

export const salesStockAvailabilityRead = {
	...stockAvailabilityRead,
	stock_snapshots: { ...stockAvailabilityRead.stock_snapshots, output: 'availability' }
} as const;

export type StockAvailabilityAnswer = ReadAnswer<typeof logisticsStockAvailabilityRead>;
type Product = StockAvailabilityAnswer['products']['rows'][number];
type Lot = StockAvailabilityAnswer['stock_snapshots']['rows'][number]['key'] & {
	readonly on_hand: string;
};

const ZERO = BigDecimal.fromBigInt(0n);

export type StockFigures = {
	readonly unit: string | null;
	/** Physically in stock, as Kingdee last confirmed it; `null` before the first read or where units do not convert. */
	readonly actual: string | null;
	readonly sales_in_window: string | null;
	readonly purchases_in_window: string | null;
	readonly on_hand: string | null;
	readonly short_from: PlainDate | null;
	/** The most it is short by within the horizon. */
	readonly short_by: string | null;
	/** Sales whose date has passed with goods still to ship. */
	readonly late_count: number;
	readonly late_quantity: string | null;
	readonly lines: readonly OpenLine[];
};
/** One warehouse region's part; a `null` key holds the orders that name no warehouse. */
export type RegionStock = StockFigures & {
	readonly region_key: string | null;
	readonly region: string | null;
};
/** One product: its figures over all regions together, and each region's own. */
export type ProductStock = StockFigures & {
	readonly $id: Id<'products'>;
	readonly source_id: Id<'sys_integration'>;
	readonly product: string;
	readonly code: string;
	readonly stock_as_of: string | null;
	readonly stock_fresh: boolean;
	readonly regions: readonly RegionStock[];
};

/** A product's stock and open lines, all together or in one region, in one unit. */
export type StockPart = {
	/** `null` where the lots do not share a unit, or none is known. */
	readonly unit: string | null;
	/** `null` before the ledger's first stock read or without a unit. */
	readonly actual: BigDecimal.BigDecimal | null;
	readonly lines: readonly OpenLine[];
};
export type ProductParts = StockPart & {
	readonly product: Product;
	readonly stock_as_of: string | null;
	readonly regions: readonly (StockPart & Pick<RegionStock, 'region_key' | 'region'>)[];
};
/** What the page, its forecast and the daily checks all start from: every product that is held, needed or coming. */
export function stockParts(
	answer: StockAvailabilityAnswer,
	/** The workspace's own day, as the save check counts it. */
	today: PlainDate
): readonly ProductParts[] {
	const ledgers = new Map(answer.sys_integration.rows.map((row) => [row.id, row]));
	const warehouses = answer.warehouses.rows;
	const regionOf = new Map<string, string | null>(warehouses.map((w) => [w.id, regionKeyOf(w)]));
	const regionFor = (warehouse: string | null | undefined) =>
		warehouse ? (regionOf.get(warehouse) ?? null) : null;

	const productsById = new Map(answer.products.rows.map((p) => [p.id, p]));
	const productsByCode = new Map(
		answer.products.rows.map((p) => [JSON.stringify([p.source, p.external_code]), p])
	);
	type Region = { readonly lots: Lot[]; readonly lines: OpenLine[] };
	const held = new Map<Product, Map<string | null, Region>>();
	const at = (product: Product, region: string | null) => {
		const regions = held.get(product) ?? new Map<string | null, Region>();
		held.set(product, regions);
		const found = regions.get(region) ?? { lots: [], lines: [] };
		regions.set(region, found);
		return found;
	};

	const listed = new Set(answer.stock_snapshots.rows.map(({ key }) => key.source));
	for (const { key, sum } of answer.stock_snapshots.rows) {
		const product = productsById.get(key.product);
		if (product?.source === key.source)
			at(product, regionFor(key.warehouse)).lots.push({ ...key, on_hand: sum?.on_hand ?? '0' });
	}
	for (const { id, order, group, open_qty, unit, created_at, product: code } of answer.order_lines
		.rows) {
		const product = productsById.get(code);
		if (!product || !order || !open_qty || order.ledger !== product.source) continue;
		at(product, regionFor(order.warehouse)).lines.push({
			lineId: id,
			orderId: order.id,
			orderNumber: order.number,
			direction: order.direction,
			linked: order.linked,
			ownerId: order.owner,
			ownerName: order.owner_name ?? null,
			batchLabel: group ? (group.label ?? `B${group.sequence}`) : '',
			date:
				group?.estimated_delivery_date ??
				order.estimated_delivery_date ??
				order.ordered_on ??
				today,
			openQty: open_qty,
			unit,
			createdAt: created_at,
			warehouseId: order.warehouse ?? null
		});
	}
	for (const { source, entries, observed_at } of answer.source_stock_commitments.rows)
		for (const line of kingdeeOnlyLines(entries)) {
			const product = productsByCode.get(JSON.stringify([source?.id, line.product_code]));
			if (!product) continue;
			at(product, regionFor(line.warehouse)).lines.push({
				lineId: `kingdee:${line.direction}:${line.reference}:${line.date}`,
				orderId: null,
				orderNumber: line.reference,
				direction: line.direction,
				linked: true,
				ownerId: null,
				ownerName: 'Kingdee',
				batchLabel: '',
				date: line.date,
				openQty: line.quantity,
				unit: line.unit ?? product.unit ?? '',
				createdAt: observed_at,
				warehouseId: line.warehouse
			});
		}

	const part = (product: Product, held: readonly Region[]): StockPart => {
		const lots = held.flatMap((region) => region.lots);
		const units = new Set(
			(lots.length > 0 ? lots.map((lot) => lot.unit ?? product.unit) : [product.unit]).map(
				normalizeUnit
			)
		);
		const unit = units.size === 1 ? (lots[0]?.unit ?? product.unit ?? null) : null;
		return {
			unit,
			actual:
				unit === null || !listed.has(product.source)
					? null
					: lots.reduce<BigDecimal.BigDecimal | null>((total, lot) => {
							const quantity = toBaseQty(lot.on_hand, lot.unit ?? unit, unit);
							return total === null || quantity === null ? null : BigDecimal.sum(total, quantity);
						}, ZERO),
			lines: held.flatMap((region) => region.lines)
		};
	};
	return [...held].map(([product, regions]) => {
		const ledger = ledgers.get(product.source);
		return {
			...part(product, [...regions.values()]),
			product,
			stock_as_of: ledger && listed.has(product.source) ? confirmedAt(ledger, feeds.stock) : null,
			regions: [...regions].map(([region_key, region]) => ({
				...part(product, [region]),
				region_key,
				region: regionLabelOf(region_key, warehouses)
			}))
		};
	});
}

/** What is on hand of every product, in all and in each region, as the page shows it. */
export function stockAvailability(
	answer: StockAvailabilityAnswer,
	{ today, now }: { readonly today: PlainDate; readonly now: number }
): readonly ProductStock[] {
	const freshness = Duration.toMillis(
		Duration.minutes(
			answer.commercial_settings.rows[0]?.stock_fresh_minutes ?? DEFAULT_STOCK_FRESH_MINUTES
		)
	);
	const figures = (product: Product, { unit, actual, lines }: StockPart): StockFigures => {
		const supply = assessSupply({ today, horizonDays: HORIZON_DAYS, actual, unit, lines });
		const other = lines.find((line) => unit && toBaseQty('1', line.unit, unit) === null)?.unit;
		const shown = (value: BigDecimal.BigDecimal) => (supply.known ? formatQty(value) : null);
		return {
			unit: unit && other ? `${unit} / ${other}` : (unit ?? other ?? product.unit ?? null),
			actual: supply.stocked ? formatQty(supply.actual) : null,
			sales_in_window: shown(supply.salesInWindow),
			purchases_in_window: shown(supply.purchasesInWindow),
			on_hand: shown(supply.onHand),
			short_from: supply.short?.from ?? null,
			short_by: supply.short && shown(supply.short.most),
			late_count: supply.lateSales.length,
			late_quantity: shown(BigDecimal.sumAll(supply.lateSales.map((line) => line.quantity))),
			lines
		};
	};
	return stockParts(answer, today).map(({ product, stock_as_of, regions, ...whole }) => ({
		...figures(product, whole),
		$id: product.id,
		source_id: product.source,
		product: product.name,
		code: product.source_number ?? product.external_code,
		stock_as_of,
		stock_fresh: stock_as_of !== null && Math.abs(now - Date.parse(stock_as_of)) < freshness,
		regions: regions.map(({ region_key, region, ...part }) => ({
			...figures(product, part),
			region_key,
			region
		}))
	}));
}

/** The lowest On hand first, and what is not known last. */
export const byOnHand = (
	a: Pick<ProductStock, 'on_hand' | 'code'>,
	b: Pick<ProductStock, 'on_hand' | 'code'>
) => {
	const order = (row: Pick<ProductStock, 'on_hand'>) =>
		row.on_hand === null ? Number.MAX_VALUE : Number(row.on_hand);
	return order(a) - order(b) || a.code.localeCompare(b.code);
};

/** Every region together, or one region's key; orders that name no warehouse are `none`. */
export type StockScope = 'all' | 'none' | (string & {});
export const scopeOf = (region: Pick<RegionStock, 'region_key'>): StockScope =>
	region.region_key ?? 'none';
