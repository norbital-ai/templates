import { BigDecimal, DateTime, Duration, Effect, Option } from 'effect';
import {
	PlainDate,
	type Id,
	type PlainDate as FuselagePlainDate,
	type Row,
	type WriteCtx
} from '@norbital-ai/fuselage';
import { confirmedAt, feeds, type Ledger } from '../integration/kingdee/connection-status.js';
import { numeric, unitRatio } from './commercial.js';

export const DEFAULT_RESERVATION_WINDOW_DAYS = 7;
export const DEFAULT_OVERDUE_STALE_DAYS = 30;
export const DEFAULT_STOCK_FRESH_MINUTES = 30;

const ZERO = BigDecimal.fromBigInt(0n);

/** Canonical stock pool region key: shared regional group code when present, else standalone warehouse id. */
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

/** Signed whole calendar day difference (`to - from`). */
export function diffDays(from: FuselagePlainDate, to: FuselagePlainDate): number {
	const a = Date.parse(`${from}T00:00:00Z`);
	const b = Date.parse(`${to}T00:00:00Z`);
	return Math.round((b - a) / 86_400_000);
}

/**
 * Inside the reservation window when delivery date is on or before `today + windowDays`.
 * Intentionally has NO lower bound: overdue open orders stay eligible until shipped/closed or released.
 */
export function isWithinReservationWindow(
	deliveryDate: FuselagePlainDate,
	today: FuselagePlainDate,
	windowDays: number = DEFAULT_RESERVATION_WINDOW_DAYS
): boolean {
	return deliveryDate <= addDays(today, windowDays);
}

