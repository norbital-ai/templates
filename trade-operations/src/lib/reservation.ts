import { BigDecimal, Duration, Effect } from 'effect';
import type { AutomationCtx, Id, PlainDate, WriteCtx } from '@norbital-ai/fuselage';
import { unitRatio } from './commercial.js';
import { project, type OpenLine } from './projection.js';
import { openLinesRead, stockParts, stockReads, type ProductParts } from './stock-availability.js';
import { DEFAULT_STOCK_FRESH_MINUTES, formatQty, regionKeyOf, toBaseQty } from './quantities.js';
import { displayUnit, qtyToDisplay } from './unit-display.js';

type ReserveCtx = Pick<WriteCtx<'order_lines'>, 'query' | 'today' | 'now' | 'refuse'>;
/** One sales line as a write leaves it. */
export type Reserving = {
	/** Its row in the calling batch, which a refusal points at. */
	readonly row: number;
	/** The stored line an update changes; `null` for a new one. */
	readonly line: Id<'order_lines'> | null;
	readonly product: Id<'products'>;
	readonly order: Id<'orders'>;
	readonly warehouse: Id<'warehouses'> | null;
	readonly date: PlainDate | null;
	/** Its delivery date before the write (`null` on create). */
	readonly beforeDate: PlainDate | null;
	readonly unit: string;
	/** What it still has to ship, and what is reserved for it, in its own unit. */
	readonly open: string;
	readonly reserved: string;
	/** What was reserved on the line before this write (`'0'` on create). */
	readonly beforeReserved: string;
	/** The write reserves more for it than was stored. */
	readonly raised: boolean;
};

/** One line in a candidate reservation transfer (`Give`), resolved to its warehouse region. */
export type TransferRow = {
	readonly row: number;
	readonly product: Id<'products'>;
	readonly regionKey: string | null;
	readonly unit: string;
	readonly before: string;
	readonly after: string;
};
export type TransferRefusalKey =
	| 'errors.reserve_no_warehouse'
	| 'errors.unit_mismatch'
	| 'errors.give_region_mismatch'
	| 'errors.give_unbalanced';
export type TransferBalance =
	| { readonly kind: 'none' }
	| { readonly kind: 'balanced' }
	| { readonly kind: 'invalid'; readonly key: TransferRefusalKey; readonly row: number };

const ZERO = BigDecimal.fromBigInt(0n);

/**
 * Evaluates whether a batch of `order_lines` reservation changes is a strict zero-sum transfer (`Give`).
 *
 * A batch with no drops or no raises is not a transfer (`none`). Any batch that both lowers (`delta < 0`) and raises
 * (`delta > 0`) `reserved` MUST balance to exact zero per `(product, regionKey)` in a common finest unit — never
 * spilling across regions, across products, or silently drawing additional quantity from `Available`.
 */
