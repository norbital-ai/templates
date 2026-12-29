// Pure zero-runtime-dep past-order date filtering, fulfilment outcome, bucket subtraction, and last-movement lookup service.
import {
	DECIMAL_ZERO,
	cmpDecimal,
	formatDecimalPlain,
	mulDecimal,
	parseDecimalUnsafe,
	type Id,
	type PlainDate,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import type { Row } from '@norbital-ai/fuselage';
import { deliveryState } from '../delivery_state/+service.js';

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

export type PastLine = Pick<
	Row<'order_lines'>,
	'id' | 'product' | 'unit' | 'quantity' | 'shipped_quantity' | 'line_closed'
> & {
	readonly order:
		| (Pick<Row<'orders'>, 'id' | 'number' | 'direction' | 'estimated_delivery_date' | 'active'> & {
				readonly warehouse?: Id<'warehouses'> | null;
		  })
		| null;
	readonly group: Pick<Row<'order_groups'>, 'estimated_delivery_date'> | null;
};

/** The day a line was planned on: its batch's, or its order's where it has none. */
export const plannedOn = ({ group, order }: Pick<PastLine, 'group' | 'order'>) =>
	(group ? group.estimated_delivery_date : order?.estimated_delivery_date) ?? null;

export type Outcome = 'fulfilled' | 'part' | 'none' | 'closed';

type Planned = {
	readonly quantity: string;
	readonly shipped_quantity: string | null;
	readonly line_closed: boolean | null;
	readonly active: boolean;
	readonly date: PlainDate | null;
};

const outcome = (line: Planned, today: PlainDate): Outcome => {
	const shipped = parseDecimalUnsafe(line.shipped_quantity ?? '0');
	const state = deliveryState(
		{
			quantity: parseDecimalUnsafe(line.quantity),
			shipped,
			reserved: DECIMAL_ZERO,
			date: line.date,
			held: false,
			ended: line.line_closed === true || !line.active
		},
		today
	);
	if (state === 'shipped') return 'fulfilled';
	if (state === 'cancelled') return 'closed';
	return cmpDecimal(shipped, DECIMAL_ZERO) > 0 ? 'part' : 'none';
};

/** Fulfilled once all of it has moved; a line or an order closed before that wants no more. */
export const outcomeOf = (
	line: Pick<PastLine, 'quantity' | 'shipped_quantity' | 'line_closed' | 'group' | 'order'>,
	today: PlainDate
): Outcome =>
	outcome({ ...line, active: line.order?.active !== false, date: plannedOn(line) }, today);

export type PastOthersKey = {
	readonly product: Id<'products'>;
	readonly unit: string;
	readonly quantity: string;
	readonly shipped_quantity: string | null;
	readonly line_closed: boolean | null;
	readonly 'order.direction': 'sales' | 'purchasing' | null;
	readonly 'order.warehouse'?: Id<'warehouses'> | null;
	readonly 'order.active': boolean | null;
	readonly 'order.estimated_delivery_date': PlainDate | null;
	readonly 'group.estimated_delivery_date': PlainDate | null;
};

export type PastOthersRow = {
	readonly key: PastOthersKey;
	readonly count: number;
};

export type PastOthers = {
	readonly id: string;
	readonly product: Id<'products'>;
	readonly warehouse: Id<'warehouses'> | null;
	readonly direction: 'sales' | 'purchasing';
	readonly day: PlainDate;
	readonly unit: string;
	readonly lines: number;
	readonly quantity: ScaledDecimal;
	readonly shipped: ScaledDecimal;
	readonly outcome: Outcome;
};

export const pastOthersOf = (
	sums: readonly PastOthersRow[],
	read: readonly PastLine[],
	today: PlainDate
): readonly PastOthers[] => {
	const same = (value: string | null) =>
		value === null ? null : formatDecimalPlain(parseDecimalUnsafe(value));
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
				key['order.warehouse'],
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
			line.order?.warehouse,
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
		const times: ScaledDecimal = { value: BigInt(lines), scale: 0 };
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
				warehouse: key['order.warehouse'] ?? null,
				direction,
				day,
				unit: key.unit,
				lines,
				quantity: mulDecimal(parseDecimalUnsafe(key.quantity), times),
				shipped: mulDecimal(parseDecimalUnsafe(key.shipped_quantity ?? '0'), times),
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
			if (!issued_on || cmpDecimal(parseDecimalUnsafe(quantity), DECIMAL_ZERO) <= 0) continue;
			const last = days.get(order_line_id);
			if (!last || issued_on > last) days.set(order_line_id, issued_on);
		}
	return days;
};

/** Query spec for lines planned on past days (sales or linked purchases). */
export const pastLinesRead = (
	today: PlainDate,
	range: { readonly from: PlainDate; readonly until: PlainDate },
	product?: Id<'products'>
) =>
	({
		name: 'past',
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
		order_by: [{ created_at: 'asc' }],
		limit: 10_000
	}) as const;

/** Aggregate query spec for past lines across orders the reader may not open individually. */
export const pastOthersRead = (...asked: Parameters<typeof pastLinesRead>) =>
	({
		name: 'flow',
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
				'order.warehouse',
				'order.active',
				'order.estimated_delivery_date',
				'group.estimated_delivery_date'
			]
		},
		limit: 10_000
	}) as const;
