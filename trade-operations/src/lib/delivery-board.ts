// The delivery plan as one board: for each product, the balance each day leaves, how it changed that day, and the orders
// of that day. Every day reads the same way, so a row adds up from left to right: what the day before left, changed by
// what the day moved, is what the day leaves. Before today the balance and its change are Kingdee's books; from today on
// they are the projection's, and today also sets aside what is reserved.
import type { Id, PlainDate } from '@norbital-ai/fuselage';
import { BigDecimal } from 'effect';
import type { Reason, Risk } from './delivery-risks.js';
import { outcomeOf, plannedOn, type PastLine } from './past-orders.js';
import {
	closingOn,
	leftBy,
	type HistoryBalanceRow,
	type OpenLine,
	type Projection
} from './projection.js';
import { addDays, toBaseQty } from './quantities.js';

/** How an order's goods stand on their day, the most pressing first. */
export const itemStates = [
	/** The goods will not be there. */
	'short',
	/** The day has passed and not all of them moved. */
	'late',
	/** It lacks a detail the projection needs. */
	'incomplete',
	'planned',
	/** The day has passed, and it was closed before all of them moved. */
	'closed',
	'done'
] as const;
export type ItemState = (typeof itemStates)[number];
/** One order line: this product on one order. */
export type BoardItem = {
	readonly id: string;
	readonly orderNumber: string;
	readonly orderId: Id<'orders'> | null;
	readonly side: 'out' | 'in';
	/**
	 * In the stock's unit; `null` where it cannot be read in it. From today on, what it takes from the balance on its day:
	 * goods reserved for a delivery left the balance when they were reserved.
	 */
	readonly quantity: BigDecimal.BigDecimal | null;
	readonly state: ItemState;
};

const came = { fulfilled: 'done', closed: 'closed', part: 'late', none: 'late' } as const;
const stateOf = (reason: Reason | undefined): ItemState =>
	reason === undefined
		? 'planned'
		: reason.kind === 'shortage'
			? 'short'
			: reason.kind === 'details'
				? 'incomplete'
				: 'late';

/**
 * One product's days: what was planned on its past days, and what the projection counts from today on. An order whose
 * day has passed and that is still open stands on today as well: it is today's to put right.
 */
export const boardDays = (
	{ deliveries, arrivals, uncounted }: Pick<Projection, 'deliveries' | 'arrivals' | 'uncounted'>,
	past: readonly PastLine[],
	risks: ReadonlyMap<string, Pick<Risk<never>, 'reasons'>>,
	unit: string | null,
	today: PlainDate
): ReadonlyMap<PlainDate, readonly BoardItem[]> => {
	const days = new Map<PlainDate, BoardItem[]>();
	const on = (day: PlainDate, item: BoardItem) => {
		const at = days.get(day);
		if (at) at.push(item);
		else days.set(day, [item]);
	};
	const inUnit = (quantity: string, from: string) =>
		unit === null ? null : toBaseQty(quantity, from, unit);
	for (const line of past) {
		const day = plannedOn(line);
		if (!day || !line.order) continue;
		on(day, {
			id: line.id,
			orderNumber: line.order.number,
			orderId: line.order.id,
			side: line.order.direction === 'sales' ? 'out' : 'in',
			quantity: inUnit(line.quantity, line.unit),
			state: came[outcomeOf(line, today)]
		});
	}
	const open = (line: OpenLine) => ({
		id: line.lineId,
		orderNumber: line.orderNumber,
		orderId: line.orderId,
		side: line.direction === 'sales' ? ('out' as const) : ('in' as const),
		quantity: inUnit(line.openQty, line.unit),
		state: stateOf(risks.get(line.lineId)?.reasons[0])
	});
	for (const { day, line, rest } of deliveries) {
		const item = open(line);
		on(day, item.quantity === null ? item : { ...item, quantity: rest });
	}
	for (const { day, line } of arrivals) on(day, open(line));
	for (const { line } of uncounted) on(today, open(line));
	return days;
};

