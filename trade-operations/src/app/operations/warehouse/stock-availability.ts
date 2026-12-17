import { PlainDate, type Id, type ReadAnswer } from '@norbital-ai/fuselage';
import { BigDecimal, DateTime, Duration } from 'effect';
import { confirmedAt, feeds, type Ledger } from '../../../integration/kingdee/connection-status.js';
import {
	buildDailyStockCurve,
	DEFAULT_OVERDUE_STALE_DAYS,
	DEFAULT_RESERVATION_WINDOW_DAYS,
	DEFAULT_STOCK_FRESH_MINUTES,
	formatQty,
	normalizeUnit,
	regionKeyOf,
	regionLabelOf,
	toBaseQty,
	type ScheduleLineInput
} from '../../../lib/stock-reservations.js';

/**
 * 3-axis stock availability read: physical `stock_snapshots` (Actual) + price-free `order_lines`
 * (`schedule` output) for Committed reservations and 30-day daily projected curves.
 * `stock_balance_history` is intentionally NOT read here — it lazy-loads only when a row is tapped.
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
		fields: ['stock_fresh_minutes', 'reservation_window_days', 'overdue_stale_days'],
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
		fields: [
			'order',
			'group',
			'product',
			'product_code',
			'product_name',
			'unit',
			'quantity',
			'shipped_quantity',
			'line_closed',
			'open_qty',
			'reserved',
			'created_at'
		],
		order: {
			fields: [
				'number',
				'direction',
				'ledger',
				'warehouse',
				'linked',
				'archived',
				'active',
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
type Warehouse = StockAvailabilityAnswer['warehouses']['rows'][number];
type Lot = StockAvailabilityAnswer['stock_snapshots']['rows'][number]['key'] & {
	readonly on_hand: string;
};
type ScheduleRow = StockAvailabilityAnswer['order_lines']['rows'][number];

const ZERO = BigDecimal.fromBigInt(0n);

export type StockAvailabilityRow = {
	readonly $id: string;
	readonly source_id: Id<'sys_integration'>;
	readonly product_id: Id<'products'>;
	readonly region_key: string | null;
	readonly region_code: string | null;
	readonly region: string | null;
	readonly active: boolean;
	readonly product: string;
	readonly code: string;
	readonly unit: string | null;
	readonly on_hand: string | null;
	readonly committed: string | null;
	readonly free_now: string | null;
	readonly low_30d: string | null;
	readonly low_30d_date: ReturnType<typeof PlainDate.make> | null;
	readonly unreserved_7d_count: number;
	readonly unreserved_7d_qty: string | null;
	readonly over_committed: boolean;
	readonly short: boolean;
	readonly needs_attention: boolean;
	readonly ledger: string;
	readonly stock_as_of: string | null;
	readonly stock_fresh: boolean;
	readonly window_days: number;
	readonly stale_days: number;
	readonly schedule_lines: readonly ScheduleLineInput[];
	readonly unassigned_lines: readonly ScheduleLineInput[];
};

/**
 * Computes the 3-axis inventory summary per `(source, product, region_key)`:
 * - **Actual:** `SUM(stock_snapshots.on_hand)`
 * - **Committed:** `SUM(open_qty)` of approved active reserved SO lines inside `<= today + windowDays`
 * - **Free Now:** `Actual - Committed`
 * - **30d Proj. Low:** minimum daily `Projected(t)` across `[today, today + 30d]`
 */
