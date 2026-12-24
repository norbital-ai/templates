import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { BigDecimal, Order } from 'effect';
import { deliveryState, type DeliveryState } from './delivery-state.js';
import { formatQty, toBaseQty } from './quantities.js';

const ZERO = BigDecimal.fromBigInt(0n);
const least = (a: BigDecimal.BigDecimal, b: BigDecimal.BigDecimal) =>
	BigDecimal.isLessThan(a, b) ? a : b;
const over = (value: BigDecimal.BigDecimal) => (BigDecimal.isPositive(value) ? value : ZERO);

/** What moves of a product, whoever's it is: which way, how much and when, and from where. */
type Moving = {
	/** Its key in a list: the line's id, or a made-up one where no line of it can be read. */
	readonly lineId: string;
	readonly direction: 'sales' | 'purchasing';
	/** In Kingdee. Every sale counts, linked or not; a purchase counts once it is. */
	readonly linked: boolean;
	/** `null` where the row names no day. */
	readonly date: PlainDate | null;
	readonly openQty: string;
	/** What is reserved for it, in its own unit. A purchase reserves nothing. */
	readonly reserved: string;
	readonly unit: string;
	/** The date written on its order; `null` for an order only Kingdee holds. */
	readonly orderedOn: PlainDate | null;
	/** When it was first stored here, as `toISOString` writes it. */
	readonly createdAt: string;
	/** The region it ships from; `null` where its order names no warehouse. */
	readonly regionKey: string | null;
	/** Saved in Kingdee and not audited there: no DO can ship it yet. */
	readonly unaudited: boolean;
	/** Waiting for an approval here. It counts as it stands. */
	readonly held: boolean;
};
/**
 * Goods still to move on a sales or purchase order, on its batch's date: one line the reader may read, or the lines of
 * orders they may not, alike in everything the projection counts, told only by how many they are.
 */
export type OpenLine =
	| (Moving & {
			readonly kind: 'order';
			/** The order line here; `null` for a line only Kingdee holds, or one not saved yet. */
			readonly line: Id<'order_lines'> | null;
			/** `null` for an order only Kingdee holds, which has no owner here either. */
			readonly orderId: Id<'orders'> | null;
			readonly orderNumber: string;
			readonly ownerId: Id<'sys_user'> | null;
			readonly ownerName: string | null;
			readonly batchLabel: string;
	  })
	| (Moving & { readonly kind: 'others'; readonly lines: number });
/** A line the reader may read, or one only Kingdee holds. */
export type OrderLine = Extract<OpenLine, { readonly kind: 'order' }>;

/** Why a delivery is counted the cautious way, or cannot do everything. Each is told until it is put right. */
export type Flag = 'no_warehouse' | 'unaudited' | 'held';

/** What the projection says of a delivery's goods. Worked out each time; nobody sets it. */
export type Answer =
	/** Goods in stock in its region are kept for all of it. */
	| { readonly kind: 'reserved' }
	| { readonly kind: 'ok'; readonly on: 'stock' }
	/** It leans on goods that a purchase order brings on its day: this one, or `null` for one the reader may not read. */
	| {
			readonly kind: 'ok';
			readonly on: 'purchase';
			readonly purchase: string | null;
			readonly due: PlainDate;
	  }
	/** Short by this much, at most its own quantity, until the purchase that covers it; `null` when none does. */
	| {
			readonly kind: 'short';
			readonly by: BigDecimal.BigDecimal;
			readonly until: PlainDate | null;
	  }
	/** A quantity of the product cannot be read, or its stock was never read. */
	| { readonly kind: 'unknown' };

