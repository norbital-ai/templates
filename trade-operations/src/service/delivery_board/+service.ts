// Pure zero-runtime-dep delivery plan board projection, per-warehouse daily balance sweep, and day-figure accounting service.
import {
	DECIMAL_ZERO,
	PlainDate,
	addDecimal,
	cmpDecimal,
	negDecimal,
	subDecimal,
	type Id,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import { outcomeOf, plannedOn, type PastLine, type PastOthers } from '../past_orders/+service.js';
import {
	BOOK_DAYS,
	closingOn,
	leftBy,
	movedAfter,
	type HistoryBalanceRow,
	type OpenLine,
	type Projection,
	type Reason,
	type Risk
} from '../projection/+service.js';
import { regionKeyOf, toBaseQty } from '../quantities/+service.js';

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
	readonly quantity: ScaledDecimal | null;
	/** Portion already reserved in the stock's unit (present on reserved sales deliveries). */
	readonly reserved?: ScaledDecimal;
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
	today: PlainDate,
	regionKey?: string | null
): BoardOrders => {
	const matchesWarehouse = (warehouse: string | null | undefined) =>
		regionKey === undefined || (warehouse ? regionKeyOf({ id: warehouse }) : null) === regionKey;
	const matchesRegion = (key: string | null) => regionKey === undefined || key === regionKey;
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
		if (!day || !line.order || !matchesWarehouse(line.order.warehouse)) continue;
		told.add(line.id);
		on(day, {
			id: line.id,
			of: { kind: 'order', id: line.order.id, number: line.order.number },
			side: line.order.direction === 'sales' ? 'out' : 'in',
			quantity: inUnit(line.quantity, line.unit),
			state: came[outcomeOf(line, today)]
		});
	}
	for (const others of past.others) {
		if (!matchesWarehouse(others.warehouse)) continue;
		on(others.day, {
			id: others.id,
			of: { kind: 'others', lines: others.lines },
			side: others.direction === 'sales' ? 'out' : 'in',
			quantity: unit === null ? null : toBaseQty(others.quantity, others.unit, unit),
			state: came[others.outcome]
		});
	}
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
	for (const { day, line, rest, reserved } of deliveries) {
		if (!matchesRegion(line.regionKey)) continue;
		const item = open(line);
		on(day, {
			...item,
			...(item.quantity === null ? {} : { quantity: rest }),
			...(cmpDecimal(reserved, DECIMAL_ZERO) > 0 ? { reserved } : {})
		});
	}
	for (const { day, line } of arrivals) {
		if (!matchesRegion(line.regionKey)) continue;
		on(day, open(line));
	}
	// a passed line a past day has not told stands on its own day too: the others' a past day tells in sums; a line with
	// no date stands on none
	for (const { line } of uncounted) {
		if (!matchesRegion(line.regionKey)) continue;
		if (line.date === null) undated.push(open(line));
		else if (line.kind === 'order' ? !told.has(line.lineId) : line.date < past.from)
			on(line.date, open(line));
	}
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
	/** When set, scopes balances, steps, and history strictly to one warehouse (`warehouse:<id>` or `null` for unassigned). */
	readonly regionKey?: string | null;
};

/** What a day leaves: in stock by Kingdee's books on a day that has passed, from today on what is not reserved. */
export const balanceOn = (books: Books, today: PlainDate, day: PlainDate) =>
	day < today
		? closingOn(books.history, day, {
				unit: books.unit,
				known_through: books.knownThrough,
				...(books.regionKey !== undefined ? { regionKey: books.regionKey } : {})
			})
		: leftBy(books.projection, day, books.regionKey);

/** How a day changed the balance: what Kingdee moved on it, or what is planned to move; `null` where either end is unknown. */
export const changeOn = (books: Books, today: PlainDate, day: PlainDate) => {
	const before = balanceOn(books, today, PlainDate.addDays(day, -1));
	const after = balanceOn(books, today, day);
	return before && after && subDecimal(after, before);
};

const sumAll = (values: readonly ScaledDecimal[]) => values.reduce(addDecimal, DECIMAL_ZERO);

