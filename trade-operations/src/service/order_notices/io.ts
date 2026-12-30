// Thin `ctx`-bound Effect service and label reader for real-time order & credit-release notifications.
import { Context, Effect, Layer } from 'effect';
import {
	Instant,
	type AutomationCtx,
	type BodyError,
	type EffectCtx,
	type Id,
	type Row
} from '@norbital-ai/fuselage';
import { orderLogisticsTargets } from '../order_review/io.js';
import {
	buildCreditReleaseNotices,
	buildOrderNotices,
	buildOrderStandings,
	byOf,
	changedHeaderOrderIds,
	excludedApprovalParticipants,
	membersByRole,
	orderBadges,
	orderLabel,
	orderTitle,
	type CreditReleaseEvent,
	type DirectOrderEvent,
	type RoleMembers
} from './+service.js';

export { orderBadges, orderTitle };
export type { CreditReleaseEvent, DirectOrderEvent };

type Member = Id<'sys_user'>;
type Named = Pick<
	Row<'orders'>,
	'number' | 'direction' | 'party_name' | 'owner' | 'owner_name' | 'logistics_handler'
>;

const isOrderId = (value: unknown): value is Id<'orders'> =>
	typeof value === 'string' && value.length > 0;

/** Each order's structured label in a notice. */
export const orderLabels = Effect.fnUntraced(function* (
	ctx: Pick<AutomationCtx, 'query'>,
	orders: readonly (Named & { readonly id: Id<'orders'> })[],
	users: readonly Pick<Row<'sys_user'>, 'id' | 'name'>[]
) {
	const handlers = yield* orderLogisticsTargets(ctx, orders);
	const names = new Map(users.map(({ id, name }) => [id, name]));
	return new Map(
		orders.map((order) => [
			order.id,
			orderLabel(
				{ ...order, owner_name: names.get(order.owner) ?? order.owner_name },
				(handlers.get(order.id) ?? []).flatMap((id) => names.get(id) ?? [])
			)
		])
	);
});

export type OrderNoticeCtx = Pick<
	EffectCtx<'orders', 'create'>,
	'actor' | 'query' | 'notify' | 'now'
>;

/**
 * Returns the subset of `orders` that had a commercial header term modified in the exact transaction at `at`.
 * Child model effects (`order_groups`, `order_lines`) call this to avoid duplicating edits already merged
 * into `orders.update.effect`, while never skipping standalone line/batch edits where only order rollups moved.
 */
export const ordersWithHeaderChangeAt = Effect.fnUntraced(function* (
	ctx: Pick<EffectCtx<'orders', 'create'>, 'query'>,
	orders: readonly Row<'orders'>[],
	at: string
): Effect.fn.Return<ReadonlySet<Id<'orders'>>, BodyError> {
	const candidates = orders.filter(
		(order) => order.revision > 1 && order.updated_at === at && order.created_at < at
	);
	const atMs = Date.parse(at);
	if (candidates.length === 0 || Number.isNaN(atMs)) return new Set();
	const prev = yield* ctx.query.orders({
		name: 'row',
		where: { id: { in: candidates.map((o) => o.id) } },
		as_of: Instant.unsafe(new Date(atMs - 1).toISOString()),
		limit: candidates.length
	});
	return changedHeaderOrderIds(candidates, new Map(prev.rows.map((o) => [o.id, o])));
});

