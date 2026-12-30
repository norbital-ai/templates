// Thin `ctx`-bound order policy, write-guard, and logistics target lookup I/O adapter.
import { Effect } from 'effect';
import type {
	AutomationCtx,
	Clock,
	EffectCtx,
	Id,
	PolicyCtx,
	StoredRow,
	StoredTree,
	WorkspaceQuery
} from '@norbital-ai/fuselage';
import {
	brandHandlers,
	classifyLineTransfer,
	classifyLineUpdatePreflight,
	logisticsAssignments,
	validateLineDeletes,
	validateReleaseReview,
	type OrderScopeRow,
	type ReservedLineChange
} from './+service.js';

type Scope = OrderScopeRow;

const ordersOf = Effect.fnUntraced(function* (
	ctx: { readonly query: WorkspaceQuery['query'] },
	ids: readonly Id<'orders'>[]
) {
	const unique = [...new Set(ids)];
	const orders = yield* ctx.query.orders({
		name: 'row',
		where: { id: { in: unique } },
		limit: Math.max(1, unique.length)
	});
	return orders.rows.length === unique.length ? orders.rows : null;
});

/** Whether every order the batch names is in `scope`. */
export const ordersIn = Effect.fnUntraced(function* (
	ctx: { readonly query: WorkspaceQuery['query'] },
	ids: readonly Id<'orders'>[],
	scope: (order: Scope) => boolean
) {
	const orders = yield* ordersOf(ctx, ids);
	return orders !== null && orders.every(scope);
});

type OrderChange = {
	readonly before: StoredTree<'orders', 'update'>;
	readonly after: Scope;
};

/** Each change stays in `scope` before and after it. */
export const scopedOrders = Effect.fnUntraced(function* (
	changes: readonly OrderChange[],
	ctx: PolicyCtx<'orders', 'update'>,
	scope: (order: Scope) => boolean,
	outside: 'errors.purchasing_scope' | 'errors.sales_scope' | 'errors.manager_own_so_only'
) {
	const away = changes.findIndex(({ before, after }) => !scope(before) || !scope(after));
	return away >= 0 ? yield* ctx.refuse(outside, { row: away }) : ctx.allow();
});

export const assessLineUpdate = Effect.fnUntraced(function* (
	ctx: { readonly query: WorkspaceQuery['query'] },
	changes: readonly ReservedLineChange[],
	own: (order: Scope) => boolean
) {
	const orders = yield* ordersOf(
		ctx,
		changes.map(({ before }) => before.order)
	);
	if (orders === null) return { kind: 'outside' as const };
	const preflight = classifyLineUpdatePreflight(changes, orders, own);
	if (preflight.kind !== 'check_transfer') return preflight;
	const warehouses =
		preflight.warehouseIds.length > 0
			? yield* ctx.query.warehouses({
					name: 'row',
					where: { id: { in: [...preflight.warehouseIds] } },
					limit: preflight.warehouseIds.length
				})
			: { rows: [] };
	return classifyLineTransfer(changes, orders, warehouses.rows);
});

export const review = Effect.fnUntraced(function* (
	ctx: Pick<PolicyCtx<'orders', 'update'>, 'approve'>
) {
	return ctx.approve({
		steps: [
			{ name: 'approvals.manager_review', policy: 'manager', no_approver: 'errors.no_approver' }
		]
	});
});

export const reviewRelease = Effect.fnUntraced(function* (
	changes: readonly {
		readonly before: Pick<StoredRow<'credit_releases'>, 'source_status' | 'approval_status'>;
		readonly after: Pick<StoredRow<'credit_releases'>, 'approval_status'>;
		readonly set: object;
	}[],
	ctx: PolicyCtx<'credit_releases', 'update'>
) {
	const decision = validateReleaseReview(changes);
	if (decision.kind === 'allow') return ctx.allow();
	if (decision.kind === 'refuse')
		return yield* ctx.refuse('errors.credit_release_approval_only', { row: decision.row });
	return yield* review(ctx);
});

export const lineDeletes = Effect.fnUntraced(function* (
	lines: readonly Pick<StoredRow<'order_lines'>, 'order' | 'shipped_quantity'>[],
	ctx: {
		readonly query: WorkspaceQuery['query'];
	} & Pick<AutomationCtx, 'refuse'> &
		Pick<Clock, 'actor'>
) {
	const ids = [...new Set(lines.map((line) => line.order))];
	const orders = yield* ctx.query.orders({
		name: 'row',
		where: { id: { in: ids } },
		limit: Math.max(1, ids.length)
	});
	const isSync = ctx.actor.kind === 'system' && 'sync' in ctx.actor.by;
	const fault = validateLineDeletes(lines, orders.rows, isSync);
	if (fault !== null) return yield* ctx.refuse(fault);
});

/** Who handles each order's logistics: the person it names, else those its lines' brands have. */
export const orderLogisticsTargets = Effect.fnUntraced(function* (
	ctx: Pick<EffectCtx<'orders', 'create'>, 'query'>,
	orders: readonly {
		readonly id: Id<'orders'>;
		readonly logistics_handler: Id<'sys_user'> | null;
	}[]
) {
	const unnamed = orders.flatMap((order) => (order.logistics_handler ? [] : [order.id]));
	const { order_lines, brand_assignments } = unnamed.length
		? yield* Effect.all(
				{
					order_lines: ctx.query.order_lines({
						name: 'brands',
						where: { order: { in: unnamed } },
						limit: 10_000
					}),
					brand_assignments: ctx.query.brand_assignments(logisticsAssignments)
				},
				{ concurrency: 'unbounded' }
			)
		: { order_lines: { rows: [] }, brand_assignments: { rows: [] } };
	const linesOf = Map.groupBy(order_lines.rows, (line) => line.order);
	return new Map<Id<'orders'>, readonly Id<'sys_user'>[]>(
		orders.map(({ id, logistics_handler }) => [
			id,
			logistics_handler
				? [logistics_handler]
				: brandHandlers(
						(linesOf.get(id) ?? []).map(({ product }) => product?.brand ?? null),
						brand_assignments.rows
					).all
		])
	);
});