/** One purchase line that counts as goods to come. */
export type Arrival = {
	readonly line: OpenLine;
	readonly day: PlainDate;
	readonly quantity: BigDecimal.BigDecimal;
	/** The goods there once it has come. */
	readonly there: BigDecimal.BigDecimal;
};
/** One sales line in the projection. Quantities are in the stock's unit. */
export type Delivery = {
	readonly line: OpenLine;
	readonly state: DeliveryState;
	/** The day it counts on: its own. */
	readonly day: PlainDate;
	readonly open: BigDecimal.BigDecimal;
	/** What counts as reserved: nothing without a region. */
	readonly reserved: BigDecimal.BigDecimal;
	/** What the list still has to find goods for. */
	readonly rest: BigDecimal.BigDecimal;
	/** The goods there by its day, and the goods wanted up to and with it; `null` when the rest is nothing. */
	readonly there: BigDecimal.BigDecimal | null;
	readonly wanted: BigDecimal.BigDecimal | null;
	readonly left: BigDecimal.BigDecimal | null;
	readonly answer: Answer;
	readonly flags: readonly Flag[];
};
/** A line the projection counts on no day: its date has passed, or it names none. It is listed until it has one. */
export type Uncounted = { readonly line: OpenLine; readonly why: 'passed' | 'no_date' };
/** What can be reserved in one region. A `null` key holds stock in a warehouse this workspace does not know. */
export type RegionCount = {
	readonly regionKey: string | null;
	readonly stock: BigDecimal.BigDecimal;
	readonly reserved: BigDecimal.BigDecimal;
	/** Due today there, and not reserved. A delivery that names no warehouse counts in every region. */
	readonly due: BigDecimal.BigDecimal;
	/** `stock - reserved - due`. Below zero nothing can be reserved. */
	readonly available: BigDecimal.BigDecimal;
};
/** The two running totals at the end of one day: the goods there by then, and the goods wanted by then. */
export type Step = {
	readonly day: PlainDate;
	readonly there: BigDecimal.BigDecimal;
	readonly wanted: BigDecimal.BigDecimal;
};
/** What audited documents move on a day still to come, though the stock has it already: a delivery is negative. */
export type DatedAhead = { readonly day: PlainDate; readonly quantity: BigDecimal.BigDecimal };
export type Projection = {
	/** Every quantity could be read in the stock's unit, and the stock itself is known. */
	readonly known: boolean;
	/** The stock itself is known, whatever the lines say. */
	readonly stocked: boolean;
	readonly stock: BigDecimal.BigDecimal;
	readonly reserved: BigDecimal.BigDecimal;
	readonly due: BigDecimal.BigDecimal;
	readonly regions: readonly RegionCount[];
	/** Every sales line from today on that still wants goods, in the order the list is walked. */
	readonly deliveries: readonly Delivery[];
	readonly arrivals: readonly Arrival[];
	/** Today, and each later day on which something moves: whatever is asked of a day is read from here. */
	readonly steps: readonly Step[];
	readonly dated_ahead: readonly DatedAhead[];
	readonly uncounted: readonly Uncounted[];
};

export type ProjectionInput = {
	readonly today: PlainDate;
	/** Kingdee's stock by region, in `unit`; `null` before its first read. */
	readonly stock: ReadonlyMap<string | null, BigDecimal.BigDecimal> | null;
	readonly unit: string | null;
	readonly lines: readonly OpenLine[];
	/** Purchases not yet in Kingdee count too, to see what they would change. */
	readonly includeDraftPurchases?: boolean;
	/** It moves the days' balances and no answer: what can still ship goes by the stock now, as Kingdee's own audit does. */
	readonly datedAhead?: readonly DatedAhead[];
};

type Placed = Pick<Delivery, 'day' | 'line'>;
const numbers = new Intl.Collator('en', { numeric: true });
/**
 * Who comes first on one day: the order written first, by the date on it, then by when it was first stored here, then by
 * its number, which tells apart the orders one read of Kingdee brought in together. An order with no date here, which
 * only Kingdee holds, comes after those that have one.
 */
const inLine = Order.combineAll([
	Order.mapInput(Order.String, ({ day }: Placed) => day),
	Order.mapInput(Order.String, ({ line }: Placed) => line.orderedOn ?? '9999-12-31'),
	Order.mapInput(Order.String, ({ line }: Placed) => line.createdAt),
	Order.make<Placed>((a, b) =>
		Order.Number(
			numbers.compare(
				a.line.kind === 'order' ? a.line.orderNumber : '',
				b.line.kind === 'order' ? b.line.orderNumber : ''
			),
			0
		)
	),
	Order.mapInput(Order.String, ({ line }: Placed) => line.lineId)
]);

/**
 * The projection of one product over all regions, from today on: for every delivery, whether goods will be there on its
 * day. It is worked out from the inputs alone and keeps nothing, so the same inputs always give the same answers.
 *
 * It starts from the stock Kingdee holds now, which already tells what became of every earlier order. So a sale or a
 * purchase whose date has passed is not counted, nor is what it had reserved; it is listed until it has a new date. One
 * that names no date is not counted on any day either, today included: it is listed until it has one.
 *
 * Reserved goods come out first. The deliveries that still want goods are walked once, by day, then in the order their
 * orders were written (`inLine`), with two running totals that only grow: the goods there by that day (stock that is not
 * reserved and every purchase due by then) and the goods wanted so far.
 */
