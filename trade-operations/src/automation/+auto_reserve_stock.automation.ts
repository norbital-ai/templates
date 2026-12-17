import { automation, msg, type Id, type StoredRow } from '@norbital-ai/fuselage';
import { BigDecimal, Effect, Result } from 'effect';
import { confirmedAt, feeds } from '../integration/kingdee/connection-status.js';
import { deliveryOn } from '../lib/order-trade.js';
import {
	computeOpenQty,
	DEFAULT_RESERVATION_WINDOW_DAYS,
	DEFAULT_STOCK_FRESH_MINUTES,
	fixedQty3,
	formatQty,
	isOrderActive,
	isStockFeedFresh,
	isWithinReservationWindow,
	normalizeUnit,
	poolKey,
	regionKeyOf,
	regionLabelOf,
	toBaseQty
} from '../lib/stock-reservations.js';

const ZERO = BigDecimal.fromBigInt(0n);

/**
 * Rolling stock reservation engine:
 * 1. Auto-releases overdue unlinked Draft SO lines so abandoned quotes never lock stock.
 * 2. Reserves eligible unreserved active SO lines inside `<= today + windowDays` in strict
 *    FIFO order `(estimated_delivery_date ASC, created_at ASC)`, committing per line safely
 *    (skipping `under_approval` rows) and auto-raising Shortage Warnings when stock is short.
 * 3. Emits debounced Critical Over-Committed alerts whenever `Actual < Committed`.
 */
