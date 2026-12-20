// The days that have passed: what was planned on them and what came of it, and up to which of them the stock is known. It
// is read from what Kingdee posted, never foreseen.
import { PlainDate, type Id, type Row } from '@norbital-ai/fuselage';
import { BigDecimal, DateTime, Duration, Option } from 'effect';
import type { Projection } from './projection.js';
import { addDays, toBaseQty } from './quantities.js';

/** Lines dated before today, or in a part of that: by their batch, or by their order where they have none. */
export const datedBefore = (
	today: PlainDate,
	range: { readonly from: PlainDate; readonly until: PlainDate } | null = null
) => {
	const estimated_delivery_date = {
		lt: range && range.until < today ? range.until : today,
		...(range ? { gte: range.from } : {})
	};
	return {
		or: [
			{ group: { is: { estimated_delivery_date } } },
			{ group: { is_null: true }, order: { is: { estimated_delivery_date } } }
		]
	} as const;
};

/** Every line planned on the past days of a range, of one product or of all: a purchase once it is in Kingdee. */
export const pastLinesRead = (
	today: PlainDate,
	range: { readonly from: PlainDate; readonly until: PlainDate },
	product?: Id<'products'>
) =>
	({
		where: {
			...datedBefore(today, range),
			...(product === undefined ? {} : { product: { eq: product } }),
			order: {
				is: {
					archived: { eq: false },
					voided: { eq: false },
					or: [{ direction: { eq: 'sales' } }, { linked: { eq: true } }]
				}
			}
		},
		fields: ['product', 'unit', 'quantity', 'shipped_quantity', 'line_closed'],
		order: { fields: ['number', 'direction', 'owner_name', 'estimated_delivery_date'] },
		group: { fields: ['sequence', 'label', 'estimated_delivery_date'] },
		order_by: [{ created_at: 'asc' }],
		limit: 10_000
	}) as const;
export type PastLine = Pick<
	Row<'order_lines'>,
	'product' | 'unit' | 'quantity' | 'shipped_quantity' | 'line_closed'
> & {
	readonly order: Pick<Row<'orders'>, 'direction' | 'estimated_delivery_date'> | null;
	readonly group: Pick<Row<'order_groups'>, 'estimated_delivery_date'> | null;
};
/** The day a line was planned on: its batch's, or its order's where it has none. */
export const plannedOn = ({ group, order }: Pick<PastLine, 'group' | 'order'>) =>
	(group ? group.estimated_delivery_date : order?.estimated_delivery_date) ?? null;

export type Outcome = 'fulfilled' | 'part' | 'none' | 'closed';
/** Fulfilled once all of it has moved; a line closed before that wants no more. */
export const outcomeOf = (
	line: Pick<Row<'order_lines'>, 'quantity' | 'shipped_quantity' | 'line_closed'>
): Outcome => {
	const moved = BigDecimal.fromStringUnsafe(line.shipped_quantity ?? '0');
	return BigDecimal.isPositive(moved) &&
		BigDecimal.isGreaterThanOrEqualTo(moved, BigDecimal.fromStringUnsafe(line.quantity))
		? 'fulfilled'
		: line.line_closed
			? 'closed'
			: BigDecimal.isPositive(moved)
				? 'part'
				: 'none';
};

/** The day each line last had goods moved, by the delivery or receipt orders that did it. A return moves nothing. */
export const lastMovedOn = (
	deliveries: readonly Pick<Row<'transactions'>, 'items' | 'issued_on'>[]
): ReadonlyMap<string, PlainDate> => {
	const days = new Map<string, PlainDate>();
	for (const { items, issued_on } of deliveries)
		for (const { order_line_id, quantity } of items ?? []) {
			if (!issued_on || !BigDecimal.isPositive(BigDecimal.fromStringUnsafe(quantity))) continue;
			const last = days.get(order_line_id);
			if (!last || issued_on > last) days.set(order_line_id, issued_on);
		}
	return days;
};

const ZERO = BigDecimal.fromBigInt(0n);
/** How a day's plan stands: still ahead, done, closed before all of it moved, or missed and still to move. */
export type PlanState = 'planned' | 'done' | 'closed' | 'missed';
/** Goods planned to move on one day, in the stock's unit. One line that was missed says so for them all. */
export type Planned = {
	readonly quantity: BigDecimal.BigDecimal;
	readonly state: PlanState;
};
export type DayPlan = { readonly out?: Planned; readonly in?: Planned };
const came = { fulfilled: 'done', closed: 'closed', part: 'missed', none: 'missed' } as const;
const worst = ['missed', 'closed', 'done', 'planned'] as const;
/**
 * One product's plan, day by day on one axis: before today its lines of those days and what came of them, from today on
 * what the projection counts. A day on which nothing is planned has no entry.
 */
export const plannedByDay = (
	{ deliveries, arrivals }: Pick<Projection, 'deliveries' | 'arrivals'>,
	past: readonly Omit<PastLine, 'product'>[],
	unit: string | null
): ReadonlyMap<PlainDate, DayPlan> => {
	const days = new Map<PlainDate, DayPlan>();
	const add = (day: PlainDate, side: 'out' | 'in', { quantity, state }: Planned) => {
		const at = days.get(day)?.[side];
		days.set(day, {
			...days.get(day),
			[side]: at
				? {
						quantity: BigDecimal.sum(at.quantity, quantity),
						state: worst.find((one) => one === at.state || one === state) ?? state
					}
				: { quantity, state }
		});
	};
	for (const line of past) {
		const day = plannedOn(line);
		const quantity = unit && toBaseQty(line.quantity, line.unit, unit);
		if (day && line.order && quantity)
			add(day, line.order.direction === 'sales' ? 'out' : 'in', {
				quantity,
				state: came[outcomeOf(line)]
			});
	}
	for (const { day, open } of deliveries) add(day, 'out', { quantity: open, state: 'planned' });
	for (const { day, quantity } of arrivals) add(day, 'in', { quantity, state: 'planned' });
	return days;
};

/** Longer than one read of the passed days may take. */
const ONE_READ = Duration.minutes(10);
/**
 * The last day whose stock is known: a read of the passed days that completed knows the day before the one it
 * began on. One that ended just after midnight may have begun before it.
 */
export const knownThrough = (read_at: string | null, zone: string | undefined): PlainDate | null =>
	read_at === null
		? null
		: DateTime.make(read_at).pipe(
				Option.map(DateTime.subtractDuration(ONE_READ)),
				Option.flatMap((began) => DateTime.makeZoned(began, { timeZone: zone ?? 'UTC' })),
				Option.map((began) => addDays(PlainDate.unsafe(DateTime.formatIsoDate(began)), -1)),
				Option.getOrNull
			);
