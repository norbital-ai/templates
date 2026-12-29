// Thin `ctx`-bound reservation guard, selling-limit, and auto-release I/O adapter.
import { Context, Effect, Layer } from 'effect';
import { DECIMAL_ZERO, cmpDecimal, parseDecimalUnsafe } from '@norbital-ai/fuselage/pure';
import type { AutomationCtx, BodyError, Id, WriteCtx } from '@norbital-ai/fuselage';
import type { Staff } from '../order_notices/+service.js';
import { datedBefore } from '../past_orders/+service.js';
import { regionKeyOf } from '../quantities/+service.js';
import { openLinesRead } from '../stock_availability/+service.js';
import { stockReads } from '../stock_availability/io.js';
import type { Finding } from '../warnings/+service.js';
import {
	evaluateReserveStock,
	evaluateReservedGone,
	evaluateSellingLimits,
	evaluateTransferBalance,
	releasedReservationFindings,
	selectLapsedReservations,
	selectReservationsWithoutDo,
	soldOrders,
	validateReservePreflight,
	type Reserving,
	type Selling,
	type SellingLimit
} from './+service.js';

export type { Reserving, Selling };

type ReserveCtx = Pick<WriteCtx<'order_lines'>, 'query' | 'today' | 'now' | 'refuse'>;

const stockOf = (ctx: Pick<ReserveCtx, 'query'>, products: readonly Id<'products'>[]) =>
	Effect.all(stockReads(ctx, products), { concurrency: 'unbounded' });

const resolveBalancedTransfer = Effect.fnUntraced(function* (
	ctx: ReserveCtx,
	rows: readonly Reserving[],
	warehouseIds: readonly Id<'warehouses'>[],
	transferRowIndices: readonly number[]
) {
	const warehouses =
		warehouseIds.length > 0
			? yield* ctx.query.warehouses({
					name: 'row',
					where: { id: { in: [...warehouseIds] } },
					limit: warehouseIds.length
				})
			: { rows: [] };
	const regionMap = new Map(warehouses.rows.map((w) => [w.id, regionKeyOf(w)]));
	const balance = evaluateTransferBalance(
		rows.map((row) => ({
			row: row.row,
			product: row.product,
			regionKey: row.warehouse ? (regionMap.get(row.warehouse) ?? null) : null,
			unit: row.unit,
			before: row.beforeReserved,
			after: row.reserved
		}))
	);
	if (balance.kind === 'invalid')
		return yield* ctx.refuse(balance.key, { row: balance.row, field: 'reserved' });
	return balance.kind === 'balanced' ? new Set(transferRowIndices) : null;
});

export const checkReserve = Effect.fnUntraced(function* (
	ctx: ReserveCtx,
	rows: readonly Reserving[]
) {
	const preflight = validateReservePreflight(rows, ctx.today);
	if (preflight.kind === 'refuse')
		return yield* ctx.refuse(preflight.key, { row: preflight.row, field: 'reserved' });
	const balancedRows =
		preflight.kind === 'check_transfer'
			? yield* resolveBalancedTransfer(
					ctx,
					rows,
					preflight.warehouseIds,
					preflight.transferRowIndices
				)
			: null;
	const holding = rows.filter(
		(row) =>
			!(balancedRows?.has(row.row) ?? false) &&
			cmpDecimal(parseDecimalUnsafe(row.reserved), DECIMAL_ZERO) > 0
	);
	if (holding.length === 0) return;

	const answer = yield* stockOf(ctx, [...new Set(holding.map((row) => row.product))]);
	const refusal = evaluateReserveStock({
		rows,
		holding,
		answer,
		today: ctx.today,
		nowMs: Date.parse(ctx.now)
	});
	if (refusal === null) return;
	if (refusal.key === 'errors.reserve_unavailable')
		return yield* ctx.refuse(refusal.key, {
			row: refusal.row,
			field: 'reserved',
			values: refusal.values
		});
	return yield* ctx.refuse(refusal.key, { row: refusal.row, field: 'reserved' });
});