const resolveExcludedParticipants = Effect.fnUntraced(function* (
	ctx: OrderNoticeCtx,
	models: readonly ('orders' | 'order_lines' | 'order_groups' | 'credit_releases')[],
	recordIds: readonly string[]
) {
	const writer = byOf(ctx.actor);
	if (!writer || recordIds.length === 0) return new Set<Member>(writer ? [writer] : []);
	const emptyRequests: readonly {
		readonly requester: string;
		readonly closed_by: string | null;
		readonly closed_at: string | null;
		readonly $records: readonly string[];
	}[] = [];
	const requests = yield* ctx.query
		.approval_request({
			name: 'default',
			where: { status: { eq: 'Approved' }, model: { in: [...models] } },
			order_by: { closed_at: 'desc' },
			limit: 20
		})
		.pipe(
			Effect.catchTag('ReadFailed', (error) =>
				Effect.logWarning('OrderNoticeService: approval_request lookup unavailable', {
					error
				}).pipe(Effect.as({ rows: emptyRequests }))
			)
		);
	return excludedApprovalParticipants(
		requests.rows,
		new Set(recordIds),
		writer,
		Date.parse(ctx.now)
	);
});

const resolveRoleMembers = Effect.fnUntraced(function* (
	ctx: OrderNoticeCtx,
	includeFinance: boolean
): Effect.fn.Return<RoleMembers | null, BodyError> {
	return yield* Effect.gen(function* () {
		const teams = yield* ctx.query.sys_team({ name: 'default', limit: 200 });
		const policies = includeFinance
			? ['manager', 'logistics', 'finance']
			: ['manager', 'logistics'];
		const relevantTeams = teams.rows
			.filter((t) => policies.some((p) => t.policies.includes(p)))
			.map((t) => t.id);
		if (relevantTeams.length === 0) return membersByRole(teams.rows, [], includeFinance);
		const users = yield* ctx.query.sys_user({
			name: 'default',
			where: { active: { eq: true }, team: { in: relevantTeams } },
			limit: 500
		});
		return membersByRole(teams.rows, users.rows, includeFinance);
	}).pipe(
		Effect.catchTag('ReadFailed', (error) =>
			Effect.logWarning('OrderNoticeService: role member lookup unavailable', { error }).pipe(
				Effect.as(null)
			)
		)
	);
});

export interface OrderNoticeServiceShape {
	readonly notifyOrders: (events: readonly DirectOrderEvent[]) => Effect.Effect<void, BodyError>;
	readonly notifyCreditReleases: (
		events: readonly CreditReleaseEvent[]
	) => Effect.Effect<void, BodyError>;
}

export class OrderNoticeService extends Context.Service<
	OrderNoticeService,
	OrderNoticeServiceShape
>()('trade/OrderNoticeService') {}

const readOrderHandlers = Effect.fnUntraced(function* (
	ctx: OrderNoticeCtx,
	orders: readonly { readonly id: Id<'orders'>; readonly logistics_handler: Member | null }[]
) {
	if (orders.length === 0) return new Map<Id<'orders'>, readonly Member[]>();
	return yield* orderLogisticsTargets(ctx, orders).pipe(
		Effect.catchTag('ReadFailed', (error) =>
			Effect.logWarning('OrderNoticeService: brand logistics lookup unavailable', { error }).pipe(
				Effect.as(
					new Map<Id<'orders'>, readonly Member[]>(
						orders.map((o) => [o.id, o.logistics_handler ? [o.logistics_handler] : []])
					)
				)
			)
		)
	);
});

const readUserNames = Effect.fnUntraced(function* (
	ctx: OrderNoticeCtx,
	userIds: readonly Member[]
) {
	const emptyUsers: readonly { readonly id: Member; readonly name: string }[] = [];
	if (userIds.length === 0) return new Map<Member, string>();
	const usersRead = yield* ctx.query
		.sys_user({
			name: 'default',
			where: { id: { in: [...userIds] } },
			limit: userIds.length
		})
		.pipe(
			Effect.catchTag('ReadFailed', (error) =>
				Effect.logWarning('OrderNoticeService: sys_user lookup unavailable', { error }).pipe(
					Effect.as({ rows: emptyUsers })
				)
			)
		);
	return new Map(usersRead.rows.map(({ id, name }) => [id, name]));
});

