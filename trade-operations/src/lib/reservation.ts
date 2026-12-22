import { BigDecimal, Duration, Effect } from 'effect';
import type { AutomationCtx, Id, PlainDate, WriteCtx } from '@norbital-ai/fuselage';
import { project, type OpenLine } from './projection.js';
import { stockAvailabilityRead, stockParts } from './stock-availability.js';
import { DEFAULT_STOCK_FRESH_MINUTES, formatQty, toBaseQty } from './quantities.js';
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
	readonly unit: string;
	/** What it still has to ship, and what is reserved for it, in its own unit. */
	readonly open: string;
	readonly reserved: string;
	/** The write reserves more for it than was stored. */
	readonly raised: boolean;
};

const ZERO = BigDecimal.fromBigInt(0n);
/** The stock, open lines and Kingdee-only orders of some products, as stored. */
const stockOf = (products: readonly Id<'products'>[]) =>
	({
		...stockAvailabilityRead,
		products: { ...stockAvailabilityRead.products, where: { id: { in: products } } },
		stock_snapshots: {
			...stockAvailabilityRead.stock_snapshots,
			where: { product: { in: products } }
		},
		order_lines: {
			...stockAvailabilityRead.order_lines,
			where: { ...stockAvailabilityRead.order_lines.where, product: { in: products } }
		}
	}) as const;

/**
 * What a write may not do to stock: reserve goods that are not Available in the region its order ships from.
 *
 * Available is Kingdee's stock there, less what is reserved there, less what is due today there and not
 * reserved. Each region is judged as the whole write leaves it, against what was stored: a write that leaves no more
 * reserved in a region than it found (a Give, a Release, an edit of something else) needs nothing Available. Purchases
 * never count.
 */
export const checkReserve = Effect.fnUntraced(function* (
	ctx: ReserveCtx,
	rows: readonly Reserving[]
) {
	const holding = rows.filter((row) =>
		BigDecimal.isPositive(BigDecimal.fromStringUnsafe(row.reserved))
	);
	if (holding.length === 0) return;
	const late = holding.find(({ raised, date }) => raised && (date === null || date < ctx.today));
	if (late) return yield* ctx.refuse('errors.reserve_late', { row: late.row, field: 'reserved' });
	const unplaced = holding.find(({ raised, warehouse }) => raised && warehouse === null);
	if (unplaced)
		return yield* ctx.refuse('errors.reserve_no_warehouse', {
			row: unplaced.row,
			field: 'reserved'
		});

	const answer = yield* ctx.query(stockOf([...new Set(holding.map((row) => row.product))]));
	const { products, regionOf, regionLabel } = stockParts(answer);
	const fresh = Duration.toMillis(
		Duration.minutes(
			answer.commercial_settings.rows[0]?.stock_fresh_minutes ?? DEFAULT_STOCK_FRESH_MINUTES
		)
	);
	const written = new Set<string>(rows.flatMap(({ line }) => line ?? []));
	for (const [product, held] of Map.groupBy(holding, (row) => row.product)) {
		const parts = products.find((candidate) => candidate.product.id === product);
		const stored = parts?.lines ?? [];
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
		const was = project({ ...basis, lines: stored });
		const becomes = project({
			...basis,
			lines: [...stored.filter((line) => !written.has(line.lineId)), ...leaves]
		});
		for (const [regionKey, [first]] of Map.groupBy(held, (row) => regionOf(row.warehouse))) {
			if (!first) continue;
			const at = { row: first.row, field: 'reserved' } as const;
			/** A row that holds goods it did not hold as stored: more, in another region, or under a date that had passed. */
			const claims = held.some((row) => {
				if (regionOf(row.warehouse) !== regionKey) return false;
				const before = stored.find((line) => line.lineId === row.line);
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
 * what is reserved in that region — negative Available (`stock - reserved - due today`). A held reservation has counted
 * since it was saved, so stock leaving Kingdee or new deliveries due today meanwhile can break it.
 */
export const reservedGone = Effect.fnUntraced(function* (
	ctx: Pick<ReserveCtx, 'query' | 'today'> & Pick<AutomationCtx, 'refuse'>,
	/** The orders an approval is about, or the lines themselves. */
	held:
		{ readonly orders: readonly Id<'orders'>[] } | { readonly lines: readonly Id<'order_lines'>[] }
) {
	const heldQuery = {
		where: 'orders' in held ? { order: { in: held.orders } } : { id: { in: held.lines } },
		fields: ['product', 'reserved', 'unit'] as const,
		order: { fields: ['warehouse', 'estimated_delivery_date'] as const },
		group: { fields: ['estimated_delivery_date'] as const },
		limit: 10_000
	};
	const { order_lines } = yield* ctx.query({ order_lines: heldQuery });
	const holding = order_lines.rows.filter((row) =>
		BigDecimal.isPositive(BigDecimal.fromStringUnsafe(row.reserved))
	);
	if (holding.length === 0) return;
	const [{ order_lines: approved }, stockAnswer] = yield* Effect.all([
		ctx.query({ order_lines: { ...heldQuery, as_of: 'approved' } }),
		ctx.query(stockOf([...new Set(holding.map((row) => row.product))]))
	]);
	const { products, regionOf, regionLabel } = stockParts(stockAnswer);
	const qty = (value: BigDecimal.BigDecimal, unit: string | null) => {
		const text = formatQty(value);
		return qtyToDisplay(text, unit) ?? text;
	};
	const activeReserved = (
		rows: readonly (typeof order_lines.rows)[number][],
		productId: Id<'products'>,
		regionKey: string | null,
		unit: string | null
	) =>
		BigDecimal.sumAll(
			rows.flatMap((row) => {
				if (row.product !== productId || regionKey === null) return [];
				if (regionOf(row.order?.warehouse) !== regionKey) return [];
				const date =
					row.group?.estimated_delivery_date ?? row.order?.estimated_delivery_date ?? null;
				if (date === null || date < ctx.today) return [];
				const converted = unit ? toBaseQty(row.reserved, row.unit, unit) : null;
				return converted ? [converted] : [];
			})
		);
	const checked = new Set<string>();
	for (const row of holding) {
		const parts = products.find(({ product }) => product.id === row.product);
		if (!parts) continue;
		const regionKey = regionOf(row.order?.warehouse);
		const pair = `${row.product}:${regionKey ?? ''}`;
		if (checked.has(pair)) continue;
		checked.add(pair);
		const region = project({
			today: ctx.today,
			stock: parts.stock,
			unit: parts.unit,
			lines: parts.lines
		}).regions.find((count) => count.regionKey === regionKey);
		if (!region) continue;
		const unit = displayUnit(parts.unit, 'en') || parts.unit || '';
		if (BigDecimal.isGreaterThan(region.reserved, region.stock))
			return yield* ctx.refuse('errors.reserve_stock_gone', {
				values: {
					product: parts.product.name,
					region: regionLabel(regionKey) ?? '',
					stock: qty(region.stock, parts.unit),
					unit
				}
			});
		if (BigDecimal.isNegative(region.available)) {
			const nowHeld = activeReserved(order_lines.rows, row.product, regionKey, parts.unit);
			const wasHeld = activeReserved(approved.rows, row.product, regionKey, parts.unit);
			if (BigDecimal.isGreaterThan(nowHeld, wasHeld))
				return yield* ctx.refuse('errors.reserve_available_gone', {
					values: {
						product: parts.product.name,
						region: regionLabel(regionKey) ?? '',
						stock: qty(region.stock, parts.unit),
						due: qty(region.due, parts.unit),
						reserved: qty(region.reserved, parts.unit),
						unit
					}
				});
		}
	}
});