/** Whether an unclosed overdue delivery date has exceeded the stale threshold (`date < today - staleDays`). */
export function isStaleOverdue(
	deliveryDate: FuselagePlainDate,
	today: FuselagePlainDate,
	staleDays: number = DEFAULT_OVERDUE_STALE_DAYS
): boolean {
	return deliveryDate < addDays(today, -staleDays);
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

/** Whether an order is operationally active (not archived, voided, or closed in Kingdee). */
export function isOrderActive(
	order:
		| {
				readonly archived?: boolean | null;
				readonly kingdee?: Row<'orders'>['kingdee'] | null;
		  }
		| null
		| undefined
): boolean {
	if (!order || order.archived) return false;
	if (order.kingdee?.status === 'void' || order.kingdee?.closed === true) return false;
	return true;
}

/** Formats a BigDecimal to plain decimal text without trailing noise. */
export function formatQty(value: BigDecimal.BigDecimal, maxScale = 3): string {
	const rounded =
		value.scale > maxScale
			? BigDecimal.scale(BigDecimal.round(value, { scale: maxScale }), maxScale)
			: value;
	return new Intl.NumberFormat('en', {
		useGrouping: false,
		minimumFractionDigits: 0,
		maximumFractionDigits: Math.max(0, rounded.scale)
	}).format(numeric(BigDecimal.format(rounded)));
}

/** Fixed-scale 3-decimal wire string for `decimal(scale: 3)` storage fields. */
export function fixedQty3(value: BigDecimal.BigDecimal): string {
	const scaled = BigDecimal.scale(BigDecimal.round(value, { scale: 3 }), 3);
	return new Intl.NumberFormat('en', {
		useGrouping: false,
		minimumFractionDigits: 3,
		maximumFractionDigits: 3
	}).format(numeric(BigDecimal.format(scaled)));
}

export const poolKey = (ledger: string, product: string, regionKey: string) =>
	JSON.stringify([ledger, product, regionKey]);

/** Checks stock feed freshness using `confirmedAt(ledger, feeds.stock)` against `commercial_settings.stock_fresh_minutes`. */
export function isStockFeedFresh(
	ledger: Ledger | undefined,
	freshMinutes: number,
	nowIso: string
): boolean {
	if (!ledger) return false;
	const at = confirmedAt(ledger, feeds.stock);
	if (at === null) return false;
	const windowMs = Duration.toMillis(Duration.minutes(freshMinutes));
	return Math.abs(Date.parse(nowIso) - Date.parse(at)) < windowMs;
}

/** One candidate line participating in a reservation check (create, update, or approval commit). */
export type ReservationCandidate = {
	readonly lineId: Id<'order_lines'>;
	readonly orderId: Id<'orders'>;
	readonly ledger: Id<'sys_integration'>;
	readonly direction: Row<'orders'>['direction'];
	readonly active: boolean;
	readonly warehouseId: Id<'warehouses'> | null;
	readonly product: Id<'products'>;
	readonly unit: string;
	readonly deliveryDate: FuselagePlainDate | null;
	readonly beforeReserved: boolean;
	readonly beforeOpenQty: BigDecimal.BigDecimal;
	readonly afterReserved: boolean;
	readonly afterOpenQty: BigDecimal.BigDecimal;
	/** Row index in the calling transform batch for targeted field refusal. */
	readonly rowIndex: number;
};

export type ReservationRefusal =
	| {
			readonly key:
				| 'errors.po_cannot_reserve'
				| 'errors.order_archived'
				| 'errors.warehouse_required_to_reserve'
				| 'errors.outside_reservation_window'
				| 'errors.stock_stale'
				| 'errors.unit_mismatch';
			readonly row: number;
	  }
	| {
			readonly key: 'errors.insufficient_stock_to_reserve';
			readonly row: number;
			readonly values: {
				readonly available: string;
				readonly needed: string;
				readonly shortfall: string;
				readonly unit: string;
			};
	  };

/**
 * Checks reservation eligibility and enforces the strict invariant `Actual - Committed >= 0`
 * across the entire act (`as_of: 'act'`) in at most 2 `ctx.query` crossings.
 * Returns a typed refusal descriptor when violated, or `null` when valid.
 */
export const checkReservationBatch = Effect.fnUntraced(function* (
	ctx: Pick<WriteCtx<'order_lines'>, 'query' | 'today' | 'now'>,
	candidates: readonly ReservationCandidate[],
	options?: { readonly asOfAct?: boolean }
) {
	const requestingReserve = candidates.filter(
		(c) => c.afterReserved && BigDecimal.isPositive(c.afterOpenQty)
	);
	if (requestingReserve.length === 0) return null;

	// Always validate structural preconditions on any line requesting `reserved = true`.
	for (const c of requestingReserve) {
		if (c.direction !== 'sales')
			return { key: 'errors.po_cannot_reserve', row: c.rowIndex } satisfies ReservationRefusal;
		if (!c.active)
			return { key: 'errors.order_archived', row: c.rowIndex } satisfies ReservationRefusal;
		if (!c.warehouseId)
			return {
				key: 'errors.warehouse_required_to_reserve',
				row: c.rowIndex
			} satisfies ReservationRefusal;
		if (!c.deliveryDate)
			return {
				key: 'errors.outside_reservation_window',
				row: c.rowIndex
			} satisfies ReservationRefusal;
	}

	const ledgerIds = [...new Set(requestingReserve.map((c) => c.ledger))];
	const productIds = [...new Set(requestingReserve.map((c) => c.product))];
	const candidateOrderIds = [...new Set(candidates.map((c) => c.orderId))];

	// Crossing 1: settings, ledgers, all warehouses in those ledgers (for region_key resolution), products, and committed order existence.
	const {
		commercial_settings,
		sys_integration,
		warehouses,
		products,
		orders: existingOrders
	} = yield* ctx.query({
		commercial_settings: {
			where: { code: { eq: 'default' } },
			fields: ['stock_fresh_minutes', 'reservation_window_days'],
			limit: 1
		},
		sys_integration: {
			where: { id: { in: ledgerIds }, integration: { eq: 'kingdee' } },
			fields: ['active', 'status'],
			limit: Math.max(1, ledgerIds.length)
		},
		warehouses: {
			where: { source: { in: ledgerIds } },
			fields: ['source', 'group_code', 'name', 'active'],
			limit: 10_000
		},
		products: {
			where: { id: { in: productIds } },
			fields: ['unit'],
			limit: Math.max(1, productIds.length)
		},
		orders: {
			where: { id: { in: candidateOrderIds } },
			fields: ['revision'],
			limit: Math.max(1, candidateOrderIds.length)
		}
	});

	const settings = commercial_settings.rows[0];
	const windowDays = settings?.reservation_window_days ?? DEFAULT_RESERVATION_WINDOW_DAYS;
	const freshMinutes = settings?.stock_fresh_minutes ?? DEFAULT_STOCK_FRESH_MINUTES;

	const ledgerById = new Map(sys_integration.rows.map((l) => [l.id, l]));
	const warehouseById = new Map(warehouses.rows.map((w) => [w.id, w]));
	const productById = new Map(products.rows.map((p) => [p.id, p]));

	// Group warehouses by `(source, region_key)` so every lot in the same region pool is summed.
	const warehousesByPoolRegion = new Map<string, Id<'warehouses'>[]>();
	for (const wh of warehouses.rows) {
		const rk = regionKeyOf(wh);
		if (!rk) continue;
		const k = JSON.stringify([wh.source, rk]);
		const list = warehousesByPoolRegion.get(k) ?? [];
		list.push(wh.id);
		warehousesByPoolRegion.set(k, list);
	}

	// Verify 7-day window and determine which pools have a strictly positive reservation increase in this batch.
	type PoolMeta = {
		readonly ledger: Id<'sys_integration'>;
		readonly product: Id<'products'>;
		readonly regionKey: string;
		readonly warehouseIds: readonly Id<'warehouses'>[];
		readonly firstRowIndex: number;
	};
	const poolsToCheck = new Map<string, PoolMeta>();
	const positiveByPool = new Map<string, boolean>();
	for (const c of requestingReserve) {
		if (!c.deliveryDate || !isWithinReservationWindow(c.deliveryDate, ctx.today, windowDays))
			return {
				key: 'errors.outside_reservation_window',
				row: c.rowIndex
			} satisfies ReservationRefusal;
		const wh = c.warehouseId ? warehouseById.get(c.warehouseId) : undefined;
		const rk = regionKeyOf(wh);
		if (!wh || !rk)
			return {
				key: 'errors.warehouse_required_to_reserve',
				row: c.rowIndex
			} satisfies ReservationRefusal;
		const pk = poolKey(c.ledger, c.product, rk);
		const deltaPositive =
			!c.beforeReserved || BigDecimal.isGreaterThan(c.afterOpenQty, c.beforeOpenQty);
		if (deltaPositive) positiveByPool.set(pk, true);
		if (!poolsToCheck.has(pk)) {
			poolsToCheck.set(pk, {
				ledger: c.ledger,
				product: c.product,
				regionKey: rk,
				warehouseIds: warehousesByPoolRegion.get(JSON.stringify([c.ledger, rk])) ?? [wh.id],
				firstRowIndex: c.rowIndex
			});
		}
	}

	// Only pools that actually have a positive delta in this transform batch need freshness + Actual >= Committed checks.
	const activePools = [...poolsToCheck.entries()].filter(([pk]) => positiveByPool.get(pk) === true);
	if (activePools.length === 0) return null;

	// Freshness check per touched ledger before checking pool balances.
	for (const [, meta] of activePools) {
		const ledger = ledgerById.get(meta.ledger);
		if (!isStockFeedFresh(ledger, freshMinutes, ctx.now))
			return { key: 'errors.stock_stale', row: meta.firstRowIndex } satisfies ReservationRefusal;
	}

	const poolWarehouseIds = [...new Set(activePools.flatMap(([, m]) => m.warehouseIds))];
	const poolProducts = [...new Set(activePools.map(([, m]) => m.product))];
	const poolLedgers = [...new Set(activePools.map(([, m]) => m.ledger))];
	// Only use `as_of: 'act'` on `order_lines` when every candidate order already exists in DB
	// (when `orders.create` is in the same act, `order_lines.record_label` would pull `orders.number` into prospective overlay,
	// and all lines of the brand-new order are already summed in `candidates` anyway!).
	const allOrdersCommitted = existingOrders.rows.length === candidateOrderIds.length;
	const asOf = options?.asOfAct === false || !allOrdersCommitted ? {} : { as_of: 'act' as const };

	// Crossing 2: current snapshots + all reserved lines (flat fields only — `as_of: 'act'` forbids nested layers!).
	const { stock_snapshots, order_lines } = yield* ctx.query({
		stock_snapshots: {
			where: {
				source: { in: poolLedgers },
				product: { in: poolProducts },
				warehouse: { in: poolWarehouseIds }
			},
			fields: ['source', 'product', 'warehouse', 'on_hand', 'unit'],
			limit: 10_000
		},
		order_lines: {
			where: {
				product: { in: poolProducts },
				reserved: { eq: true }
			},
			fields: [
				'order',
				'product',
				'unit',
				'quantity',
				'shipped_quantity',
				'line_closed',
				'reserved'
			],
			limit: 10_000,
			...asOf
		}
	});

	const candidateById = new Map(candidates.map((c) => [c.lineId, c]));
	const otherOrderIds = [
		...new Set(order_lines.rows.filter((l) => !candidateById.has(l.id)).map((l) => l.order))
	];
	const otherOrderById = new Map(
		(otherOrderIds.length > 0
			? (yield* ctx.query({
					orders: {
						where: { id: { in: otherOrderIds } },
						fields: ['ledger', 'direction', 'warehouse', 'archived', 'kingdee'],
						limit: otherOrderIds.length
					}
				})).orders.rows
			: []
		).map((o) => [o.id, o])
	);

	for (const [pk, meta] of activePools) {
		const whSet = new Set<string>(meta.warehouseIds);
		const lots = stock_snapshots.rows.filter(
			(s) => s.source === meta.ledger && s.product === meta.product && whSet.has(s.warehouse)
		);
		// Determine canonical stock unit for this pool.
		const stockUnits = new Set(
			lots.length > 0
				? lots.map((l) => normalizeUnit(l.unit ?? productById.get(meta.product)?.unit))
				: [normalizeUnit(productById.get(meta.product)?.unit)]
		);
		if (stockUnits.size !== 1 || stockUnits.has(null))
			return { key: 'errors.unit_mismatch', row: meta.firstRowIndex } satisfies ReservationRefusal;
		const poolUnit = lots[0]?.unit ?? productById.get(meta.product)?.unit ?? null;
		if (!poolUnit)
			return { key: 'errors.unit_mismatch', row: meta.firstRowIndex } satisfies ReservationRefusal;

		let actual = ZERO;
		for (const lot of lots) {
			const qty = toBaseQty(lot.on_hand, lot.unit ?? poolUnit, poolUnit);
			if (qty === null)
				return {
					key: 'errors.unit_mismatch',
					row: meta.firstRowIndex
				} satisfies ReservationRefusal;
			actual = BigDecimal.sum(actual, qty);
		}

		// Sum committed open_qty from all OTHER reserved lines in this pool (from `as_of: 'act'` overlay).
		let committed = ZERO;
		for (const line of order_lines.rows) {
			if (candidateById.has(line.id)) continue;
			if (!line.reserved) continue;
			const order = otherOrderById.get(line.order);
			if (!order) continue;
			if (order.ledger !== meta.ledger || order.direction !== 'sales') continue;
			if (!isOrderActive(order)) continue;
			const wh = order.warehouse ? warehouseById.get(order.warehouse) : undefined;
			if (regionKeyOf(wh) !== meta.regionKey) continue;
			const open = computeOpenQty(line);
			if (!BigDecimal.isPositive(open)) continue;
			const converted = toBaseQty(open, line.unit, poolUnit);
			if (converted === null)
				return {
					key: 'errors.unit_mismatch',
					row: meta.firstRowIndex
				} satisfies ReservationRefusal;
			committed = BigDecimal.sum(committed, converted);
		}

		// Add post-transform quantities of this batch's own candidates belonging to this pool.
		for (const c of candidates) {
			if (!c.afterReserved || !c.active || c.direction !== 'sales') continue;
			if (c.ledger !== meta.ledger || c.product !== meta.product) continue;
			const wh = c.warehouseId ? warehouseById.get(c.warehouseId) : undefined;
			if (regionKeyOf(wh) !== meta.regionKey) continue;
			if (!BigDecimal.isPositive(c.afterOpenQty)) continue;
			const converted = toBaseQty(c.afterOpenQty, c.unit, poolUnit);
			if (converted === null)
				return { key: 'errors.unit_mismatch', row: c.rowIndex } satisfies ReservationRefusal;
			committed = BigDecimal.sum(committed, converted);
		}

		// Strict Invariant: Actual - Committed >= 0
		if (BigDecimal.isGreaterThan(committed, actual)) {
			const free = BigDecimal.subtract(actual, committed);
			return {
				key: 'errors.insufficient_stock_to_reserve',
				row: meta.firstRowIndex,
				values: {
					available: formatQty(actual),
					needed: formatQty(committed),
					shortfall: formatQty(BigDecimal.abs(free)),
					unit: poolUnit
				}
			} satisfies ReservationRefusal;
		}
	}
	return null;
});

/** Validates reservation candidates and refuses directly on an `order_lines` write context. */
export const validateReservationBatch = Effect.fnUntraced(function* (
	ctx: Pick<WriteCtx<'order_lines'>, 'query' | 'refuse' | 'today' | 'now'>,
	candidates: readonly ReservationCandidate[],
	options?: { readonly asOfAct?: boolean }
) {
	const refusal = yield* checkReservationBatch(ctx, candidates, options);
	if (!refusal) return;
	if (refusal.key === 'errors.insufficient_stock_to_reserve') {
		return yield* ctx.refuse(refusal.key, { row: refusal.row, values: refusal.values });
	}
	return yield* ctx.refuse(refusal.key, { row: refusal.row });
});

/** One historical closing balance point from `stock_balance_history`. */
export type HistoryBalanceRow = {
	readonly on_date: FuselagePlainDate;
	readonly closing_on_hand: string;
	readonly unit: string | null;
};

/** One scheduled SO or PO order line entering the daily balance & forecast chart. */
export type ScheduleLineInput = {
	readonly lineId: string;
	readonly orderId: string;
	readonly orderNumber: string;
	readonly direction: 'sales' | 'purchasing';
	readonly linked: boolean;
	readonly ownerId: string;
	readonly ownerName: string | null;
	readonly groupId: string | null;
	readonly groupSequence: number | null;
	readonly groupLabel: string | null;
	readonly deliveryDate: FuselagePlainDate;
	readonly openQty: string;
	readonly unit: string;
	readonly reserved: boolean;
	readonly createdAt: string;
	readonly warehouseId: string | null;
};

export type ScheduleMovement = {
	readonly lineId: string;
	readonly orderId: string;
	readonly orderNumber: string;
	readonly direction: 'sales' | 'purchasing';
	readonly linked: boolean;
	readonly ownerId: string;
	readonly ownerName: string;
	readonly batchLabel: string;
	readonly deliveryDate: FuselagePlainDate;
	readonly signedDelta: BigDecimal.BigDecimal;
	readonly openQty: BigDecimal.BigDecimal;
	readonly reserved: boolean;
	readonly withinWindow: boolean;
	readonly overdue: boolean;
	readonly stale: boolean;
	readonly createdAt: string;
	readonly warehouseId: string | null;
};

export type DailyCurvePoint = {
	readonly date: FuselagePlainDate;
	readonly historical: number | null;
	readonly projected: number | null;
};

export type DailyStockForecast = {
	readonly actual: BigDecimal.BigDecimal;
	readonly committed: BigDecimal.BigDecimal;
	readonly freeNow: BigDecimal.BigDecimal;
	readonly todayEod: BigDecimal.BigDecimal;
	readonly unit: string | null;
	readonly unitCompatible: boolean;
	readonly overCommitted: boolean;
	readonly unreservedWithinWindowCount: number;
	readonly unreservedWithinWindowQty: BigDecimal.BigDecimal;
	readonly lowestProjected: {
		readonly date: FuselagePlainDate;
		readonly balance: BigDecimal.BigDecimal;
	} | null;
	readonly needsAttention: boolean;
	readonly points: readonly DailyCurvePoint[];
	readonly movements: readonly ScheduleMovement[];
	readonly overdueSales: readonly ScheduleMovement[];
	readonly delayedPurchases: readonly ScheduleMovement[];
};

/**
 * Pure 3-axis historical + projected daily step-line curve calculator:
 * - Historical(d) = latest `stock_balance_history.closing_on_hand` on or before `d` (`historyStart <= d < today`)
 * - Actual (Now)  = `actualOnHand` at `today`
 * - Projected(t)  = `Actual + SUM(PO where today <= date <= t) - SUM(SO where date <= t)` (`today <= t <= horizonEnd`)
 */
export function buildDailyStockCurve(input: {
	readonly today: FuselagePlainDate;
	readonly historyDays: number;
	readonly horizonDays: number;
	readonly windowDays?: number;
	readonly staleDays?: number;
	readonly actualOnHand: BigDecimal.BigDecimal | null;
	readonly stockUnit: string | null;
	readonly historyRows?: readonly HistoryBalanceRow[];
	readonly anchorRow?: HistoryBalanceRow | null;
	readonly lines: readonly ScheduleLineInput[];
	readonly includeDraftPos?: boolean;
	readonly excludeStaleOverdue?: boolean;
}): DailyStockForecast {
	const windowDays = input.windowDays ?? DEFAULT_RESERVATION_WINDOW_DAYS;
	const staleDays = input.staleDays ?? DEFAULT_OVERDUE_STALE_DAYS;
	const actual = input.actualOnHand ?? ZERO;
	const includeDraftPos = input.includeDraftPos ?? false;
	const excludeStaleOverdue = input.excludeStaleOverdue ?? false;

	let unitCompatible = input.stockUnit !== null;
	let committed = ZERO;
	let unreservedWithinWindowCount = 0;
	let unreservedWithinWindowQty = ZERO;

	const movements: ScheduleMovement[] = [];
	const overdueSales: ScheduleMovement[] = [];
	const delayedPurchases: ScheduleMovement[] = [];

	for (const line of input.lines) {
		const rawOpen = BigDecimal.fromString(line.openQty.trim());
		if (Option.isNone(rawOpen) || !BigDecimal.isPositive(rawOpen.value)) continue;
		if (line.direction === 'purchasing' && !includeDraftPos && !line.linked) continue;

		const converted = input.stockUnit
			? toBaseQty(rawOpen.value, line.unit, input.stockUnit)
			: rawOpen.value;
		if (converted === null) {
			unitCompatible = false;
			continue;
		}

		const withinWindow = isWithinReservationWindow(line.deliveryDate, input.today, windowDays);
		const overdue = line.deliveryDate < input.today;
		const stale = overdue && isStaleOverdue(line.deliveryDate, input.today, staleDays);
		const batchLabel =
			line.groupLabel?.trim() || (line.groupSequence ? `B${line.groupSequence}` : 'B1');

		const movement: ScheduleMovement = {
			lineId: line.lineId,
			orderId: line.orderId,
			orderNumber: line.orderNumber,
			direction: line.direction,
			linked: line.linked,
			ownerId: line.ownerId,
			ownerName: line.ownerName?.trim() || '—',
			batchLabel,
			deliveryDate: line.deliveryDate,
			signedDelta: line.direction === 'purchasing' ? converted : BigDecimal.negate(converted),
			openQty: converted,
			reserved: line.direction === 'sales' && line.reserved,
			withinWindow,
			overdue,
			stale,
			createdAt: line.createdAt,
			warehouseId: line.warehouseId
		};

		if (line.direction === 'sales') {
			if (line.reserved && withinWindow) {
				committed = BigDecimal.sum(committed, converted);
			} else if (withinWindow && !line.reserved) {
				unreservedWithinWindowCount += 1;
				unreservedWithinWindowQty = BigDecimal.sum(unreservedWithinWindowQty, converted);
			}
			if (overdue) overdueSales.push(movement);
		} else if (overdue) {
			delayedPurchases.push(movement);
		}

		movements.push(movement);
	}

	movements.sort((a, b) =>
		a.deliveryDate === b.deliveryDate
			? a.createdAt.localeCompare(b.createdAt)
			: a.deliveryDate.localeCompare(b.deliveryDate)
	);
	overdueSales.sort((a, b) => a.deliveryDate.localeCompare(b.deliveryDate));
	delayedPurchases.sort((a, b) => a.deliveryDate.localeCompare(b.deliveryDate));

	const freeNow = BigDecimal.subtract(actual, committed);
	const overCommitted = input.actualOnHand !== null && BigDecimal.isNegative(freeNow);

	// Historical series: expand sparse run-length rows from `historyStart` up to `today`.
	const historyStart = addDays(input.today, -Math.max(0, input.historyDays));
	const historySorted = [...(input.historyRows ?? [])]
		.filter((r) => r.on_date < input.today)
		.sort((a, b) => a.on_date.localeCompare(b.on_date));

	const toNumber = (bd: BigDecimal.BigDecimal) => Number(formatQty(bd, 3));

	const parseHistory = (
		row: HistoryBalanceRow | null | undefined
	): BigDecimal.BigDecimal | null => {
		if (!row) return null;
		if (!input.stockUnit || !row.unit) {
			const parsed = BigDecimal.fromString(row.closing_on_hand.trim());
			return Option.isSome(parsed) ? parsed.value : null;
		}
		return toBaseQty(row.closing_on_hand, row.unit, input.stockUnit);
	};

	const points: DailyCurvePoint[] = [];
	if (input.actualOnHand !== null && unitCompatible) {
		let carry = parseHistory(input.anchorRow);
		let idx = 0;
		for (; idx < historySorted.length; idx += 1) {
			const row = historySorted[idx];
			if (!row || row.on_date >= historyStart) break;
			carry = parseHistory(row) ?? carry;
		}
		for (let offset = -Math.max(0, input.historyDays); offset < 0; offset += 1) {
			const d = addDays(input.today, offset);
			for (; idx < historySorted.length; idx += 1) {
				const row = historySorted[idx];
				if (!row || row.on_date > d) break;
				carry = parseHistory(row) ?? carry;
			}
			if (carry !== null) {
				points.push({ date: d, historical: toNumber(carry), projected: null });
			}
		}
	}

	// Future Projected(t) from today through `today + horizonDays`:
	// - Overdue SOs (`date < today`) are deducted on `today` (unless stale & excluded).
	// - Delayed POs (`date < today`) are EXCLUDED from `Projected(t)` (shown in callout banner).
	const deltaByFutureDay = new Map<string, BigDecimal.BigDecimal>();
	let overdueSoDeduction = ZERO;
	for (const m of movements) {
		if (m.direction === 'sales') {
			if (m.overdue) {
				if (excludeStaleOverdue && m.stale) continue;
				overdueSoDeduction = BigDecimal.sum(overdueSoDeduction, m.openQty);
			} else {
				const prev = deltaByFutureDay.get(m.deliveryDate) ?? ZERO;
				deltaByFutureDay.set(m.deliveryDate, BigDecimal.subtract(prev, m.openQty));
			}
		} else if (!m.overdue) {
			const prev = deltaByFutureDay.get(m.deliveryDate) ?? ZERO;
			deltaByFutureDay.set(m.deliveryDate, BigDecimal.sum(prev, m.openQty));
		}
	}

	let running = BigDecimal.subtract(actual, overdueSoDeduction);
	let todayEod = running;
	let lowestProjected: {
		readonly date: FuselagePlainDate;
		readonly balance: BigDecimal.BigDecimal;
	} | null = null;

	if (input.actualOnHand !== null && unitCompatible) {
		for (let offset = 0; offset <= Math.max(0, input.horizonDays); offset += 1) {
			const d = addDays(input.today, offset);
			const dayDelta = deltaByFutureDay.get(d);
			if (dayDelta !== undefined) running = BigDecimal.sum(running, dayDelta);
			if (offset === 0) todayEod = running;
			if (lowestProjected === null || BigDecimal.isLessThan(running, lowestProjected.balance)) {
				lowestProjected = { date: d, balance: running };
			}
			points.push({
				date: d,
				// Historical line ends cleanly at Actual (Now) on `today`; Projected starts at Today (EOD).
				historical: offset === 0 ? toNumber(actual) : null,
				projected: toNumber(running)
			});
		}
	}

	const needsAttention =
		overCommitted ||
		unreservedWithinWindowCount > 0 ||
		(lowestProjected !== null && BigDecimal.isNegative(lowestProjected.balance));

	return {
		actual,
		committed,
		freeNow,
		todayEod,
		unit: input.stockUnit,
		unitCompatible,
		overCommitted,
		unreservedWithinWindowCount,
		unreservedWithinWindowQty,
		lowestProjected,
		needsAttention,
		points,
		movements,
		overdueSales,
		delayedPurchases
	};
}