export default automation({
	description: 'automations.auto_reserve_stock.description',
	on: [{ cron: '5 0 * * *' }, { model: 'stock_snapshots', verbs: ['create', 'update', 'delete'] }],
	policies: ['kingdee_sync'],
	run: function* (_input, ctx) {
		const isCron = ctx.trigger.kind === 'system' && ctx.trigger.cause === 'cron';
		const {
			commercial_settings,
			sys_integration,
			warehouses,
			products: allProducts,
			stock_snapshots: allSnapshots,
			stock_balance_history: historyRows
		} = yield* ctx.query({
			commercial_settings: {
				where: { code: { eq: 'default' } },
				fields: ['stock_fresh_minutes', 'reservation_window_days'],
				limit: 1
			},
			sys_integration: {
				where: { integration: { eq: 'kingdee' } },
				fields: ['name', 'active', 'status'],
				limit: 100
			},
			warehouses: {
				fields: ['source', 'name', 'group_code', 'group_name', 'active'],
				limit: 10_000
			},
			products: {
				fields: ['unit'],
				limit: 10_000
			},
			stock_snapshots: {
				fields: ['source', 'product', 'warehouse', 'on_hand', 'unit'],
				limit: 10_000
			},
			stock_balance_history: {
				fields: [
					'source',
					'product',
					'region_key',
					'on_date',
					'closing_on_hand',
					'unit',
					'revision'
				],
				order_by: { on_date: 'desc' },
				limit: 10_000
			}
		});
		const windowDays =
			commercial_settings.rows[0]?.reservation_window_days ?? DEFAULT_RESERVATION_WINDOW_DAYS;
		const freshMinutes =
			commercial_settings.rows[0]?.stock_fresh_minutes ?? DEFAULT_STOCK_FRESH_MINUTES;

		const ledgerById = new Map(sys_integration.rows.map((l) => [l.id, l]));
		const warehouseById = new Map(warehouses.rows.map((w) => [w.id, w]));
		const productUnitById = new Map(allProducts.rows.map((p) => [p.id, p.unit]));
		const whByPoolRegion = new Map<string, Id<'warehouses'>[]>();
		for (const w of warehouses.rows) {
			const rk = regionKeyOf(w);
			if (!rk) continue;
			const k = JSON.stringify([w.source, rk]);
			const list = whByPoolRegion.get(k) ?? [];
			list.push(w.id);
			whByPoolRegion.set(k, list);
		}

		// Step 0: Sparse change-only `stock_balance_history` recording per `(source, product, region_key)`.
		// Writes a row for `ctx.today` ONLY when the pool's closing on-hand total changed (or updates today's row in place).
		const latestByHistoryPool = new Map<string, (typeof historyRows.rows)[number]>();
		const todayByHistoryPool = new Map<string, (typeof historyRows.rows)[number]>();
		for (const row of historyRows.rows) {
			const key = poolKey(row.source, row.product, row.region_key);
			if (!latestByHistoryPool.has(key)) latestByHistoryPool.set(key, row);
			if (row.on_date === ctx.today && !todayByHistoryPool.has(key))
				todayByHistoryPool.set(key, row);
		}

		const currentPools = new Map<
			string,
			{
				readonly source: StoredRow<'stock_snapshots'>['source'];
				readonly product: Id<'products'>;
				readonly region_key: string;
				readonly lots: (typeof allSnapshots.rows)[number][];
			}
		>();
		for (const lot of allSnapshots.rows) {
			const rk = regionKeyOf(warehouseById.get(lot.warehouse));
			if (!rk) continue;
			const key = poolKey(lot.source, lot.product, rk);
			let bucket = currentPools.get(key);
			if (!bucket) {
				bucket = { source: lot.source, product: lot.product, region_key: rk, lots: [] };
				currentPools.set(key, bucket);
			}
			bucket.lots.push(lot);
		}
		// Include any previously recorded non-zero pool whose last lot was deleted (so its closing balance drops to 0.000).
		for (const [key, prior] of latestByHistoryPool) {
			if (currentPools.has(key)) continue;
			const priorQty = BigDecimal.fromStringUnsafe(prior.closing_on_hand);
			if (BigDecimal.isZero(priorQty) && todayByHistoryPool.has(key)) continue;
			if (!BigDecimal.isZero(priorQty)) {
				currentPools.set(key, {
					source: prior.source,
					product: prior.product,
					region_key: prior.region_key,
					lots: []
				});
			}
		}

		const historyCreates: {
			readonly source: StoredRow<'stock_snapshots'>['source'];
			readonly product: Id<'products'>;
			readonly region_key: string;
			readonly on_date: typeof ctx.today;
			readonly closing_on_hand: string;
			readonly unit: string | null;
		}[] = [];
		const historyUpdates: {
			readonly target: { readonly id: Id<'stock_balance_history'>; readonly revision: number };
			readonly set: { readonly closing_on_hand: string; readonly unit: string | null };
		}[] = [];

		for (const [key, pool] of currentPools) {
			const canonicalUnit =
				pool.lots[0]?.unit ??
				latestByHistoryPool.get(key)?.unit ??
				productUnitById.get(pool.product) ??
				null;
			let total = ZERO;
			let compatible = true;
			for (const lot of pool.lots) {
				if (canonicalUnit) {
					const converted = toBaseQty(lot.on_hand, lot.unit ?? canonicalUnit, canonicalUnit);
					if (converted === null) {
						compatible = false;
						break;
					}
					total = BigDecimal.sum(total, converted);
				} else {
					total = BigDecimal.sum(total, BigDecimal.fromStringUnsafe(lot.on_hand));
				}
			}
			if (!compatible) continue;
			const closing = fixedQty3(total);
			const todayRow = todayByHistoryPool.get(key);
			if (todayRow) {
				if (
					!BigDecimal.equals(
						BigDecimal.fromStringUnsafe(todayRow.closing_on_hand),
						BigDecimal.fromStringUnsafe(closing)
					) ||
					normalizeUnit(todayRow.unit) !== normalizeUnit(canonicalUnit)
				) {
					historyUpdates.push({
						target: { id: todayRow.id, revision: todayRow.revision },
						set: { closing_on_hand: closing, unit: canonicalUnit }
					});
				}
			} else {
				const prior = latestByHistoryPool.get(key);
				if (
					prior &&
					BigDecimal.equals(
						BigDecimal.fromStringUnsafe(prior.closing_on_hand),
						BigDecimal.fromStringUnsafe(closing)
					) &&
					normalizeUnit(prior.unit) === normalizeUnit(canonicalUnit)
				) {
					continue;
				}
				historyCreates.push({
					source: pool.source,
					product: pool.product,
					region_key: pool.region_key,
					on_date: ctx.today,
					closing_on_hand: closing,
					unit: canonicalUnit
				});
			}
		}

		if (historyCreates.length > 0 && historyUpdates.length > 0) {
			yield* Effect.result(
				ctx.act({
					'stock_balance_history.create': historyCreates,
					'stock_balance_history.update': historyUpdates
				})
			);
		} else if (historyCreates.length > 0) {
			yield* Effect.result(ctx.act({ 'stock_balance_history.create': historyCreates }));
		} else if (historyUpdates.length > 0) {
			yield* Effect.result(ctx.act({ 'stock_balance_history.update': historyUpdates }));
		}

		// Load all active open sales order lines with their parent orders and groups.
		const activeSalesLines: {
			readonly id: Id<'order_lines'>;
			readonly revision: number;
			readonly orderId: Id<'orders'>;
			readonly orderNumber: string;
			readonly ledger: Id<'sys_integration'>;
			readonly owner: Id<'sys_user'>;
			readonly linked: boolean;
			readonly warehouseId: Id<'warehouses'> | null;
			readonly product: Id<'products'>;
			readonly productName: string;
			readonly unit: string;
			readonly openQty: BigDecimal.BigDecimal;
			readonly reserved: boolean;
			readonly deliveryDate: typeof ctx.today | null;
			readonly createdAt: string;
			readonly held: boolean;
		}[] = [];

		yield* ctx.query(
			{
				order_lines: {
					where: {
						open_qty: { gt: '0' },
						order: { is: { direction: { eq: 'sales' }, archived: { eq: false } } }
					},
					fields: [
						'revision',
						'order',
						'group',
						'product',
						'product_name',
						'unit',
						'quantity',
						'shipped_quantity',
						'line_closed',
						'reserved',
						'created_at'
					],
					order: {
						fields: [
							'number',
							'ledger',
							'owner',
							'linked',
							'warehouse',
							'archived',
							'kingdee',
							'estimated_delivery_date',
							'trade'
						]
					},
					group: { fields: ['estimated_delivery_date'] },
					limit: 1000
				}
			},
			function* (batch) {
				for (const line of batch) {
					if (!line.order || !isOrderActive(line.order)) continue;
					const openQty = computeOpenQty(line);
					if (!BigDecimal.isPositive(openQty)) continue;
					const deliveryDate =
						line.group?.estimated_delivery_date ?? deliveryOn(line.order) ?? null;
					activeSalesLines.push({
						id: line.id,
						revision: line.revision,
						orderId: line.order.id,
						orderNumber: line.order.number,
						ledger: line.order.ledger,
						owner: line.order.owner,
						linked: line.order.linked,
						warehouseId: line.order.warehouse,
						product: line.product,
						productName: line.product_name,
						unit: line.unit,
						openQty,
						reserved: line.reserved,
						deliveryDate,
						createdAt: line.created_at,
						held: line.$approval !== undefined
					});
				}
			}
		);

		if (activeSalesLines.length === 0) return;

		// Step 1: Auto-release overdue UNLINKED Draft SO lines in one batch so abandoned drafts never hold stock forever.
		const releasedLineIds = new Set<string>();
		const releaseUpdates = activeSalesLines
			.filter(
				(line) =>
					!line.held &&
					line.reserved &&
					!line.linked &&
					line.deliveryDate !== null &&
					line.deliveryDate < ctx.today
			)
			.map((line) => ({
				target: { id: line.id, revision: line.revision },
				set: { reserved: false }
			}));
		if (releaseUpdates.length > 0) {
			const res = yield* Effect.result(ctx.act({ 'order_lines.update': releaseUpdates }));
			if (Result.isSuccess(res) && res.success.kind === 'committed') {
				for (const item of releaseUpdates) releasedLineIds.add(item.target.id);
			}
		}

		// Step 2: Reuse the `allSnapshots` & `productUnitById` already read in Step 0 to evaluate every touched pool.
		type PoolState = {
			readonly ledger: Id<'sys_integration'>;
			readonly product: Id<'products'>;
			readonly productName: string;
			readonly regionKey: string;
			readonly unit: string;
			readonly actual: BigDecimal.BigDecimal;
			committed: BigDecimal.BigDecimal;
			readonly reservedOwners: Set<Id<'sys_user'>>;
		};
		const pools = new Map<string, PoolState | null>();

		const loadPool = (
			ledger: Id<'sys_integration'>,
			product: Id<'products'>,
			productName: string,
			rk: string
		): PoolState | null => {
			const pk = poolKey(ledger, product, rk);
			if (pools.has(pk)) return pools.get(pk) ?? null;
			const whSet = new Set<string>(whByPoolRegion.get(JSON.stringify([ledger, rk])) ?? []);
			const lots = allSnapshots.rows.filter(
				(s) => s.source === ledger && s.product === product && whSet.has(s.warehouse)
			);
			const units = new Set(
				lots.length > 0
					? lots.map((l) => normalizeUnit(l.unit ?? productUnitById.get(product)))
					: [normalizeUnit(productUnitById.get(product))]
			);
			const poolUnit =
				units.size === 1 && !units.has(null)
					? (lots[0]?.unit ?? productUnitById.get(product) ?? null)
					: null;
			if (!poolUnit) {
				pools.set(pk, null);
				return null;
			}
			let actual = ZERO;
			for (const lot of lots) {
				const q = toBaseQty(lot.on_hand, lot.unit ?? poolUnit, poolUnit);
				if (q === null) {
					pools.set(pk, null);
					return null;
				}
				actual = BigDecimal.sum(actual, q);
			}
			let committed = ZERO;
			const reservedOwners = new Set<Id<'sys_user'>>();
			for (const line of activeSalesLines) {
				if (!line.reserved || releasedLineIds.has(line.id)) continue;
				if (line.ledger !== ledger || line.product !== product) continue;
				const lineRk = line.warehouseId ? regionKeyOf(warehouseById.get(line.warehouseId)) : null;
				if (lineRk !== rk) continue;
				const q = toBaseQty(line.openQty, line.unit, poolUnit);
				if (q === null) continue;
				committed = BigDecimal.sum(committed, q);
				reservedOwners.add(line.owner);
			}
			const state: PoolState = {
				ledger,
				product,
				productName,
				regionKey: rk,
				unit: poolUnit,
				actual,
				committed,
				reservedOwners
			};
			pools.set(pk, state);
			return state;
		};

		// Populate all pools that already hold reserved lines (for Over-Committed check even if no new candidates exist).
		for (const line of activeSalesLines) {
			if (!line.reserved || releasedLineIds.has(line.id) || !line.warehouseId) continue;
			const rk = regionKeyOf(warehouseById.get(line.warehouseId));
			if (rk) loadPool(line.ledger, line.product, line.productName, rk);
		}

		// Step 3: FIFO Auto-Reserve for unreserved approved lines inside `<= today + windowDays`
		// (never auto-reserve overdue unlinked drafts, which Step 1 explicitly releases).
		const candidates = activeSalesLines
			.filter(
				(line) =>
					!line.held &&
					!line.reserved &&
					!releasedLineIds.has(line.id) &&
					line.deliveryDate !== null &&
					(line.linked || line.deliveryDate >= ctx.today) &&
					isWithinReservationWindow(line.deliveryDate, ctx.today, windowDays)
			)
			.sort((a, b) => {
				const da = a.deliveryDate ?? '9999-12-31';
				const db = b.deliveryDate ?? '9999-12-31';
				return da === db ? a.createdAt.localeCompare(b.createdAt) : da.localeCompare(db);
			});

		type NotifyItem = Extract<Parameters<typeof ctx.notify>[0], readonly unknown[]>[number];
		const notices: NotifyItem[] = [];
		const reserveUpdates: {
			readonly target: { readonly id: Id<'order_lines'>; readonly revision: number };
			readonly set: { readonly reserved: true };
		}[] = [];

		for (const line of candidates) {
			if (!line.warehouseId) {
				notices.push({
					to: [{ user: line.owner }, { policy: 'manager' as const }],
					title: msg('notifications.stock.assign_warehouse_title', { number: line.orderNumber }),
					description: msg('notifications.stock.assign_warehouse_body', {
						number: line.orderNumber,
						product: line.productName
					}),
					link: { model: 'orders' as const, id: line.orderId },
					once: `stock:assign_wh:${ctx.today}:${line.orderId}`
				});
				continue;
			}
			const ledger = ledgerById.get(line.ledger);
			if (!isStockFeedFresh(ledger, freshMinutes, ctx.now)) continue;

			const rk = regionKeyOf(warehouseById.get(line.warehouseId));
			if (!rk) continue;
			const pool = loadPool(line.ledger, line.product, line.productName, rk);
			if (!pool) continue;

			const needed = toBaseQty(line.openQty, line.unit, pool.unit);
			if (needed === null) continue;

			const freeNow = BigDecimal.subtract(pool.actual, pool.committed);
			if (!BigDecimal.isLessThan(freeNow, needed)) {
				reserveUpdates.push({
					target: { id: line.id, revision: line.revision },
					set: { reserved: true }
				});
				pool.committed = BigDecimal.sum(pool.committed, needed);
				pool.reservedOwners.add(line.owner);
			} else {
				// Skip & Warn: do not block smaller later lines; raise urgent Shortage Warning.
				const shortfall = BigDecimal.subtract(
					needed,
					BigDecimal.isPositive(freeNow) ? freeNow : ZERO
				);
				notices.push({
					to: [
						{ user: line.owner },
						{ policy: 'manager' as const },
						{ policy: 'procurement' as const }
					],
					title: msg('notifications.stock.shortage_title', {
						number: line.orderNumber,
						product: line.productName
					}),
					description: msg('notifications.stock.shortage_body', {
						number: line.orderNumber,
						product: line.productName,
						needed: formatQty(needed),
						available: formatQty(BigDecimal.isPositive(freeNow) ? freeNow : ZERO),
						shortfall: formatQty(shortfall),
						unit: pool.unit,
						date: line.deliveryDate ?? ctx.today
					}),
					link: { model: 'orders' as const, id: line.orderId },
					once: `stock:shortage:${ctx.today}:${line.id}`
				});
			}
		}

		if (reserveUpdates.length > 0) {
			yield* Effect.result(ctx.act({ 'order_lines.update': reserveUpdates }));
		}

		// Step 4: Debounced Critical Over-Committed Alert (`Actual < Committed`).
		for (const [pk, pool] of pools) {
			if (!pool || !BigDecimal.isGreaterThan(pool.committed, pool.actual)) continue;
			const ledger = ledgerById.get(pool.ledger);
			// Debounce 1 cycle across stock + order_lines feeds on write triggers so normal shipment sync lag never false-alarms.
			if (!isCron && ledger) {
				const stockAt = confirmedAt(ledger, feeds.stock);
				const linesAt = confirmedAt(ledger, feeds.orderLines);
				if (stockAt && linesAt && Date.parse(linesAt) < Date.parse(stockAt)) {
					continue;
				}
			}
			const deficit = BigDecimal.subtract(pool.committed, pool.actual);
			const regionLabel = regionLabelOf(pool.regionKey, warehouses.rows) ?? pool.regionKey;
			notices.push({
				to: [
					...[...pool.reservedOwners].map((user) => ({ user })),
					{ policy: 'manager' as const },
					{ policy: 'logistics' as const }
				],
				title: msg('notifications.stock.over_committed_title', {
					product: pool.productName,
					region: regionLabel
				}),
				description: msg('notifications.stock.over_committed_body', {
					region: regionLabel,
					actual: formatQty(pool.actual),
					committed: formatQty(pool.committed),
					deficit: formatQty(deficit),
					unit: pool.unit
				}),
				once: `critical:over_committed:${ctx.today}:${pk}`
			});
		}

		if (notices.length > 0) yield* ctx.notify(notices);
	}
});