/** One shown day of a row: the balance it leaves and how it changed the balance, `null` where either is unknown. */
export type RowDay = {
	readonly balance: ScaledDecimal | null;
	readonly change: ScaledDecimal | null;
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
	const { knownThrough, unit, regionKey } = books;
	const hasWarehouseHist = books.history.some((row) => !row.region_key.startsWith('group:'));
	const scopedHistory =
		regionKey !== undefined
			? regionKey === null
				? []
				: books.history.filter((row) => row.region_key === regionKey)
			: hasWarehouseHist
				? books.history.filter((row) => !row.region_key.startsWith('group:'))
				: [...books.history];
	const history = [...scopedHistory].sort((a, b) =>
		a.on_date < b.on_date ? -1 : a.on_date > b.on_date ? 1 : 0
	);
	const steps =
		regionKey === undefined
			? books.projection.steps
			: (books.projection.regions.find((r) => r.regionKey === regionKey)?.steps ??
				(books.projection.known
					? [{ day: today, there: DECIMAL_ZERO, wanted: DECIMAL_ZERO }]
					: []));
	// each region's latest closing in the month of the day reached (the first of a day, as `closingOn` takes it), their
	// sum, and how many of them cannot be read in the stock's unit. A new month starts from nothing: its opening rows say
	// what is held
	const latest = new Map<
		string,
		{ readonly on: PlainDate; readonly closing: ScaledDecimal | null }
	>();
	let month = '';
	let total = DECIMAL_ZERO;
	let unreadable = 0;
	let next = 0;
	let step = -1;
	const balance = (day: PlainDate): ScaledDecimal | null => {
		if (day < today) {
			if (day.slice(0, 7) !== month) {
				month = day.slice(0, 7);
				latest.clear();
				total = DECIMAL_ZERO;
				unreadable = 0;
			}
			for (; next < history.length; next++) {
				const row = history[next];
				if (row === undefined || row.on_date > day) break;
				if (row.on_date.slice(0, 7) !== month) continue;
				const was = latest.get(row.region_key);
				if (was !== undefined && row.on_date <= was.on) continue;
				if (was?.closing === null) unreadable--;
				else if (was !== undefined) total = subDecimal(total, was.closing);
				const closing = toBaseQty(row.closing_on_hand, row.unit ?? unit, unit);
				latest.set(row.region_key, { on: row.on_date, closing });
				if (closing === null) unreadable++;
				else total = addDecimal(total, closing);
			}
			if (knownThrough === null || day > knownThrough || unreadable > 0) return null;
			return latest.size > 0 || day > PlainDate.addDays(knownThrough, -BOOK_DAYS) ? total : null;
		}
		while (steps[step + 1] !== undefined && (steps[step + 1]?.day ?? day) <= day) step++;
		const at = steps[step];
		return at === undefined
			? null
			: subDecimal(subDecimal(at.there, at.wanted), movedAfter(books.projection, day, regionKey));
	};
	let before = balance(PlainDate.addDays(first, -1));
	return dates.map((day) => {
		const after = balance(day);
		const change = before && after && subDecimal(after, before);
		before = after;
		return { balance: after, change };
	});
};

const over = (value: ScaledDecimal) => (cmpDecimal(value, DECIMAL_ZERO) > 0 ? value : DECIMAL_ZERO);

/**
 * A day in figures that add up: the balance before it, less what goes out, plus what comes in, is the balance after.
 * Today also sets aside what is reserved, and what Kingdee moved since yesterday ended went out or came in already. What
 * an audited document dated ahead moves goes out or comes in on its own day.
 */
export type DayFigures =
	| {
			readonly kind: 'past';
			readonly before: ScaledDecimal | null;
			readonly change: ScaledDecimal | null;
			readonly after: ScaledDecimal | null;
	  }
	| {
			readonly kind: 'today';
			readonly before: ScaledDecimal;
			/** Set aside for the deliveries it is reserved for, whatever their day. */
			readonly reserved: ScaledDecimal;
			readonly out: ScaledDecimal;
			readonly in: ScaledDecimal;
			readonly after: ScaledDecimal | null;
	  }
	| {
			readonly kind: 'ahead';
			readonly before: ScaledDecimal | null;
			readonly out: ScaledDecimal;
			readonly in: ScaledDecimal;
			readonly after: ScaledDecimal | null;
	  };

export const dayFigures = (books: Books, today: PlainDate, day: PlainDate): DayFigures => {
	const before = balanceOn(books, today, PlainDate.addDays(day, -1));
	const after = balanceOn(books, today, day);
	if (day < today)
		return {
			kind: 'past',
			before,
			change: before && after && subDecimal(after, before),
			after
		};
	const { projection, regionKey } = books;
	const matches = (key: string | null) => regionKey === undefined || key === regionKey;
	const due = sumAll(
		projection.deliveries.flatMap((one) =>
			one.day === day && matches(one.line.regionKey) ? [one.rest] : []
		)
	);
	const coming = sumAll(
		projection.arrivals.flatMap((one) =>
			one.day === day && one.line.regionKey !== null && matches(one.line.regionKey)
				? [one.quantity]
				: []
		)
	);
	const early = movedAfter(projection, day, regionKey);
	const withMoved = (moved: ScaledDecimal) => ({
		out: addDecimal(due, over(negDecimal(moved))),
		in: addDecimal(coming, over(moved))
	});
	if (day > today)
		return {
			kind: 'ahead',
			before,
			...withMoved(
				subDecimal(movedAfter(projection, PlainDate.addDays(day, -1), regionKey), early)
			),
			after
		};
	const region =
		regionKey === undefined
			? null
			: (projection.regions.find((r) => r.regionKey === regionKey) ?? null);
	const rawStock = regionKey === undefined ? projection.stock : (region?.stock ?? DECIMAL_ZERO);
	const rawReserved =
		regionKey === undefined ? projection.reserved : (region?.reserved ?? DECIMAL_ZERO);
	// yesterday's balance, or what is in stock today where the books were not read through yesterday
	const stock = subDecimal(rawStock, early);
	const start = before ?? stock;
	return {
		kind: 'today',
		before: start,
		reserved: rawReserved,
		...withMoved(subDecimal(stock, start)),
		after
	};
};
