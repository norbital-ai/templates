// What one sales order does to the others: the projection worked out with the order and without it, and the deliveries
// that differ.
//
// It is one function of two things, and keeps nothing: what is approved, and the order as it stands now. The order as it
// stands now is the stored one, waiting for approval or not, or what its form would leave of it. So however many changes came since it was last
// worked out, working it out once gives the same as working it out after each; and what a form shows before its save is
// what the saved order shows after it. `docs/0008-proof.lean`, part 3, proves both.
import type { Id, PlainDate } from '@norbital-ai/fuselage';
import { BigDecimal, Option } from 'effect';
import {
	impact,
	project,
	type Delivery,
	type OpenLine,
	type OrderLine,
	type Uncounted
} from './projection.js';
import {
	stockAvailability,
	type OthersRow,
	type ProductStock,
	type StockAvailabilityAnswer,
	type StoredLine
} from './stock-availability.js';

/** What a form says of one line: one its order has already, or (`id` null) one it adds. */
export type WrittenLine = {
	readonly id: Id<'order_lines'> | null;
	readonly product: Id<'products'>;
	/** What it leaves to ship. */
	readonly open: string;
	readonly date: PlainDate | null;
};
export type OrderNow = {
	/** `null`: not saved yet. */
	readonly order: Id<'orders'> | null;
	/** What its form would leave; `null` when nothing is being written, and the committed order stands. */
	readonly written: {
		readonly warehouse: Id<'warehouses'> | null;
		readonly lines: readonly WrittenLine[];
	} | null;
};
/** One delivery with something to tell: the order's own, one it makes short (or shorter), one it leaves less for. */
export type Affected = {
	readonly part: 'own' | 'short' | 'less';
	readonly product: ProductStock;
	readonly delivery: Delivery;
	/** The delivery as it is without this order; `null` for the order's own. */
	readonly was: Delivery | null;
};

/** What is told first: the order's own shortages, the rest of it, whom it leaves short, then whom it leaves less. */
const turn = ({ part, delivery }: Affected) =>
	part === 'own' ? (delivery.answer.kind === 'short' ? 0 : 1) : part === 'short' ? 2 : 3;

/** A line that is not saved yet is the last of its day, as it will be when it is: every saved one came before it. */
const NOT_YET = '9999-12-31T23:59:59Z';

export function orderImpactOf(
	committed: StockAvailabilityAnswer,
	{ order, written }: OrderNow,
	{
		today,
		now,
		others,
		stored
	}: {
		readonly today: PlainDate;
		readonly now: number;
		/** The open lines in sums, where the reader may not read them all (`othersRead`). */
		readonly others?: readonly OthersRow[] | undefined;
		/** The open lines of the order as they are stored, where a request on it may wait; without, as they are approved. */
		readonly stored?: readonly StoredLine[] | undefined;
	}
): {
	readonly affected: readonly Affected[];
	/** Why lines of its own are not counted: dated before today, or with no date. */
	readonly uncounted: ReadonlySet<Uncounted['why']>;
} {
	const about = (line: StoredLine) => order !== null && line.order?.id === order;
	// only the order's own products can feel it, and each from its own rows
	const only = new Set([
		...(stored ?? committed.order_lines.rows.filter(about)).map(({ product }) => product),
		...(written?.lines.map(({ product }) => product) ?? [])
	]);
	const uncounted = new Set<Uncounted['why']>();
	if (only.size === 0) return { affected: [], uncounted };
	const { products, regionOf } = stockAvailability(committed, {
		today,
		now,
		only,
		others,
		request: stored && { about, leaves: stored }
	});
	const affected = products.flatMap((product): Affected[] => {
		const { parts } = product;
		const isOwn = (line: OpenLine): line is OrderLine =>
			order !== null && line.kind === 'order' && line.orderId === order;
		const others = parts.lines.filter((line) => !isOwn(line));
		const own =
			written === null
				? parts.lines.filter(isOwn)
				: written.lines.flatMap((line, index): OpenLine[] => {
						if (line.product !== product.$id) return [];
						const saved = parts.lines.filter(isOwn).find(({ lineId }) => lineId === line.id);
						return [
							{
								kind: 'order',
								lineId: line.id ?? `new:${String(index).padStart(6, '0')}`,
								line: line.id,
								orderId: order,
								orderNumber: '',
								direction: 'sales',
								linked: false,
								ownerId: null,
								ownerName: null,
								batchLabel: '',
								reserved: '0',
								unit: parts.product.unit ?? parts.unit ?? '',
								createdAt: NOT_YET,
								unaudited: false,
								held: false,
								...saved,
								date: line.date,
								openQty: line.open,
								regionKey: regionOf(written.warehouse)
							}
						];
					});
		const basis = { today, stock: parts.stock, unit: parts.unit };
		const without = project({ ...basis, lines: others });
		const withIt = project({ ...basis, lines: [...others, ...own] });
		const mine = new Set(own.map(({ lineId }) => lineId));
		for (const { line, why } of withIt.uncounted) if (mine.has(line.lineId)) uncounted.add(why);
		const moved = impact(without, withIt);
		return [
			...withIt.deliveries
				.filter(({ line }) => mine.has(line.lineId))
				.map((delivery) => ({ part: 'own' as const, product, delivery, was: null })),
			...moved
				.filter(({ worse }) => worse)
				.map(({ was, becomes }) => ({ part: 'short' as const, product, delivery: becomes, was })),
			// a delivery that was short by all it wants already, and still is, has nothing to tell
			...moved
				.filter(({ worse, becomes }) => !worse && becomes.answer.kind !== 'short')
				.map(({ was, becomes }) => ({ part: 'less' as const, product, delivery: becomes, was }))
		];
	});
	return { affected: affected.toSorted((a, b) => turn(a) - turn(b)), uncounted };
}

/** What a line of `quantity` leaves to ship, as the saved line works it out (`order_lines.open_qty`). */
export const openOf = (line: {
	readonly quantity: string;
	readonly shipped?: string | null | undefined;
	readonly closed?: boolean | null | undefined;
}): string | null => {
	const quantity = Option.getOrNull(BigDecimal.fromString(line.quantity.trim()));
	if (quantity === null) return null;
	const left = BigDecimal.subtract(quantity, BigDecimal.fromStringUnsafe(line.shipped ?? '0'));
	return line.closed || !BigDecimal.isPositive(left) ? '0' : BigDecimal.format(left);
};
