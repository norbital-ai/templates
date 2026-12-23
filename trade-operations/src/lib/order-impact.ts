// What one order does to the others: the projection worked out as everybody sees it now and as it becomes with the
// order as it stands, and the deliveries that differ. A sales order takes goods, so it is told its own deliveries and
// those it leaves short. A purchase brings goods, and only once it is in Kingdee: it is told what it does from then on,
// the deliveries it covers and, when it comes later or brings less than it did, those it leaves short.
//
// It is one function of two things, and keeps nothing: what is approved (the public world, this order's approved lines
// among it), and the order as it stands now (the private world). The order as it stands now is the stored one, waiting
// for approval or not, or what its form would leave of it. A new order has nothing approved, so its impact is all it
// takes; an approved order nobody is changing has none. However many changes came since it was last worked out, working
// it out once gives the same as working it out after each; and what a form shows before its save is what the saved
// order shows after it. `docs/0008-proof.lean`, part 3, proves the arithmetic of both.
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
	readonly direction: 'sales' | 'purchasing';
	/** What its form would leave; `null` when nothing is being written, and the committed order stands. */
	readonly written: {
		readonly warehouse: Id<'warehouses'> | null;
		/** The date on the order, which decides who comes first on one day. */
		readonly ordered_on: PlainDate | null;
		readonly lines: readonly WrittenLine[];
	} | null;
};
/**
 * One delivery with something to tell: the order's own, one it makes short (or shorter), one a purchase covers (or
 * leaves less short), one it leaves less for.
 */
export type Affected = {
	readonly part: 'own' | 'short' | 'covered' | 'less';
	readonly product: ProductStock;
	readonly delivery: Delivery;
	/** The delivery as everybody sees it now, before this order changes; `null` for the order's own. */
	readonly was: Delivery | null;
};

/** What is told first: the order's own shortages, the rest of it, whom it leaves short, whom it covers, then whom it leaves less. */
const turn = ({ part, delivery }: Affected) =>
	part === 'own'
		? delivery.answer.kind === 'short'
			? 0
			: 1
		: part === 'short'
			? 2
			: part === 'covered'
				? 3
				: 4;

/** A line that is not saved yet is the last of its day, as it will be when it is: every saved one came before it. */
const NOT_YET = '9999-12-31T23:59:59Z';

export function orderImpactOf(
	committed: StockAvailabilityAnswer,
	{ order, direction, written }: OrderNow,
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
	const scope = { today, now, only, others };
	const { products, regionOf } = stockAvailability(committed, {
		...scope,
		request: stored && { about, leaves: stored }
	});
	const isOwn = (line: OpenLine): line is OrderLine =>
		order !== null && line.kind === 'order' && line.orderId === order;
	// the order as everybody sees it now is its approved lines; where a request waits, the stored ones are not those
	const approvedOf = stored
		? new Map(
				stockAvailability(committed, scope).products.map(({ $id, parts }) => [
					$id,
					parts.lines.filter(isOwn)
				])
			)
		: null;
	const affected = products.flatMap((product): Affected[] => {
		const { parts } = product;
		const others = parts.lines.filter((line) => !isOwn(line));
		const standing = parts.lines.filter(isOwn);
		const approved = approvedOf ? (approvedOf.get(product.$id) ?? []) : standing;
		const own =
			written === null
				? standing
				: written.lines.flatMap((line, index): OpenLine[] => {
						if (line.product !== product.$id) return [];
						const saved = standing.find(({ lineId }) => lineId === line.id);
						const region = regionOf(written.warehouse);
						// the save lets go of what a line reserves when its order moves to another region, and when a
						// delivery whose date has passed is given a new one (`orders` and `order_groups` do both)
						const letsGo =
							saved !== undefined &&
							(saved.regionKey !== region ||
								(saved.date !== null && saved.date < today && saved.date !== line.date));
						return [
							{
								kind: 'order',
								lineId: line.id ?? `new:${String(index).padStart(6, '0')}`,
								line: line.id,
								orderId: order,
								orderNumber: '',
								direction,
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
								...(letsGo ? { reserved: '0' } : {}),
								// a form that names no order date leaves a saved line the one it has
								orderedOn: written.ordered_on ?? saved?.orderedOn ?? null,
								date: line.date,
								openQty: line.open,
								regionKey: region
							}
						];
					});
		const basis = { today, stock: parts.stock, unit: parts.unit };
		const asSeen = project({ ...basis, lines: [...others, ...approved] });
		// a purchase counts once it is in Kingdee: it is told what it does from then on
		const counted =
			direction === 'purchasing' ? own.map((line) => ({ ...line, linked: true })) : own;
		const withIt = project({ ...basis, lines: [...others, ...counted] });
		const mine = new Set(own.map(({ lineId }) => lineId));
		for (const { line, why } of withIt.uncounted) if (mine.has(line.lineId)) uncounted.add(why);
		// the order's own deliveries are told as they stand; its impact is on the others
		const moved = impact(asSeen, withIt).filter(({ becomes }) => !mine.has(becomes.line.lineId));
		return [
			...withIt.deliveries
				.filter(({ line }) => mine.has(line.lineId))
				.map((delivery) => ({ part: 'own' as const, product, delivery, was: null })),
			...moved
				.filter(({ worse }) => worse)
				.map(({ was, becomes }) => ({ part: 'short' as const, product, delivery: becomes, was })),
			// what a purchase is for: a delivery that was short and is covered now, or short by less
			...(direction === 'purchasing' ? moved : [])
				.filter(
					({ was, becomes }) =>
						was.answer.kind === 'short' &&
						(becomes.answer.kind !== 'short' ||
							BigDecimal.isLessThan(becomes.answer.by, was.answer.by))
				)
				.map(({ was, becomes }) => ({ part: 'covered' as const, product, delivery: becomes, was })),
			// a delivery left with less and still covered; one that was short by all it wants already, and still is, has
			// nothing to tell, and neither has one the change leaves more for
			...moved
				.filter(
					({ worse, was, becomes }) =>
						!worse &&
						becomes.answer.kind !== 'short' &&
						was.left !== null &&
						becomes.left !== null &&
						BigDecimal.isLessThan(becomes.left, was.left)
				)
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