export function project(input: ProjectionInput): Projection {
	const { today, unit } = input;
	const stocked = input.stock !== null && unit !== null;
	let known = stocked;
	const inUnit = (quantity: string, from: string) =>
		unit ? toBaseQty(quantity, from, unit) : null;

	const wanting: Omit<Delivery, 'there' | 'wanted' | 'left' | 'answer'>[] = [];
	const coming: Omit<Arrival, 'there'>[] = [];
	const uncounted: Uncounted[] = [];
	for (const line of input.lines) {
		const buys = line.direction === 'purchasing';
		const open = inUnit(line.openQty, line.unit);
		if (open !== null && !BigDecimal.isPositive(open)) continue;
		if (buys && !line.linked && !input.includeDraftPurchases) continue;
		const { date } = line;
		if (date === null) {
			uncounted.push({ line, why: 'no_date' });
			continue;
		}
		const kept = inUnit(line.reserved, line.unit);
		const wants = open ?? ZERO;
		const reserved = line.regionKey === null ? ZERO : least(over(kept ?? ZERO), wants);
		const state = deliveryState(
			{ quantity: wants, shipped: ZERO, reserved, date, held: line.held, ended: false },
			today
		);
		if (state === 'passed') {
			uncounted.push({ line, why: 'passed' });
			continue;
		}
		// a quantity that cannot be read leaves the whole product unknown; its delivery is still listed
		if (open === null || kept === null) known = false;
		if (buys) {
			if (open !== null) coming.push({ line, day: date, quantity: open });
			continue;
		}
		wanting.push({
			line,
			state,
			day: date,
			open: wants,
			reserved,
			rest: BigDecimal.subtract(wants, reserved),
			flags: [
				// an order only Kingdee holds names its warehouse in Kingdee
				...(line.regionKey === null && (line.kind === 'others' || line.orderId !== null)
					? (['no_warehouse'] as const)
					: []),
				...(line.unaudited ? (['unaudited'] as const) : []),
				...(line.held ? (['held'] as const) : [])
			]
		});
	}
	coming.sort(inLine);
	wanting.sort(inLine);

	// what is reserved and what is due today, region by region
	const regions = new Map<string | null, Omit<RegionCount, 'regionKey' | 'available'>>(
		[...(input.stock ?? [])].map(([key, stock]) => [key, { stock, reserved: ZERO, due: ZERO }])
	);
	let dueAnywhere = ZERO;
	for (const { line, day, reserved, rest } of wanting) {
		const due = day === today ? rest : ZERO;
		if (line.regionKey === null) {
			dueAnywhere = BigDecimal.sum(dueAnywhere, due);
			continue;
		}
		const at = regions.get(line.regionKey) ?? { stock: ZERO, reserved: ZERO, due: ZERO };
		regions.set(line.regionKey, {
			stock: at.stock,
			reserved: BigDecimal.sum(at.reserved, reserved),
			due: BigDecimal.sum(at.due, due)
		});
	}
	const all = (figure: 'stock' | 'reserved' | 'due') =>
		BigDecimal.sumAll([...regions.values()].map((region) => region[figure]));
	const stock = all('stock');
	const reserved = all('reserved');

	let there = BigDecimal.subtract(stock, reserved);
	const free = there;
	const arrivals = coming.map((arrival): Arrival => {
		there = BigDecimal.sum(there, arrival.quantity);
		return { ...arrival, there };
	});

	// both totals only grow, so the purchases that have come and the one that covers are each found by moving forward
	const deliveries: Delivery[] = [];
	const steps: Step[] = [];
	let wanted = ZERO;
	let come = 0;
	let covers = 0;
	const answered = (
		delivery: (typeof wanting)[number],
		has: BigDecimal.BigDecimal
	): Pick<Delivery, 'there' | 'wanted' | 'left' | 'answer'> => {
		const none = { there: null, wanted: null, left: null };
		if (!known) return { ...none, answer: { kind: 'unknown' } };
		if (!BigDecimal.isPositive(delivery.rest)) return { ...none, answer: { kind: 'reserved' } };
		wanted = BigDecimal.sum(wanted, delivery.rest);
		const left = BigDecimal.subtract(has, wanted);
		if (!BigDecimal.isLessThan(free, wanted))
			return { there: has, wanted, left, answer: { kind: 'ok', on: 'stock' } };
		let leansOn = arrivals[covers];
		while (leansOn && BigDecimal.isLessThan(leansOn.there, wanted)) leansOn = arrivals[++covers];
		return {
			there: has,
			wanted,
			left,
			answer:
				leansOn && !BigDecimal.isNegative(left)
					? {
							kind: 'ok',
							on: 'purchase',
							purchase: leansOn.line.kind === 'order' ? leansOn.line.orderNumber : null,
							due: leansOn.day
						}
					: {
							kind: 'short',
							by: least(BigDecimal.negate(left), delivery.rest),
							until: leansOn?.day ?? null
						}
		};
	};
	for (const day of [
		...new Set([today, ...[...coming, ...wanting].map((row) => row.day)])
	].sort()) {
		while (arrivals[come]?.day === day) come += 1;
		const has = arrivals[come - 1]?.there ?? free;
		for (let next = wanting[deliveries.length]; next?.day === day;) {
			deliveries.push({ ...next, ...answered(next, has) });
			next = wanting[deliveries.length];
		}
		if (known) steps.push({ day, there: has, wanted });
	}

	return {
		known,
		stocked,
		stock,
		reserved,
		due: BigDecimal.sum(all('due'), dueAnywhere),
		regions: [...regions].map(([regionKey, held]): RegionCount => {
			const due = BigDecimal.sum(held.due, dueAnywhere);
			return {
				regionKey,
				stock: held.stock,
				reserved: held.reserved,
				due,
				available: BigDecimal.subtract(BigDecimal.subtract(held.stock, held.reserved), due)
			};
		}),
		deliveries,
		arrivals,
		steps,
		dated_ahead: (input.datedAhead ?? []).filter((moved) => moved.day > today),
		uncounted
	};
}

