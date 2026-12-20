// The delivery plan as one board: for each product, what is to move on each day, beneath the balance that day leaves.
// Every order stands on one day, past or ahead: its own, or today where it names none, as the projection counts it.
import type { Id, PlainDate } from '@norbital-ai/fuselage';
import { BigDecimal } from 'effect';
import type { Reason, Risk } from './delivery-risks.js';
import { outcomeOf, plannedOn, type PastLine } from './past-orders.js';
import type { OpenLine, Projection } from './projection.js';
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

/** One product's days: what its past days were about, and what the projection counts from today on. */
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
	const told = new Set<string>();
	for (const line of past) {
		const day = plannedOn(line);
		if (!day || !line.order) continue;
		told.add(line.id);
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
	// a past day the reader may read the orders of has told these already
	for (const { line } of uncounted) if (!told.has(line.lineId)) on(line.date ?? today, open(line));
	return days;
};

/** A day in one line: how many orders, what goes out and comes in, and how the worst of them stands. */
export type DaySum = {
	readonly orders: number;
	readonly out: BigDecimal.BigDecimal;
	readonly in: BigDecimal.BigDecimal;
	readonly state: ItemState;
};
const ZERO = BigDecimal.fromBigInt(0n);
export const sumDay = (items: readonly BoardItem[] = []): DaySum | null => {
	const state = itemStates.find((one) => items.some((item) => item.state === one));
	const moving = (side: BoardItem['side']) =>
		BigDecimal.sumAll(items.flatMap((item) => (item.side === side ? [item.quantity ?? ZERO] : [])));
	return state === undefined
		? null
		: {
				// an order with the product on two lines is one order
				orders: new Set(items.map(({ orderId, orderNumber }) => orderId ?? orderNumber)).size,
				out: moving('out'),
				in: moving('in'),
				state
			};
};
