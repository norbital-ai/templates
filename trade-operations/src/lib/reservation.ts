import { BigDecimal, Duration, Effect } from 'effect';
import type { AutomationCtx, Id, PlainDate, WriteCtx } from '@norbital-ai/fuselage';
import { project, type OpenLine } from './projection.js';
import {
	openLinesRead,
	stockAvailabilityRead,
	stockParts,
	type ProductParts
} from './stock-availability.js';
import { DEFAULT_STOCK_FRESH_MINUTES, formatQty } from './quantities.js';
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
/** The stock, approved open lines and Kingdee-only orders of some products. */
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
 * reserved. Each region is judged as the whole write leaves it, against what is approved: a write that leaves no more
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
	const { order_lines } = yield* ctx.query({
		order_lines: {
			...openLinesRead,
			where:
				'orders' in held
					? { ...where, order: { is: { ...where.order.is, id: { in: held.orders } } } }
					: { ...where, id: { in: held.lines } }
		}
	});
	const holding = order_lines.rows.filter((row) =>
		BigDecimal.isPositive(BigDecimal.fromStringUnsafe(row.reserved))
	);
	if (holding.length === 0) return;
	const answer = yield* ctx.query(stockOf([...new Set(holding.map((row) => row.product))]));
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
