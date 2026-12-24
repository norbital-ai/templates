// The delivery plan as one board: for each product, the balance each day leaves, how it changed that day, and the orders
// of that day. Every day reads the same way, so a row adds up from left to right: what the day before left, changed by
// what the day moved, is what the day leaves. Before today the balance and its change are Kingdee's books; from today on
// they are the projection's, with every audited document on the day it is dated, and today also sets aside what is
// reserved. An order with no date is on no day: the
// product holds it apart, counted nowhere. The orders a reader may not read count all the same, by how many they are.
import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { BigDecimal } from 'effect';
import type { Reason, Risk } from './delivery-risks.js';
import { outcomeOf, plannedOn, type PastLine, type PastOthers } from './past-orders.js';
import {
	BOOK_DAYS,
	closingOn,
	leftBy,
	movedAfter,
	type HistoryBalanceRow,
	type OpenLine,
	type Projection
} from './projection.js';
import { toBaseQty } from './quantities.js';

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
/** One order line, this product on one order; or the lines of orders the reader may not read, alike. */
export type BoardItem = {
	readonly id: string;
	/** Its order, which the reader may read (`id` is `null` for one only Kingdee holds); or how many lines of others. */
	readonly of:
		| { readonly kind: 'order'; readonly id: Id<'orders'> | null; readonly number: string }
		| { readonly kind: 'others'; readonly lines: number };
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

/** One product's orders on the board: each on its day, and apart those that name none. */
export type BoardOrders = {
	readonly days: ReadonlyMap<PlainDate, readonly BoardItem[]>;
	/** The open lines with no date: on no day, and in no day's balance or change, until they have one. */
	readonly undated: readonly BoardItem[];
};
/**
 * One product's days: what was planned on its past days, and what the projection counts from today on. Every order
 * stands on its own estimated delivery date: one whose day passed without all of it moving stays there, red, and is
 * never carried forward onto a later day. One that names no date stands on no day.
 */
export const boardDays = (
	{ deliveries, arrivals, uncounted }: Pick<Projection, 'deliveries' | 'arrivals' | 'uncounted'>,
	past: {
		/** The lines planned on the past days that are read: those of orders the reader may open, and the others. */
		readonly lines: readonly PastLine[];
		readonly others: readonly PastOthers[];
		/** The first of those days. Before it what passed open stands on its day as the projection lists it. */
		readonly from: PlainDate;
	},
	risks: ReadonlyMap<string, Pick<Risk<never>, 'reasons'>>,
	unit: string | null,
	today: PlainDate
): BoardOrders => {
	const days = new Map<PlainDate, BoardItem[]>();
	const undated: BoardItem[] = [];
	const on = (day: PlainDate, item: BoardItem) => {
		const at = days.get(day);
		if (at) at.push(item);
		else days.set(day, [item]);
	};
	const inUnit = (quantity: string, from: string) =>
		unit === null ? null : toBaseQty(quantity, from, unit);
	const told = new Set<string>();
	for (const line of past.lines) {
		const day = plannedOn(line);
		if (!day || !line.order) continue;
		told.add(line.id);
		on(day, {
			id: line.id,
			of: { kind: 'order', id: line.order.id, number: line.order.number },
			side: line.order.direction === 'sales' ? 'out' : 'in',
			quantity: inUnit(line.quantity, line.unit),
			state: came[outcomeOf(line, today)]
		});
	}
	for (const others of past.others)
		on(others.day, {
			id: others.id,
			of: { kind: 'others', lines: others.lines },
			side: others.direction === 'sales' ? 'out' : 'in',
			quantity: unit === null ? null : toBaseQty(others.quantity, others.unit, unit),
			state: came[others.outcome]
		});
	const open = (line: OpenLine): BoardItem => ({
		id: line.lineId,
		of:
			line.kind === 'order'
				? { kind: 'order', id: line.orderId, number: line.orderNumber }
				: { kind: 'others', lines: line.lines },
		side: line.direction === 'sales' ? 'out' : 'in',
		quantity: inUnit(line.openQty, line.unit),
		state: stateOf(risks.get(line.lineId)?.reasons[0])
	});
	for (const { day, line, rest } of deliveries) {
		const item = open(line);
		on(day, item.quantity === null ? item : { ...item, quantity: rest });
	}
	for (const { day, line } of arrivals) on(day, open(line));
	// a passed line a past day has not told stands on its own day too: the others' a past day tells in sums; a line with
	// no date stands on none
	for (const { line } of uncounted)
		if (line.date === null) undated.push(open(line));
		else if (line.kind === 'order' ? !told.has(line.lineId) : line.date < past.from)
			on(line.date, open(line));
	return { days, undated };
};

/** Which of a product's orders its sheet lists: all of them, one day's, or those with no date. */
export type Showing =
	| { readonly kind: 'all' }
	| { readonly kind: 'day'; readonly day: string }
	| { readonly kind: 'undated' };

/** A day's orders in a few words: how many, and how the worst of them stands. */
export type DaySum = { readonly orders: number; readonly state: ItemState };
export const sumDay = (items: readonly BoardItem[] = []): DaySum | null => {
	const state = itemStates.find((one) => items.some((item) => item.state === one));
	return state === undefined
		? null
		: // an order with the product on two lines is one order; the lines of others are told by how many they are
			{
				orders:
					new Set(items.flatMap(({ of }) => (of.kind === 'order' ? [of.id ?? of.number] : [])))
						.size + items.reduce((sum, { of }) => sum + (of.kind === 'others' ? of.lines : 0), 0),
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
	const before = balanceOn(books, today, PlainDate.addDays(day, -1));
	const after = balanceOn(books, today, day);
	return before && after && BigDecimal.subtract(after, before);
};

const ZERO = BigDecimal.fromBigInt(0n);
/** One shown day of a row: the balance it leaves and how it changed the balance, `null` where either is unknown. */
export type RowDay = {
	readonly balance: BigDecimal.BigDecimal | null;
	readonly change: BigDecimal.BigDecimal | null;
};
/**
 * A row's days in one sweep, each as `balanceOn` and `changeOn` give it: the history and the projection's steps are walked
 * once, in day order, so a row costs the days it shows plus the records behind them, and each cell reads its own day.
 * `dates` run day by day.
 */
export const rowDays = (
	books: Books,
	today: PlainDate,
	dates: readonly PlainDate[]
): readonly RowDay[] => {
	const first = dates[0];
	if (first === undefined) return [];
	const { knownThrough, unit } = books;
	const history = [...books.history].sort((a, b) => a.on_date.localeCompare(b.on_date));
	const steps = books.projection.steps;
	// each region's latest closing in the month of the day reached (the first of a day, as `closingOn` takes it), their
	// sum, and how many of them cannot be read in the stock's unit. A new month starts from nothing: its opening rows say
	// what is held
	const latest = new Map<
		string,
		{ readonly on: PlainDate; readonly closing: BigDecimal.BigDecimal | null }
	>();
	let month = '';
	let total = ZERO;
	let unreadable = 0;
	let next = 0;
	let step = -1;
	const balance = (day: PlainDate): BigDecimal.BigDecimal | null => {
		if (day < today) {
			if (day.slice(0, 7) !== month) {
				month = day.slice(0, 7);
				latest.clear();
				total = ZERO;
				unreadable = 0;
			}
			for (; next < history.length; next++) {
				const row = history[next];
				if (row === undefined || row.on_date > day) break;
				if (row.on_date.slice(0, 7) !== month) continue;
				const was = latest.get(row.region_key);
				if (was !== undefined && row.on_date <= was.on) continue;
				if (was?.closing === null) unreadable--;
				else if (was !== undefined) total = BigDecimal.subtract(total, was.closing);
				const closing = toBaseQty(row.closing_on_hand, row.unit ?? unit, unit);
				latest.set(row.region_key, { on: row.on_date, closing });
				if (closing === null) unreadable++;
				else total = BigDecimal.sum(total, closing);
			}
			if (knownThrough === null || day > knownThrough || unreadable > 0) return null;
			return latest.size > 0 || day > PlainDate.addDays(knownThrough, -BOOK_DAYS) ? total : null;
		}
		while (steps[step + 1] !== undefined && (steps[step + 1]?.day ?? day) <= day) step++;
		const at = steps[step];
		return at === undefined
			? null
			: BigDecimal.subtract(
					BigDecimal.subtract(at.there, at.wanted),
					movedAfter(books.projection, day)
				);
	};
	let before = balance(PlainDate.addDays(first, -1));
	return dates.map((day) => {
		const after = balance(day);
		const change = before && after && BigDecimal.subtract(after, before);
		before = after;
		return { balance: after, change };
	});
};

const over = (value: BigDecimal.BigDecimal) => BigDecimal.max(value, ZERO);
/**
 * A day in figures that add up: the balance before it, less what goes out, plus what comes in, is the balance after.
 * Today also sets aside what is reserved, and what Kingdee moved since yesterday ended went out or came in already. What
 * an audited document dated ahead moves goes out or comes in on its own day.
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
	const before = balanceOn(books, today, PlainDate.addDays(day, -1));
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
	const early = movedAfter(projection, day);
	const withMoved = (moved: BigDecimal.BigDecimal) => ({
		out: BigDecimal.sum(due, over(BigDecimal.negate(moved))),
		in: BigDecimal.sum(coming, over(moved))
	});
	if (day > today)
		return {
			kind: 'ahead',
			before,
			...withMoved(BigDecimal.subtract(movedAfter(projection, PlainDate.addDays(day, -1)), early)),
			after
		};
	// yesterday's balance, or what is in stock today where the books were not read through yesterday
	const stock = BigDecimal.subtract(projection.stock, early);
	const start = before ?? stock;
	return {
		kind: 'today',
		before: start,
		reserved: projection.reserved,
		...withMoved(BigDecimal.subtract(stock, start)),
		after
	};
};
