// What a team may sell in a day (`selling_limits`), checked by every save that sells more and told by the order form.
import type { Id, PlainDate, WriteCtx } from '@norbital-ai/fuselage';
import { BigDecimal, Effect } from 'effect';
import { toBaseQty } from './quantities.js';
import { plainDecimal } from './unit-display.js';

const ZERO = BigDecimal.fromBigInt(0n);

/** The teams that have a limit. */
export const sellingLimitsRead = {
	fields: ['team', 'daily_quantity'],
	team: { fields: ['name'] },
	limit: 1000
} as const;
type SellingLimit = {
	readonly team: { readonly id: Id<'sys_team'>; readonly name: string } | null;
	readonly daily_quantity: string;
};

/**
 * What these people sell on these days: every sales order of theirs, approved or waiting for approval, but for an
 * archived one; whoever reads them leaves out what Kingdee has voided. An order counts on its order date, whole,
 * whatever has shipped of it.
 */
export const soldOrders = (owners: readonly Id<'sys_user'>[], days: readonly PlainDate[]) =>
	({
		direction: { eq: 'sales' },
		archived: { eq: false },
		owner: { in: owners },
		ordered_on: { in: days }
	}) as const;

/** What lines come to in tonnes. Goods that are not sold by weight count nothing. */
export const tonnesOf = (
	lines: readonly { readonly quantity: string; readonly unit: string | null }[]
) => BigDecimal.sumAll(lines.map(({ quantity, unit }) => toBaseQty(quantity, unit, 't') ?? ZERO));

/** What is over a team's limit, as `errors.selling_limit` says it; `null` while it is within it. */
export const overLimit = (
	{ team, daily_quantity }: SellingLimit,
	day: PlainDate,
	/** What the team has sold that day but for what is asked, and what is asked, in tonnes. */
	sold: BigDecimal.BigDecimal,
	asked: BigDecimal.BigDecimal
) => {
	const left = BigDecimal.subtract(BigDecimal.fromStringUnsafe(daily_quantity), sold);
	return BigDecimal.isGreaterThan(asked, left)
		? {
				team: team?.name ?? '',
				limit: plainDecimal(BigDecimal.fromStringUnsafe(daily_quantity)),
				day,
				left: plainDecimal(BigDecimal.isPositive(left) ? left : ZERO),
				asked: plainDecimal(asked)
			}
		: null;
};

/** Whose sale a line is, on which day, and how much of what. */
type Sale = {
	readonly owner: Id<'sys_user'>;
	readonly on: PlainDate;
	readonly quantity: string;
	readonly unit: string;
};
/** One sales line as a write leaves it, and as it was: `null` for a new one, or for one of an order that sold nothing. */
export type Selling = Sale & {
	/** Its row in the calling batch, which a refusal points at. */
	readonly row: number;
	readonly line: Id<'order_lines'>;
	readonly was: Sale | null;
};

/**
 * The first team and day that a write takes over the team's limit. Each is judged as the whole write leaves it, and only
 * where that is more than it found: whoever is over a limit that was lowered since may still change a price or sell less.
 */
export const overSellingLimit = Effect.fnUntraced(function* (
	ctx: Pick<WriteCtx<'order_lines'>, 'query'>,
	limits: readonly SellingLimit[],
	written: readonly Selling[]
) {
	if (limits.length === 0 || written.length === 0) return null;
	const { sys_user } = yield* ctx.query({
		sys_user: {
			where: { team: { in: limits.flatMap(({ team }) => team?.id ?? []) } },
			fields: ['team'],
			limit: 10_000
		}
	});
	const teamOf = new Map(sys_user.rows.map(({ id, team }) => [id, team]));
	const theirs = written.filter(({ owner }) => teamOf.has(owner));
	if (theirs.length === 0) return null;
	const days = [...new Set(theirs.map(({ on }) => on))];
	// as the whole save leaves them: it may move an order and change its lines at once
	const { orders } = yield* ctx.query({
		orders: {
			where: soldOrders([...teamOf.keys()], days),
			fields: ['owner', 'ordered_on', 'kingdee'],
			as_of: 'act',
			limit: 10_000
		}
	});
	const sold = orders.rows.filter(({ kingdee }) => kingdee?.status !== 'void');
	const { order_lines } = yield* ctx.query({
		order_lines: {
			where: { order: { in: sold.map(({ id }) => id) } },
			fields: ['order', 'quantity', 'unit'],
			as_of: 'act',
			limit: 10_000
		}
	});
	const orderOf = new Map(sold.map((order) => [order.id, order]));
	const own = new Set(written.map(({ line }) => line));
	const others = order_lines.rows.filter(({ id }) => !own.has(id));
	for (const limit of limits)
		for (const day of days) {
			const on = (sale: Sale | null) =>
				sale !== null && sale.on === day && teamOf.get(sale.owner) === limit.team?.id;
			const leaves = theirs.filter(on);
			const [first] = leaves;
			if (!first) continue;
			const asked = tonnesOf(leaves);
			const before = tonnesOf(written.flatMap(({ was }) => (was && on(was) ? [was] : [])));
			if (!BigDecimal.isGreaterThan(asked, before)) continue;
			const already = tonnesOf(
				others.filter((line) => {
					const order = orderOf.get(line.order);
					return order?.ordered_on === day && teamOf.get(order.owner) === limit.team?.id;
				})
			);
			const values = overLimit(limit, day, already, asked);
			if (values) return { row: first.row, values };
		}
	return null;
});