export const reservedGone = Effect.fnUntraced(function* (
	ctx: Pick<ReserveCtx, 'query' | 'today'> & Pick<AutomationCtx, 'refuse'>,
	held:
		{ readonly orders: readonly Id<'orders'>[] } | { readonly lines: readonly Id<'order_lines'>[] }
) {
	const { where } = openLinesRead;
	const order_lines = yield* ctx.query.order_lines({
		...openLinesRead,
		where:
			'orders' in held
				? { ...where, order: { is: { ...where.order.is, id: { in: held.orders } } } }
				: { ...where, id: { in: held.lines } }
	});
	const holding = order_lines.rows.filter(
		(row) => cmpDecimal(parseDecimalUnsafe(row.reserved), DECIMAL_ZERO) > 0
	);
	if (holding.length === 0) return;
	const answer = yield* stockOf(ctx, [...new Set(holding.map((row) => row.product))]);
	const refusal = evaluateReservedGone({
		holding,
		leaves: order_lines.rows,
		answer,
		held,
		today: ctx.today
	});
	if (refusal === null) return;
	if (refusal.key === 'errors.reserve_stock_gone')
		return yield* ctx.refuse(refusal.key, { values: refusal.values });
	return yield* ctx.refuse(refusal.key, { values: refusal.values });
});

export const overSellingLimit = Effect.fnUntraced(function* (
	ctx: Pick<WriteCtx<'order_lines'>, 'query'>,
	limits: readonly SellingLimit[],
	written: readonly Selling[]
) {
	if (limits.length === 0 || written.length === 0) return null;
	const sys_user = yield* ctx.query.sys_user({
		name: 'default',
		where: { team: { in: limits.flatMap(({ team }) => team?.id ?? []) } },
		limit: 10_000
	});
	const teamOf = new Map(sys_user.rows.map(({ id, team }) => [id, team]));
	const theirs = written.filter(({ owner }) => teamOf.has(owner));
	if (theirs.length === 0) return null;
	const days = [...new Set(theirs.map(({ on }) => on))];
	const orders = yield* ctx.query.orders({
		name: 'row',
		where: soldOrders([...teamOf.keys()], days),
		as_of: 'write',
		limit: 10_000
	});
	const sold = orders.rows.filter(({ kingdee }) => kingdee?.status !== 'void');
	const order_lines = yield* ctx.query.order_lines({
		name: 'row',
		where: { order: { in: sold.map(({ id }) => id) } },
		as_of: 'write',
		limit: 10_000
	});
	return evaluateSellingLimits({
		limits,
		written,
		teamOf,
		soldOrders: sold,
		otherLines: order_lines.rows
	});
});

export type ReservationReleaseCtx = Pick<AutomationCtx, 'query' | 'update' | 'today'>;

export interface ReservationReleaseServiceShape {
	/** Clears reservations whose delivery date has already passed (midnight rollover). */
	readonly releaseLapsed: () => Effect.Effect<number, BodyError>;
	/**
	 * At 08:00, releases reservations on active sales lines due within `thresholdDays` (including overdue)
	 * that have no draft or issued delivery order in Kingdee. Returns structured findings for the morning digest.
	 */
	readonly releaseWithoutDo: (
		thresholdDays: number | null,
		staff: Staff
	) => Effect.Effect<readonly Finding[], BodyError>;
}

export class ReservationReleaseService extends Context.Service<
	ReservationReleaseService,
	ReservationReleaseServiceShape
>()('trade/ReservationReleaseService') {}

const releaseLapsedImpl = (ctx: ReservationReleaseCtx) =>
	Effect.fnUntraced(function* () {
		const lapsed = yield* ctx.query.order_lines({
			name: 'schedule',
			as_of: 'approved',
			where: { reserved: { gt: '0' }, ...datedBefore(ctx.today) },
			limit: 10_000
		});
		if (lapsed.rows.length === 0) return 0;
		const orderIds = [...new Set(lapsed.rows.flatMap(({ order }) => order?.id ?? []))];
		const theirs =
			orderIds.length > 0
				? yield* ctx.query.orders({
						name: 'row',
						where: { id: { in: orderIds } },
						limit: orderIds.length
					})
				: { rows: [] };
		const waiting = new Set(theirs.rows.flatMap((order) => (order.$approval ? [order.id] : [])));
		const clear = selectLapsedReservations(lapsed.rows, waiting);
		if (clear.length > 0)
			yield* ctx.update.order_lines(
				clear.map(({ id, revision }) => ({
					target: { id, revision },
					set: { reserved: '0' }
				}))
			);
		return clear.length;
	});