export function stockAvailability(
	answer: StockAvailabilityAnswer,
	now: number
): readonly StockAvailabilityRow[] {
	const settings = answer.commercial_settings.rows[0];
	const freshMinutes = settings?.stock_fresh_minutes ?? DEFAULT_STOCK_FRESH_MINUTES;
	const windowDays = settings?.reservation_window_days ?? DEFAULT_RESERVATION_WINDOW_DAYS;
	const staleDays = settings?.overdue_stale_days ?? DEFAULT_OVERDUE_STALE_DAYS;
	const freshness = Duration.toMillis(Duration.minutes(freshMinutes));
	const today = PlainDate.unsafe(DateTime.formatIsoDateUtc(DateTime.makeUnsafe(now)));

	const ledgers = new Map<string, Ledger & { readonly name?: string }>(
		answer.sys_integration.rows.map((row) => [row.id, row])
	);
	const confirmed = (source: string, feed: (typeof feeds)[keyof typeof feeds]) => {
		const ledger = ledgers.get(source);
		return ledger ? confirmedAt(ledger, feed) : null;
	};
	const fresh = (date: string | null) =>
		date !== null && Math.abs(now - Date.parse(date)) < freshness;

	const warehouses = answer.warehouses.rows;
	const warehouseById = new Map<string, Warehouse>(warehouses.map((w) => [w.id, w]));
	const activeRegionKeys = new Set<string>();
	for (const w of warehouses) {
		const rk = regionKeyOf(w);
		if (rk && w.active) activeRegionKeys.add(rk);
	}

	const productsById = new Map<string, Product>(answer.products.rows.map((p) => [p.id, p]));
	const productsByCode = new Map<string, Product>(
		answer.products.rows.map((p) => [JSON.stringify([p.source, p.external_code]), p])
	);

	type Bucket = {
		readonly product: Product;
		readonly lots: Lot[];
		readonly linesByRegion: Map<string | null, ScheduleLineInput[]>;
	};
	const buckets = new Map<string, Bucket>();
	const ensureBucket = (product: Product) => {
		const id = JSON.stringify([product.source, product.id]);
		const existing = buckets.get(id);
		if (existing) return existing;
		const created: Bucket = { product, lots: [], linesByRegion: new Map() };
		buckets.set(id, created);
		return created;
	};

	const lots: Lot[] = answer.stock_snapshots.rows.map(({ key, sum }) => ({
		...key,
		on_hand: sum?.on_hand ?? '0'
	}));
	const listedSources = new Set<string>(lots.map((l) => l.source));
	for (const lot of lots) {
		const product = productsById.get(lot.product);
		if (product?.source === lot.source) ensureBucket(product).lots.push(lot);
	}

	const toScheduleLine = (
		row: ScheduleRow
	): { rk: string | null; line: ScheduleLineInput } | null => {
		if (!row.order || !row.open_qty) return null;
		const deliveryDate =
			row.group?.estimated_delivery_date ??
			row.order.estimated_delivery_date ??
			row.order.ordered_on;
		const wh = row.order.warehouse ? warehouseById.get(row.order.warehouse) : undefined;
		const rk = regionKeyOf(wh);
		return {
			rk,
			line: {
				lineId: row.id,
				orderId: row.order.id,
				orderNumber: row.order.number,
				direction: row.order.direction,
				linked: row.order.linked,
				ownerId: row.order.owner,
				ownerName: row.order.owner_name ?? null,
				groupId: row.group?.id ?? null,
				groupSequence: row.group?.sequence ?? null,
				groupLabel: row.group?.label ?? null,
				deliveryDate,
				openQty: row.open_qty,
				unit: row.unit,
				reserved: row.reserved,
				createdAt: row.created_at,
				warehouseId: row.order.warehouse
			}
		};
	};

	// Index active workspace order lines by product and canonical region key.
	const seenOrderLineKeys = new Set<string>();
	for (const row of answer.order_lines.rows) {
		const product = productsById.get(row.product);
		if (!product || !row.order || row.order.ledger !== product.source) continue;
		const mapped = toScheduleLine(row);
		if (!mapped) continue;
		const bucket = ensureBucket(product);
		const list = bucket.linesByRegion.get(mapped.rk) ?? [];
		list.push(mapped.line);
		bucket.linesByRegion.set(mapped.rk, list);
		seenOrderLineKeys.add(`${row.order.id}:${product.id}`);
	}

	// Surface Kingdee-only unmirrored commitments (no local order_id) in their region or unassigned bucket.
	for (const snap of answer.source_stock_commitments.rows) {
		const sourceId = snap.source?.id;
		if (!sourceId) continue;
		for (const entry of snap.entries) {
			const product = productsByCode.get(JSON.stringify([sourceId, entry.product_code]));
			if (!product) continue;
			const wh = entry.warehouse ? warehouseById.get(entry.warehouse) : undefined;
			const rk = regionKeyOf(wh);
			const rawOrders =
				entry.orders && entry.orders.length > 0
					? entry.orders
					: [
							{ reference: 'Kingdee', order_id: null, quantity: entry.quantity, delivery_on: today }
						];
			const unlinkedOrders = rawOrders.filter(
				(o) => !o.order_id || !seenOrderLineKeys.has(`${o.order_id}:${product.id}`)
			);
			if (unlinkedOrders.length === 0) continue;
			const bucket = ensureBucket(product);
			const list = bucket.linesByRegion.get(rk) ?? [];
			for (const o of unlinkedOrders) {
				list.push({
					lineId: `kingdee:${sourceId}:${entry.direction}:${o.reference}:${o.delivery_on ?? ''}`,
					orderId: o.order_id ?? '',
					orderNumber: o.reference,
					direction: entry.direction === 'out' ? 'sales' : 'purchasing',
					linked: true,
					ownerId: '',
					ownerName: 'Kingdee',
					groupId: null,
					groupSequence: 1,
					groupLabel: null,
					deliveryDate: o.delivery_on ?? today,
					openQty: o.quantity,
					unit: entry.unit ?? product.unit ?? '',
					reserved: false,
					createdAt: snap.observed_at,
					warehouseId: entry.warehouse ?? null
				});
			}
			bucket.linesByRegion.set(rk, list);
		}
	}

	return [...buckets.values()].flatMap(({ product, lots: productLots, linesByRegion }) => {
		const source = product.source;
		const lotsByRegion = Map.groupBy(productLots, (lot) =>
			regionKeyOf(warehouseById.get(lot.warehouse))
		);
		const regionKeys = new Set<string | null>([...lotsByRegion.keys(), ...linesByRegion.keys()]);
		const unassignedLines = linesByRegion.get(null) ?? [];
		const stockTime =
			productLots.length > 0 || listedSources.has(source) ? confirmed(source, feeds.stock) : null;
		const stockIsFresh = fresh(stockTime);
		const ledgerName = ledgers.get(source)?.name ?? source;

		return [...regionKeys].map((rk) => {
			const hereLots = lotsByRegion.get(rk) ?? [];
			const hereLines = linesByRegion.get(rk) ?? [];
			const stockUnits = new Set(
				hereLots.length > 0
					? hereLots.map((l) => normalizeUnit(l.unit ?? product.unit ?? null))
					: [normalizeUnit(product.unit ?? null)]
			);
			const stockKnown = stockUnits.size === 1 && !stockUnits.has(null);
			const stockUnit = stockKnown ? (hereLots[0]?.unit ?? product.unit ?? null) : null;

			let onHand: BigDecimal.BigDecimal | null = null;
			if (stockKnown && stockUnit) {
				if (hereLots.length > 0) {
					let total = ZERO;
					let ok = true;
					for (const lot of hereLots) {
						const q = toBaseQty(lot.on_hand, lot.unit ?? stockUnit, stockUnit);
						if (q === null) {
							ok = false;
							break;
						}
						total = BigDecimal.sum(total, q);
					}
					onHand = ok ? total : null;
				} else if (listedSources.has(source)) {
					onHand = ZERO;
				}
			}

			const curve = buildDailyStockCurve({
				today,
				historyDays: 0,
				horizonDays: 30,
				windowDays,
				staleDays,
				actualOnHand: onHand,
				stockUnit,
				lines: hereLines
			});

			const incompatibleUnits = hereLines
				.map((l) => l.unit)
				.find((u) => stockUnit && u && toBaseQty('1', u, stockUnit) === null);
			const displayUnitLabel =
				stockUnit && incompatibleUnits
					? `${stockUnit} / ${incompatibleUnits}`
					: (stockUnit ?? incompatibleUnits ?? product.unit ?? null);

			const regionLabel = regionLabelOf(rk, warehouses);
			const regionCode = rk?.startsWith('group:') ? rk.slice('group:'.length) : rk;

			return {
				$id: JSON.stringify([source, product.id, rk]),
				source_id: source,
				product_id: product.id,
				region_key: rk,
				region_code: regionCode,
				region: regionLabel,
				active: rk !== null && activeRegionKeys.has(rk),
				product: product.name,
				code: product.source_number ?? product.external_code,
				unit: displayUnitLabel,
				on_hand: onHand !== null ? formatQty(onHand) : null,
				committed: curve.unitCompatible ? formatQty(curve.committed) : null,
				free_now: onHand !== null && curve.unitCompatible ? formatQty(curve.freeNow) : null,
				low_30d:
					onHand !== null && curve.unitCompatible && curve.lowestProjected !== null
						? formatQty(curve.lowestProjected.balance)
						: null,
				low_30d_date:
					onHand !== null && curve.unitCompatible ? (curve.lowestProjected?.date ?? null) : null,
				unreserved_7d_count: curve.unreservedWithinWindowCount,
				unreserved_7d_qty:
					curve.unreservedWithinWindowCount > 0 && curve.unitCompatible
						? formatQty(curve.unreservedWithinWindowQty)
						: null,
				over_committed: curve.overCommitted,
				short:
					curve.lowestProjected !== null && BigDecimal.isNegative(curve.lowestProjected.balance),
				needs_attention: curve.needsAttention,
				ledger: ledgerName,
				stock_as_of: stockTime,
				stock_fresh: stockIsFresh,
				window_days: windowDays,
				stale_days: staleDays,
				schedule_lines: hereLines,
				unassigned_lines: rk === null ? [] : unassignedLines
			};
		});
	});
}