const leftOf = ({ there, wanted }: Step) => BigDecimal.subtract(there, wanted);
const stepBy = ({ steps }: Projection, day: PlainDate) => steps.findLast((step) => step.day <= day);
/** What documents dated after a day have moved already: a day's balance is the stock now without it. */
export const movedAfter = ({ dated_ahead }: Projection, day: PlainDate) =>
	BigDecimal.sumAll(dated_ahead.flatMap((moved) => (moved.day > day ? [moved.quantity] : [])));
/**
 * What is left at the end of a day: the goods there by then, less all that is wanted, with every document counted on the
 * day it is dated. `null` before today, or unknown.
 */
export const leftBy = (projection: Projection, day: PlainDate) => {
	const step = stepBy(projection, day);
	return step ? BigDecimal.subtract(leftOf(step), movedAfter(projection, day)) : null;
};
/** The first day the product is short, and by how much at the end of it. */
export const firstShort = ({ steps }: Projection) => {
	const step = steps.find((one) => BigDecimal.isNegative(leftOf(one)));
	return step ? { from: step.day, by: BigDecimal.negate(leftOf(step)) } : null;
};

/** What a day ends with (`stock_balance_history`): each passed day that changed, and those around a document dated ahead. */
export type HistoryBalanceRow = {
	readonly region_key: string;
	readonly on_date: PlainDate;
	readonly closing_on_hand: string;
	readonly unit: string | null;
};
export type SupplyPoint = {
	readonly date: PlainDate;
	/** What was in stock at the end of a past day, and what is today. */
	readonly past: number | null;
	/** Everything wanted from today up to this day. */
	readonly needed: number | null;
	/** Stock that is not reserved, and every purchase due up to this day. */
	readonly available: number | null;
};
/**
 * How many days before today Kingdee's books are worked out anew at every read, at the least (`stock-days.ts`): every
 * day of the month Kingdee still has open is, however long ago it began. A page goes back no further than these.
 */
export const BOOK_DAYS = 92;
/**
 * What was in stock at the end of a day that has passed, all regions given together: Kingdee's books, not a projection.
 * A day is read from its own month alone: a region holding goods has a record on the day its month opens, and after it
 * a balance is recorded only when it changes, so the last record of the month up to the day stands, and a region with
 * none held nothing. So `history` needs the day's month and nothing older, however long the books have been kept. It
 * is known up to the last day that has been read; `null` after that.
 */