const readReleaseContext = (
	ctx: ReservationReleaseCtx,
	orderIds: readonly Id<'orders'>[],
	productIds: readonly Id<'products'>[]
) =>
	Effect.all(
		{
			orders:
				orderIds.length > 0
					? ctx.query.orders({
							name: 'row',
							where: { id: { in: [...orderIds] } },
							limit: orderIds.length
						})
					: Effect.succeed({ rows: [] }),
			transactions:
				orderIds.length > 0
					? ctx.query.transactions({
							name: 'row',
							where: {
								order: { in: [...orderIds] },
								kind: { eq: 'delivery' },
								status: { eq: 'draft' }
							},
							limit: 10_000
						})
					: Effect.succeed({ rows: [] }),
			products:
				productIds.length > 0
					? ctx.query.products({
							name: 'row',
							where: { id: { in: [...productIds] } },
							limit: productIds.length
						})
					: Effect.succeed({ rows: [] })
		},
		{ concurrency: 'unbounded' }
	);

const releaseWithoutDoImpl = (ctx: ReservationReleaseCtx) =>
	Effect.fnUntraced(function* (thresholdDays: number | null, staff: Staff) {
		if (thresholdDays === null) return [];
		const reserved = yield* ctx.query.order_lines({
			name: 'schedule',
			as_of: 'approved',
			where: {
				reserved: { gt: '0' },
				order: { is: { direction: { eq: 'sales' }, active: { eq: true } } }
			},
			limit: 10_000
		});
		if (reserved.rows.length === 0) return [];
		const orderIds = [...new Set(reserved.rows.flatMap(({ order }) => order?.id ?? []))];
		const productIds = [...new Set(reserved.rows.map(({ product }) => product))];
		const { orders, transactions, products } = yield* readReleaseContext(ctx, orderIds, productIds);
		const heldOrderIds = new Set(
			orders.rows.flatMap((order) => (order.$approval ? [order.id] : []))
		);
		const onDeliveryOrder = new Set(
			transactions.rows.flatMap(({ items }) =>
				(items ?? []).flatMap((item) => item.order_line_id ?? [])
			)
		);
		const productNames = new Map(products.rows.map(({ id, name }) => [id, name]));
		const toRelease = selectReservationsWithoutDo({
			lines: reserved.rows,
			heldOrderIds,
			onDeliveryOrder,
			today: ctx.today,
			thresholdDays
		});
		if (toRelease.length === 0) return [];
		yield* ctx.update.order_lines(
			toRelease.map(({ id, revision }) => ({
				target: { id, revision },
				set: { reserved: '0' }
			}))
		);
		return releasedReservationFindings(
			toRelease.flatMap((row) =>
				row.order
					? [
							{
								lineId: row.id,
								orderId: row.order.id,
								product: row.product,
								productName: productNames.get(row.product) ?? row.product,
								ownerId: row.order.owner ?? null,
								date: row.dueDate,
								releasedQty: row.reserved,
								unit: row.unit,
								thresholdDays
							}
						]
					: []
			),
			staff
		);
	});

export const ReservationReleaseServiceLive = (ctx: ReservationReleaseCtx) =>
	Layer.succeed(ReservationReleaseService, {
		releaseLapsed: releaseLapsedImpl(ctx),
		releaseWithoutDo: releaseWithoutDoImpl(ctx)
	});

/** Runs a `ReservationReleaseService` program against an automation context. */
export const withReservationRelease = <A, E>(
	ctx: ReservationReleaseCtx,
	program: Effect.Effect<A, E, ReservationReleaseService>
) => Effect.provide(program, ReservationReleaseServiceLive(ctx));
