// The days that have passed: what was planned on them and what came of it, and up to which of them the stock is known. It
// is read from what Kingdee posted, never foreseen.
import { PlainDate, type Id, type ReadAnswer, type Row } from '@norbital-ai/fuselage';
import { BigDecimal, DateTime, Duration, Option } from 'effect';
import { deliveryState } from './delivery-state.js';
import { addDays } from './quantities.js';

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

/** Every line planned, as approved, on the past days of a range, of one product or of all: a purchase once in Kingdee. */
export const pastLinesRead = (
	today: PlainDate,
	range: { readonly from: PlainDate; readonly until: PlainDate },
	product?: Id<'products'>
) =>
	({
		as_of: 'approved',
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
		order: { fields: ['number', 'direction', 'owner_name', 'estimated_delivery_date', 'active'] },
		group: { fields: ['sequence', 'label', 'estimated_delivery_date'] },
		order_by: [{ created_at: 'asc' }],
		limit: 10_000
	}) as const;
/**
 * The same lines in sums alone (`flow`): how many alike, of how much, and how each stood. It is all a reader is told of
 * the lines whose orders they may not open, and it holds their own too, which `pastOthersOf` takes back out.
 */
export const pastOthersRead = (...asked: Parameters<typeof pastLinesRead>) =>
	({
		order_lines: {
			output: 'flow',
			as_of: 'approved',
			where: pastLinesRead(...asked).where,
			aggregate: {
				by: [
					'product',
					'unit',
					'quantity',
					'shipped_quantity',
					'line_closed',
					'order.direction',
					'order.active',
					'order.estimated_delivery_date',
					'group.estimated_delivery_date'
				]
			},
			limit: 10_000
		}
	}) as const;
type PastOthersRow = ReadAnswer<ReturnType<typeof pastOthersRead>>['order_lines']['rows'][number];
export type PastLine = Pick<
	Row<'order_lines'>,
	'id' | 'product' | 'unit' | 'quantity' | 'shipped_quantity' | 'line_closed'
> & {
	readonly order: Pick<
		Row<'orders'>,
		'id' | 'number' | 'direction' | 'estimated_delivery_date' | 'active'
	> | null;
	readonly group: Pick<Row<'order_groups'>, 'estimated_delivery_date'> | null;
};
/** The day a line was planned on: its batch's, or its order's where it has none. */
export const plannedOn = ({ group, order }: Pick<PastLine, 'group' | 'order'>) =>
	(group ? group.estimated_delivery_date : order?.estimated_delivery_date) ?? null;

const ZERO = BigDecimal.fromBigInt(0n);
export type Outcome = 'fulfilled' | 'part' | 'none' | 'closed';
type Planned = {
	readonly quantity: string;
	readonly shipped_quantity: string | null;
	readonly line_closed: boolean | null;
	/** Its order is open still. */
	readonly active: boolean;
	readonly date: PlainDate | null;
};
const outcome = (line: Planned, today: PlainDate): Outcome => {
	const shipped = BigDecimal.fromStringUnsafe(line.shipped_quantity ?? '0');
	const state = deliveryState(
		{
			quantity: BigDecimal.fromStringUnsafe(line.quantity),
			shipped,
			reserved: ZERO,
			date: line.date,
			held: false,
			ended: line.line_closed === true || !line.active
		},
		today
	);
	if (state === 'shipped') return 'fulfilled';
	if (state === 'cancelled') return 'closed';
	return BigDecimal.isPositive(shipped) ? 'part' : 'none';
};
/** Fulfilled once all of it has moved; a line or an order closed before that wants no more. */
export const outcomeOf = (
	line: Pick<PastLine, 'quantity' | 'shipped_quantity' | 'line_closed' | 'group' | 'order'>,
	today: PlainDate
): Outcome =>
	outcome({ ...line, active: line.order?.active !== false, date: plannedOn(line) }, today);

/** Lines of orders the reader may not open, alike on a day that has passed: how many, of how much, what came of them. */
export type PastOthers = {
	readonly id: string;
	readonly product: Id<'products'>;
	readonly direction: 'sales' | 'purchasing';
	readonly day: PlainDate;
	readonly unit: string;
	readonly lines: number;
	/** Planned, and moved, on all of them together. */
	readonly quantity: BigDecimal.BigDecimal;
	readonly shipped: BigDecimal.BigDecimal;
	readonly outcome: Outcome;
};
/**
 * What the sums (`pastOthersRead`) hold beyond the lines read in full (`pastLinesRead`): the lines of orders the reader
 * may not open. Two live reads may stand a moment apart, so a bucket the full read already emptied is gone.
 */
export const pastOthersOf = (
	sums: readonly PastOthersRow[],
	read: readonly PastLine[],
	today: PlainDate
): readonly PastOthers[] => {
	const same = (value: string | null) =>
		value === null
			? null
			: BigDecimal.format(BigDecimal.normalize(BigDecimal.fromStringUnsafe(value)));
	const bucket = (...key: readonly (string | boolean | null | undefined)[]) =>
		JSON.stringify(key.map((value) => value ?? null));
	const rest = new Map(
		sums.map(({ key, count }) => [
			bucket(
				key.product,
				key.unit,
				same(key.quantity),
				same(key.shipped_quantity),
				key.line_closed,
				key['order.direction'],
				key['order.active'],
				key['order.estimated_delivery_date'],
				key['group.estimated_delivery_date']
			),
			{ key, lines: count }
		])
	);
	for (const line of read) {
		const at = bucket(
			line.product,
			line.unit,
			same(line.quantity),
			same(line.shipped_quantity),
			line.line_closed,
			line.order?.direction,
			line.order?.active,
			line.order?.estimated_delivery_date,
			line.group?.estimated_delivery_date
		);
		const found = rest.get(at);
		if (!found) continue;
		if (found.lines <= 1) rest.delete(at);
		else rest.set(at, { ...found, lines: found.lines - 1 });
	}
	return [...rest].flatMap(([id, { key, lines }]) => {
		const direction = key['order.direction'];
		const day = key['group.estimated_delivery_date'] ?? key['order.estimated_delivery_date'];
		if (!direction || !day) return [];
		const times = BigDecimal.fromBigInt(BigInt(lines));
		const planned = {
			quantity: key.quantity,
			shipped_quantity: key.shipped_quantity,
			line_closed: key.line_closed,
			active: key['order.active'] !== false,
			date: day
		};
		return [
			{
				id: `others:${id}`,
				product: key.product,
				direction,
				day,
				unit: key.unit,
				lines,
				quantity: BigDecimal.multiply(BigDecimal.fromStringUnsafe(key.quantity), times),
				shipped: BigDecimal.multiply(
					BigDecimal.fromStringUnsafe(key.shipped_quantity ?? '0'),
					times
				),
				outcome: outcome(planned, today)
			}
		];
	});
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