export function evaluateTransferBalance(rows: readonly TransferRow[]): TransferBalance {
	const changed = rows.flatMap((entry) => {
		const delta = BigDecimal.subtract(
			BigDecimal.fromStringUnsafe(entry.after),
			BigDecimal.fromStringUnsafe(entry.before)
		);
		return BigDecimal.isZero(delta) ? [] : [{ ...entry, delta }];
	});
	const drops = changed.filter(({ delta }) => BigDecimal.isNegative(delta));
	const raises = changed.filter(({ delta }) => BigDecimal.isPositive(delta));
	if (drops.length === 0 || raises.length === 0) return { kind: 'none' };

	const unplaced = changed.find(({ regionKey }) => regionKey === null);
	if (unplaced) return { kind: 'invalid', key: 'errors.reserve_no_warehouse', row: unplaced.row };

	for (const group of Map.groupBy(changed, ({ product }) => product).values()) {
		const first = group[0];
		if (!first) continue;
		// Choose the finest unit present so every conversion multiplies by >= 1 with zero precision loss.
		let baseUnit = first.unit;
		let finestRatio = BigDecimal.fromBigInt(1n);
		for (const item of group) {
			const ratio = unitRatio(item.unit, first.unit);
			if (ratio === null) return { kind: 'invalid', key: 'errors.unit_mismatch', row: item.row };
			if (BigDecimal.isLessThan(ratio, finestRatio)) {
				finestRatio = ratio;
				baseUnit = item.unit;
			}
		}

		const converted: ((typeof group)[number] & { readonly baseDelta: BigDecimal.BigDecimal })[] =
			[];
		for (const item of group) {
			const baseDelta = toBaseQty(item.delta, item.unit, baseUnit);
			if (baseDelta === null)
				return { kind: 'invalid', key: 'errors.unit_mismatch', row: item.row };
			converted.push({ ...item, baseDelta });
		}

		const byRegion = Map.groupBy(converted, ({ regionKey }) => regionKey);
		const regionHasDrop = new Set<string | null>();
		for (const item of converted)
			if (BigDecimal.isNegative(item.baseDelta)) regionHasDrop.add(item.regionKey);

		for (const [regionKey, entries] of byRegion) {
			const sum = BigDecimal.sumAll(entries.map(({ baseDelta }) => baseDelta));
			if (BigDecimal.isZero(sum)) continue;
			const targetRow =
				entries.find(({ baseDelta }) => BigDecimal.isPositive(baseDelta))?.row ??
				entries[0]?.row ??
				0;
			// A product with drops in one region and raises in another is a cross-region mismatch.
			const crossRegion =
				byRegion.size > 1 &&
				regionHasDrop.size > 0 &&
				(!regionHasDrop.has(regionKey) ||
					[...byRegion.keys()].some((other) => other !== regionKey && !regionHasDrop.has(other)));
			return {
				kind: 'invalid',
				key: crossRegion ? 'errors.give_region_mismatch' : 'errors.give_unbalanced',
				row: targetRow
			};
		}
	}

	return { kind: 'balanced' };
}

/** The stock, approved open lines and Kingdee-only orders of some products. */
const stockOf = (ctx: Pick<ReserveCtx, 'query'>, products: readonly Id<'products'>[]) =>
	Effect.all(stockReads(ctx, products), { concurrency: 'unbounded' });

/**
 * What a write may not do to stock:
 *
 * - **Reserve (raises only):** reserve goods that are not Available in the region its order ships from, or when Kingdee
 *   stock is stale (`stock_fresh_minutes`). Available is Kingdee's stock there, less what is reserved there, less what
 *   is due today there and not reserved. Purchases never count.
 * - **Give (mixed drops and raises):** must balance to exact zero per `(product, regionKey)` with active, dated
 *   (`>= today`) lines on both sides (`evaluateTransferBalance`). Any unbalanced or cross-region transfer is strictly
 *   refused — never falling back to drawing from `Available`. A strictly balanced Give leaves total reserved in the
 *   region unchanged, so it requires neither Available stock nor fresh stock.
 */