export const closingOn = (
	history: readonly HistoryBalanceRow[],
	day: PlainDate,
	{
		unit,
		known_through
	}: { readonly unit: string | null; readonly known_through: PlainDate | null }
) => {
	if (known_through === null || day > known_through) return null;
	const month = day.slice(0, 7);
	const last = new Map<string, HistoryBalanceRow>();
	for (const row of history) {
		if (row.on_date > day || row.on_date.slice(0, 7) !== month) continue;
		const at = last.get(row.region_key);
		if (!at || row.on_date > at.on_date) last.set(row.region_key, row);
	}
	if (last.size === 0) return day > PlainDate.addDays(known_through, -BOOK_DAYS) ? ZERO : null;
	let total = ZERO;
	for (const { closing_on_hand, unit: own } of last.values()) {
		const closing = toBaseQty(closing_on_hand, own ?? unit, unit);
		if (closing === null) return null;
		total = BigDecimal.sum(total, closing);
	}
	return total;
};
/**
 * What the documents dated after today have moved already, from the days recorded from today on: each region's last is
 * the stock now, and a day before its first says what the first says. `null` where one cannot be read in the stock's unit.
 */
export const datedAhead = (
	recorded: readonly HistoryBalanceRow[],
	unit: string | null
): readonly DatedAhead[] | null => {
	const moved: DatedAhead[] = [];
	for (const rows of Map.groupBy(recorded, (row) => row.region_key).values()) {
		let before: BigDecimal.BigDecimal | null = null;
		for (const row of rows.toSorted((a, b) => a.on_date.localeCompare(b.on_date))) {
			const closing = toBaseQty(row.closing_on_hand, row.unit ?? unit, unit);
			if (closing === null) return null;
			if (before !== null && !BigDecimal.equals(before, closing))
				moved.push({ day: row.on_date, quantity: BigDecimal.subtract(closing, before) });
			before = closing;
		}
	}
	return moved;
};
const plotted = (value: BigDecimal.BigDecimal) => Number(formatQty(value));
/** The product day by day for a chart: before today what Kingdee's stock was, from today what the projection says. */
export const supplyPoints = (
	projection: Projection,
	range: {
		readonly today: PlainDate;
		readonly unit: string | null;
		readonly ahead: number;
		readonly back: number;
		readonly history: readonly HistoryBalanceRow[];
		readonly known_through: PlainDate | null;
	}
): readonly SupplyPoint[] =>
	projection.known
		? Array.from({ length: range.back + range.ahead + 1 }, (_, index): SupplyPoint => {
				const date = PlainDate.addDays(range.today, index - range.back);
				const past = date < range.today ? closingOn(range.history, date, range) : null;
				const step = stepBy(projection, date);
				const early = movedAfter(projection, date);
				return {
					date,
					past:
						date === range.today
							? plotted(BigDecimal.subtract(projection.stock, early))
							: past && plotted(past),
					needed: step ? plotted(step.wanted) : null,
					available: step ? plotted(BigDecimal.subtract(step.there, early)) : null
				};
			})
		: [];

/** How bad an answer is: a change for the worse is told. */
const rank = (answer: Answer) => (answer.kind === 'short' ? 1 : 0);
/** One delivery whose answer a change moves. */
export type Impact = {
	readonly was: Delivery;
	readonly becomes: Delivery;
	/** It becomes short, or short by more. */
	readonly worse: boolean;
};
/**
 * What a change does to the other deliveries of a product: the projection worked out as things were and as they
 * become, and the rows that differ. A row only one side holds is the change itself, not its impact.
 */
export function impact(was: Projection, becomes: Projection): readonly Impact[] {
	const before = new Map(was.deliveries.map((delivery) => [delivery.line.lineId, delivery]));
	return becomes.deliveries.flatMap((after) => {
		const prior = before.get(after.line.lineId);
		if (!prior || prior.left === null || after.left === null) return [];
		if (BigDecimal.equals(prior.left, after.left) && rank(prior.answer) === rank(after.answer))
			return [];
		return [
			{
				was: prior,
				becomes: after,
				worse:
					after.answer.kind === 'short' &&
					(prior.answer.kind !== 'short' ||
						BigDecimal.isGreaterThan(after.answer.by, prior.answer.by))
			}
		];
	});
}
