import { automation, type Id, type StoredRow } from '@norbital-ai/fuselage';
import { BigDecimal } from 'effect';
import {
	fixedQty3,
	normalizeUnit,
	poolKey,
	regionKeyOf,
	toBaseQty
} from '../lib/stock-reservations.js';

const ZERO = BigDecimal.fromBigInt(0n);

/**
 * Keeps each product's closing stock per warehouse region and day, for the forecast's past. A row is written only when
 * the total changed, or corrects the day's own.
 */
export default automation({
	description: 'automations.record_stock_balances.description',
	on: [{ cron: '5 0 * * *' }, { model: 'stock_snapshots', verbs: ['create', 'update', 'delete'] }],
	policies: ['kingdee_sync'],
	run: function* (_input, ctx) {
		const {
			warehouses,
			products: allProducts,
			stock_snapshots: allSnapshots,
			stock_balance_history: historyRows
		} = yield* ctx.query({
			warehouses: {
				fields: ['group_code'],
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
		const warehouseById = new Map(warehouses.rows.map((w) => [w.id, w]));
		const productUnitById = new Map(allProducts.rows.map((p) => [p.id, p.unit]));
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

		if (historyCreates.length > 0 && historyUpdates.length > 0)
			yield* ctx.act({
				'stock_balance_history.create': historyCreates,
				'stock_balance_history.update': historyUpdates
			});
		else if (historyCreates.length > 0)
			yield* ctx.act({ 'stock_balance_history.create': historyCreates });
		else if (historyUpdates.length > 0)
			yield* ctx.act({ 'stock_balance_history.update': historyUpdates });
	}
});