export const checkReserve = Effect.fnUntraced(function* (
	ctx: ReserveCtx,
	rows: readonly Reserving[]
) {
	const drops = rows.filter((row) =>
		BigDecimal.isLessThan(
			BigDecimal.fromStringUnsafe(row.reserved),
			BigDecimal.fromStringUnsafe(row.beforeReserved)
		)
	);
	const raises = rows.filter((row) => row.raised);
	const lateRaise = raises.find(({ date }) => date === null || date < ctx.today);
	if (lateRaise)
		return yield* ctx.refuse('errors.reserve_late', { row: lateRaise.row, field: 'reserved' });
	const unplacedRaise = raises.find(({ warehouse }) => warehouse === null);
	if (unplacedRaise)
		return yield* ctx.refuse('errors.reserve_no_warehouse', {
			row: unplacedRaise.row,
			field: 'reserved'
		});

	// Mixed drop + raise = strict reservation transfer (`Give`): verify live source dates, warehouse regions, and exact zero-sum balance.
	let balancedRows: ReadonlySet<number> | null = null;
	if (drops.length > 0 && raises.length > 0) {
		const lateDrop = drops.find(({ beforeDate }) => beforeDate === null || beforeDate < ctx.today);
		if (lateDrop)
			return yield* ctx.refuse('errors.reserve_late', { row: lateDrop.row, field: 'reserved' });
		const unplacedDrop = drops.find(({ warehouse }) => warehouse === null);
		if (unplacedDrop)
			return yield* ctx.refuse('errors.reserve_no_warehouse', {
				row: unplacedDrop.row,
				field: 'reserved'
			});

		const warehouseIds = [...new Set(rows.flatMap(({ warehouse }) => warehouse ?? []))];
		const warehouses =
			warehouseIds.length > 0
				? yield* ctx.query.warehouses({
						name: 'row',
						where: { id: { in: warehouseIds } },
						limit: warehouseIds.length
					})
				: { rows: [] };
		const regionMap = new Map(warehouses.rows.map((w) => [w.id, regionKeyOf(w)]));
		const balance = evaluateTransferBalance(
			rows.map((row) => ({
				row: row.row,
				product: row.product,
				regionKey: row.warehouse ? (regionMap.get(row.warehouse) ?? null) : null,
				unit: row.unit,
				before: row.beforeReserved,
				after: row.reserved
			}))
		);
		if (balance.kind === 'invalid')
			return yield* ctx.refuse(balance.key, { row: balance.row, field: 'reserved' });
		if (balance.kind === 'balanced')
			balancedRows = new Set([...drops, ...raises].map(({ row }) => row));
	}

	// Rows not part of a strictly balanced transfer still require stock & Available checks when claiming goods.
	const holding = rows.filter(
		(row) =>
			!(balancedRows?.has(row.row) ?? false) &&
			BigDecimal.isPositive(BigDecimal.fromStringUnsafe(row.reserved))
	);
	if (holding.length === 0) return;

	const answer = yield* stockOf(ctx, [...new Set(holding.map((row) => row.product))]);
	const { products, regionOf, regionLabel } = stockParts(answer);
	const fresh = Duration.toMillis(
		Duration.minutes(
			answer.commercial_settings.rows[0]?.stock_fresh_minutes ?? DEFAULT_STOCK_FRESH_MINUTES
		)
	);
	const written = new Set<string>(rows.flatMap(({ line }) => line ?? []));
	for (const [product, held] of Map.groupBy(holding, (row) => row.product)) {
		const parts = products.find((candidate) => candidate.product.id === product);
		const approved = parts?.lines ?? [];
		const leaves = rows
			.filter((row) => row.product === product)
			.map((row): OpenLine => ({
				kind: 'order',
				lineId: row.line ?? `new:${row.row}`,
				line: row.line,
				orderId: row.order,
				orderNumber: '',
				direction: 'sales',
				linked: true,
				ownerId: null,
				ownerName: null,
				batchLabel: '',
				date: row.date,
				openQty: row.open,
				reserved: row.reserved,
				unit: row.unit,
				orderedOn: null,
				createdAt: '',
				regionKey: regionOf(row.warehouse),
				unaudited: false,
				held: false
			}));
		const basis = {
			today: ctx.today,
			stock: parts?.stock ?? null,
			unit: parts?.unit ?? null
		};
		const was = project({ ...basis, lines: approved });
		const becomes = project({
			...basis,
			lines: [...approved.filter((line) => !written.has(line.lineId)), ...leaves]
		});
		for (const [regionKey, [first]] of Map.groupBy(held, (row) => regionOf(row.warehouse))) {
			if (!first) continue;
			const at = { row: first.row, field: 'reserved' } as const;
			/** A row that holds goods it did not hold as approved: more, in another region, or under a date that had passed. */
			const claims = held.some((row) => {
				if (regionOf(row.warehouse) !== regionKey) return false;
				const before = approved.find((line) => line.lineId === row.line);
				return (
					row.raised ||
					!before ||
					before.regionKey !== regionKey ||
					before.date === null ||
					before.date < ctx.today
				);
			});
			if (!claims) continue;
			// a quantity that cannot be read leaves nothing to judge by
			if (!becomes.known && !becomes.stocked) return yield* ctx.refuse('errors.reserve_stale', at);
			if (!becomes.known) return yield* ctx.refuse('errors.reserve_unknown', at);
			const before = was.regions.find((region) => region.regionKey === regionKey);
			const after = becomes.regions.find((region) => region.regionKey === regionKey);
			if (!after || !BigDecimal.isGreaterThan(after.reserved, before?.reserved ?? ZERO)) continue;
			// Kingdee was not read lately: nothing is known to be in stock now
			if (!parts?.stock_as_of || Date.parse(ctx.now) - Date.parse(parts.stock_as_of) > fresh)
				return yield* ctx.refuse('errors.reserve_stale', at);
			if (BigDecimal.isNegative(after.available)) {
				const can = before && BigDecimal.isPositive(before.available) ? before.available : ZERO;
				const text = formatQty(can);
				return yield* ctx.refuse('errors.reserve_unavailable', {
					...at,
					values: {
						product: parts.product.name,
						region: regionLabel(regionKey) ?? '',
						available: qtyToDisplay(text, parts.unit) ?? text,
						unit: displayUnit(parts.unit, 'en') || parts.unit || ''
					}
				});
			}
		}
	}
});