/** A day's orders in a few words: how many, and how the worst of them stands. */
export type DaySum = { readonly orders: number; readonly state: ItemState };
export const sumDay = (items: readonly BoardItem[] = []): DaySum | null => {
	const state = itemStates.find((one) => items.some((item) => item.state === one));
	return state === undefined
		? null
		: // an order with the product on two lines is one order
			{
				orders: new Set(items.map(({ orderId, orderNumber }) => orderId ?? orderNumber)).size,
				state
			};
};

/** What one product's days are read from: Kingdee's books before today, the projection from today on. */
export type Books = {
	readonly projection: Projection;
	readonly history: readonly HistoryBalanceRow[];
	readonly unit: string | null;
	/** The last day the books were read through. */
	readonly knownThrough: PlainDate | null;
};
/** What a day leaves: in stock by Kingdee's books on a day that has passed, from today on what is not reserved. */
export const balanceOn = (books: Books, today: PlainDate, day: PlainDate) =>
	day < today
		? closingOn(books.history, day, { unit: books.unit, known_through: books.knownThrough })
		: leftBy(books.projection, day);
/** How a day changed the balance: what Kingdee moved on it, or what is planned to move; `null` where either end is unknown. */
export const changeOn = (books: Books, today: PlainDate, day: PlainDate) => {
	const before = balanceOn(books, today, addDays(day, -1));
	const after = balanceOn(books, today, day);
	return before && after && BigDecimal.subtract(after, before);
};

const ZERO = BigDecimal.fromBigInt(0n);
const over = (value: BigDecimal.BigDecimal) => BigDecimal.max(value, ZERO);
/**
 * A day in figures that add up: the balance before it, less what goes out, plus what comes in, is the balance after.
 * Today also sets aside what is reserved, and what Kingdee moved since yesterday ended went out or came in already.
 */
export type DayFigures =
	| {
			readonly kind: 'past';
			readonly before: BigDecimal.BigDecimal | null;
			readonly change: BigDecimal.BigDecimal | null;
			readonly after: BigDecimal.BigDecimal | null;
	  }
	| {
			readonly kind: 'today';
			readonly before: BigDecimal.BigDecimal;
			/** Set aside for the deliveries it is reserved for, whatever their day. */
			readonly reserved: BigDecimal.BigDecimal;
			readonly out: BigDecimal.BigDecimal;
			readonly in: BigDecimal.BigDecimal;
			readonly after: BigDecimal.BigDecimal | null;
	  }
	| {
			readonly kind: 'ahead';
			readonly before: BigDecimal.BigDecimal | null;
			readonly out: BigDecimal.BigDecimal;
			readonly in: BigDecimal.BigDecimal;
			readonly after: BigDecimal.BigDecimal | null;
	  };
export const dayFigures = (books: Books, today: PlainDate, day: PlainDate): DayFigures => {
	const before = balanceOn(books, today, addDays(day, -1));
	const after = balanceOn(books, today, day);
	if (day < today)
		return {
			kind: 'past',
			before,
			change: before && after && BigDecimal.subtract(after, before),
			after
		};
	const { projection } = books;
	const due = BigDecimal.sumAll(
		projection.deliveries.flatMap((one) => (one.day === day ? [one.rest] : []))
	);
	const coming = BigDecimal.sumAll(
		projection.arrivals.flatMap((one) => (one.day === day ? [one.quantity] : []))
	);
	if (day > today) return { kind: 'ahead', before, out: due, in: coming, after };
	// yesterday's balance, or what is in stock now where the books were not read through yesterday
	const start = before ?? projection.stock;
	const moved = BigDecimal.subtract(projection.stock, start);
	return {
		kind: 'today',
		before: start,
		reserved: projection.reserved,
		out: BigDecimal.sum(due, over(BigDecimal.negate(moved))),
		in: BigDecimal.sum(coming, over(moved)),
		after
	};
};