const notifyOrdersImpl = (ctx: OrderNoticeCtx) =>
	Effect.fnUntraced(function* (events: readonly DirectOrderEvent[]) {
		if (events.length === 0) return;
		const orderIds = [...new Set(events.flatMap((e) => (e.order ? [e.order] : [])))];
		const recordIds = [...new Set([...orderIds, ...events.flatMap((e) => e.recordIds ?? [])])];
		const { ordersRead, excluded, roles } = yield* Effect.all(
			{
				ordersRead:
					orderIds.length > 0
						? ctx.query.orders({
								name: 'told',
								where: { id: { in: orderIds } },
								limit: orderIds.length
							})
						: Effect.succeed({ rows: [] }),
				excluded: resolveExcludedParticipants(
					ctx,
					['orders', 'order_lines', 'order_groups'],
					recordIds
				),
				roles: resolveRoleMembers(ctx, false)
			},
			{ concurrency: 'unbounded' }
		);
		const handlers = yield* readOrderHandlers(ctx, ordersRead.rows);
		const userIds = [
			...new Set([...ordersRead.rows.map((o) => o.owner), ...[...handlers.values()].flat()])
		];
		const userNames = yield* readUserNames(ctx, userIds);
		const standing = buildOrderStandings(ordersRead.rows, handlers, userNames);
		const notices = buildOrderNotices(ctx.actor, events, standing, { excluded, roles });
		if (notices.length > 0) yield* ctx.notify(notices);
	});

const notifyCreditReleasesImpl = (ctx: OrderNoticeCtx) =>
	Effect.fnUntraced(function* (events: readonly CreditReleaseEvent[]) {
		if (events.length === 0) return;
		const partyIds = [...new Set(events.map(({ release }) => release.party))];
		const releaseIds = [...new Set(events.map(({ release }) => release.id))];
		const orderIds = [
			...new Set(
				events.flatMap(({ deliveries }) =>
					deliveries.flatMap((d) => (d.order !== null && isOrderId(d.order) ? [d.order] : []))
				)
			)
		];
		const emptyOrders: readonly { readonly id: Id<'orders'>; readonly owner: Member }[] = [];
		const { parties, orders, excluded, roles } = yield* Effect.all(
			{
				parties:
					partyIds.length > 0
						? ctx.query.parties({
								name: 'default',
								where: { id: { in: partyIds } },
								limit: partyIds.length
							})
						: Effect.succeed({ rows: [] }),
				orders:
					orderIds.length > 0
						? ctx.query
								.orders({
									name: 'row',
									where: { id: { in: orderIds } },
									limit: orderIds.length
								})
								.pipe(
									Effect.catchTag('ReadFailed', (error) =>
										Effect.logWarning('OrderNoticeService: orders lookup unavailable', {
											error
										}).pipe(Effect.as({ rows: emptyOrders }))
									)
								)
						: Effect.succeed({ rows: emptyOrders }),
				excluded: resolveExcludedParticipants(ctx, ['credit_releases'], releaseIds),
				roles: resolveRoleMembers(ctx, true)
			},
			{ concurrency: 'unbounded' }
		);
		const notices = buildCreditReleaseNotices(
			ctx.actor,
			events,
			new Map(parties.rows.map(({ id, name }) => [id, name])),
			new Map(orders.rows.map(({ id, owner }) => [id, owner])),
			{ excluded, roles }
		);
		if (notices.length > 0) yield* ctx.notify(notices);
	});

export const OrderNoticeServiceLive = (ctx: OrderNoticeCtx) =>
	Layer.succeed(OrderNoticeService, {
		notifyOrders: notifyOrdersImpl(ctx),
		notifyCreditReleases: notifyCreditReleasesImpl(ctx)
	});

/** Runs an `OrderNoticeService` program against a model `effect` (or automation) context. */
export const withOrderNotices = <A, E>(
	ctx: OrderNoticeCtx,
	program: Effect.Effect<A, E, OrderNoticeService>
) => Effect.provide(program, OrderNoticeServiceLive(ctx));