/**
 * What an approval may not leave: more reserved in a region than Kingdee holds there, or — when this approval raises
 * what is reserved in that region — negative Available (`stock - reserved - due today`). A request keeps nobody else from
 * the goods while it waits, so stock leaving Kingdee, another reservation or new deliveries due today meanwhile can
 * break it.
 */
export const reservedGone = Effect.fnUntraced(function* (
	ctx: Pick<ReserveCtx, 'query' | 'today'> & Pick<AutomationCtx, 'refuse'>,
	/** The orders an approval is about, or the lines themselves. */
	held:
		{ readonly orders: readonly Id<'orders'>[] } | { readonly lines: readonly Id<'order_lines'>[] }
) {
	const { where } = openLinesRead;
	const order_lines = yield* ctx.query.order_lines({
		...openLinesRead,
		where:
			'orders' in held
				? { ...where, order: { is: { ...where.order.is, id: { in: held.orders } } } }
				: { ...where, id: { in: held.lines } }
	});
	const holding = order_lines.rows.filter((row) =>
		BigDecimal.isPositive(BigDecimal.fromStringUnsafe(row.reserved))
	);
	if (holding.length === 0) return;
	const answer = yield* stockOf(ctx, [...new Set(holding.map((row) => row.product))]);
	const ids = new Set<string>('orders' in held ? held.orders : held.lines);
	const approved = stockParts(answer);
	const { products, regionOf, regionLabel } = stockParts(answer, {
		request: {
			about: (line) => ids.has('orders' in held ? (line.order?.id ?? '') : line.id),
			leaves: order_lines.rows
		}
	});
	const regionIn = (parts: ProductParts | undefined, regionKey: string | null) =>
		parts &&
		project({
			today: ctx.today,
			stock: parts.stock,
			unit: parts.unit,
			lines: parts.lines
		}).regions.find((region) => region.regionKey === regionKey);
	const qty = (value: BigDecimal.BigDecimal, unit: string | null) => {
		const text = formatQty(value);
		return qtyToDisplay(text, unit) ?? text;
	};
	const checked = new Set<string>();
	for (const row of holding) {
		const isIts = ({ product }: ProductParts) => product.id === row.product;
		const parts = products.find(isIts);
		if (!parts) continue;
		const regionKey = regionOf(row.order?.warehouse);
		const pair = `${row.product}:${regionKey ?? ''}`;
		if (checked.has(pair)) continue;
		checked.add(pair);
		const region = regionIn(parts, regionKey);
		if (!region) continue;
		const values = {
			product: parts.product.name,
			region: regionLabel(regionKey) ?? '',
			stock: qty(region.stock, parts.unit),
			unit: displayUnit(parts.unit, 'en') || parts.unit || ''
		};
		if (BigDecimal.isGreaterThan(region.reserved, region.stock))
			return yield* ctx.refuse('errors.reserve_stock_gone', { values });
		const before = regionIn(approved.products.find(isIts), regionKey)?.reserved ?? ZERO;
		if (
			BigDecimal.isNegative(region.available) &&
			BigDecimal.isGreaterThan(region.reserved, before)
		)
			return yield* ctx.refuse('errors.reserve_available_gone', {
				values: {
					...values,
					due: qty(region.due, parts.unit),
					reserved: qty(region.reserved, parts.unit)
				}
			});
	}
});
