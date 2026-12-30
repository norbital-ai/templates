import { Effect } from 'effect';
import { automation, Instant, type Actor, type Id } from '@norbital-ai/fuselage';
import { parseDecimalUnsafe } from '@norbital-ai/fuselage/pure';
import {
	buildOrderUpdateEffectEvents,
	moved,
	planEditedOrderLineSnapshot,
	type OrderUpdateEffectChange
} from '../service/order_notices/+service.js';
import {
	OrderNoticeService,
	ordersWithHeaderChangeAt,
	withOrderNotices
} from '../service/order_notices/io.js';
import { CreditReleaseLinksService, withCreditReleaseLinks } from '../service/credit_release/io.js';
import { planReservationLoweringUpdates } from '../service/order_lines/+service.js';
import {
	diffSyncedPurchaseLinks,
	planSyncedPurchaseLinkQuery
} from '../service/purchase_link/+service.js';

const actorFor = (fallback: Actor, user: Id<'sys_user'> | null | undefined): Actor =>
	user
		? {
				kind: 'member',
				id: user,
				email: null,
				phone: null,
				external: false,
				teams: [],
				team_path: [],
				admin: false,
				party: null
			}
		: fallback;

const ORDER_UPDATE_ITEM = {
	id: { kind: 'ref', to: 'orders' },
	revision: { kind: 'int' },
	before_owner: { kind: 'ref', to: 'sys_user' },
	after_owner: { kind: 'ref', to: 'sys_user' },
	before_linked: { kind: 'bool' },
	after_linked: { kind: 'bool' },
	before_archived: { kind: 'bool' },
	after_archived: { kind: 'bool' },
	before_ended: { kind: 'bool' },
	after_ended: { kind: 'bool' },
	created_at: { kind: 'text' },
	before_updated_at: { kind: 'text' },
	after_updated_at: { kind: 'text' },
	has_facts: { kind: 'bool' },
	facts: { kind: 'text', many: true }
} as const;

const GROUP_MOVE_ITEM = {
	id: { kind: 'ref', to: 'order_groups' },
	order: { kind: 'ref', to: 'orders' },
	before_date: { kind: 'text', optional: true },
	after_date: { kind: 'text', optional: true },
	updated_at: { kind: 'text' }
} as const;

const LOWER_CAP_ITEM = {
	id: { kind: 'ref', to: 'order_lines' },
	most: { kind: 'text' }
} as const;

/**
 * Privileged follow-ups scheduled from `orders`, `order_groups`, and `order_lines` write effects so writers
 * without full commercial line/purchase-link/reservation grants (e.g. Logistics updating freight or Finance
 * updating estimated payment dates) never attempt unauthorized cross-model reads or writes inside their effect.
 */
export default automation({
	description: 'automations.order_followups.description',
	input: {
		task: {
			kind: 'union',
			by: 'kind',
			arms: {
				orders_updated: {
					actor_user: { kind: 'ref', to: 'sys_user', optional: true },
					items: { kind: 'object', many: true, fields: ORDER_UPDATE_ITEM }
				},
				group_dates_moved: {
					actor_user: { kind: 'ref', to: 'sys_user', optional: true },
					moves: { kind: 'object', many: true, fields: GROUP_MOVE_ITEM }
				},
				reconcile_purchase_links: {
					line_ids: { kind: 'ref', to: 'order_lines', many: true }
				},
				lower_reservations: {
					caps: { kind: 'object', many: true, fields: LOWER_CAP_ITEM }
				},
				sync_credit_release_links: {
					release_ids: { kind: 'ref', to: 'credit_releases', many: true }
				}
			}
		}
	},
	policies: ['kingdee_sync', 'reports'],
	run: function* ({ task }, ctx) {
		switch (task.kind) {
			case 'orders_updated': {
				if (task.items.length === 0) return;
				const updatedOrderIds = task.items.map((item) => item.id);
				const currentLines = yield* ctx.query.order_lines({
					name: 'row',
					where: { order: { in: updatedOrderIds } },
					limit: 10_000
				});
				const endedKingdee = {
					fid: '0',
					reference: '',
					exchange_rate: '1',
					version: '0',
					status: 'void' as const,
					closed: true,
					owner_verified: true
				};
				const changes: readonly OrderUpdateEffectChange[] = task.items.map((item) => ({
					before: {
						id: item.id,
						revision: Math.max(1, item.revision - 1),
						owner: item.before_owner,
						linked: item.before_linked,
						archived: item.before_archived,
						kingdee: item.before_ended ? endedKingdee : null,
						created_at: Instant.unsafe(item.created_at),
						updated_at: Instant.unsafe(item.before_updated_at)
					},
					after: {
						id: item.id,
						revision: item.revision,
						owner: item.after_owner,
						linked: item.after_linked,
						archived: item.after_archived,
						kingdee: item.after_ended ? endedKingdee : null,
						created_at: Instant.unsafe(item.created_at),
						updated_at: Instant.unsafe(item.after_updated_at)
					}
				}));
				const facts = task.items.map((item) => (item.has_facts ? item.facts : null));
				const snap = planEditedOrderLineSnapshot(changes, facts, currentLines.rows);
				const prevLinesRead =
					snap.earliestBefore !== undefined && snap.editedLineIds.length > 0
						? yield* ctx.query.order_lines({
								name: 'row',
								where: { id: { in: [...snap.editedLineIds] } },
								as_of: snap.earliestBefore,
								limit: snap.editedLineIds.length
							})
						: { rows: [] };
				const { events, endedOrderIds } = buildOrderUpdateEffectEvents(
					changes,
					facts,
					currentLines.rows,
					prevLinesRead.rows
				);
				const noticeCtx = { ...ctx, actor: actorFor(ctx.actor, task.actor_user) };
				yield* withOrderNotices(
					noticeCtx,
					Effect.gen(function* () {
						const notices = yield* OrderNoticeService;
						yield* notices.notifyOrders(events);
					})
				);
				if (endedOrderIds.length > 0) {
					const holding = yield* ctx.query.order_lines({
						name: 'row',
						where: { order: { in: [...endedOrderIds] }, reserved: { gt: '0' } },
						limit: 10_000
					});
					if (holding.rows.length > 0)
						yield* ctx.update.order_lines(
							holding.rows.map(({ id, revision }) => ({
								target: { id, revision },
								set: { reserved: '0' }
							}))
						);
				}
				return;
			}
			case 'group_dates_moved': {
				if (task.moves.length === 0) return;
				const orderIds = [...new Set(task.moves.map((m) => m.order))];
				const orders = yield* ctx.query.orders({
					name: 'row',
					where: { id: { in: orderIds } },
					limit: orderIds.length
				});
				const firstAt = task.moves[0]?.updated_at;
				const headerEdited =
					firstAt !== undefined
						? yield* ordersWithHeaderChangeAt(ctx, orders.rows, firstAt)
						: new Set<string>();
				const events = task.moves.flatMap((move) => {
					if (headerEdited.has(move.order)) return [];
					return [
						{
							action: 'edited' as const,
							order: move.order,
							facts: [moved(move.before_date ?? null, move.after_date ?? null)],
							recordIds: [move.id, move.order],
							at: move.updated_at
						}
					];
				});
				const noticeCtx = { ...ctx, actor: actorFor(ctx.actor, task.actor_user) };
				yield* withOrderNotices(
					noticeCtx,
					Effect.gen(function* () {
						const notices = yield* OrderNoticeService;
						yield* notices.notifyOrders(events);
					})
				);
				return;
			}
			case 'reconcile_purchase_links': {
				if (task.line_ids.length === 0) return;
				const lines = (yield* ctx.query.order_lines({
					name: 'row',
					where: { id: { in: [...task.line_ids] } },
					limit: task.line_ids.length
				})).rows;
				if (lines.length === 0) return;
				const orderIds = [...new Set(lines.map((l) => l.order))];
				const orders = (yield* ctx.query.orders({
					name: 'row',
					where: { id: { in: orderIds } },
					limit: orderIds.length
				})).rows;
				const ordersById = new Map(orders.map((o) => [o.id, o]));
				const plan = planSyncedPurchaseLinkQuery(lines, ordersById);
				if (!plan) return;
				const { existing, matchedPos } = yield* Effect.all(
					{
						existing: ctx.query.order_line_purchase_links({
							name: 'row',
							where: { sales_line: { in: plan.lineIds } },
							limit: plan.existingLimit
						}),
						matchedPos:
							plan.poWhere !== null
								? ctx.query.orders({
										name: 'row',
										where: plan.poWhere,
										limit: 500
									})
								: Effect.succeed({ rows: [] })
					},
					{ concurrency: 'unbounded' }
				);
				const poIds = matchedPos.rows.map((po) => po.id);
				const poLines =
					poIds.length > 0
						? (yield* ctx.query.order_lines({
								name: 'row',
								where: { order: { in: poIds } },
								limit: 2000
							})).rows
						: [];
				const { toDelete, toCreate } = diffSyncedPurchaseLinks({
					salesLines: plan.salesLines,
					ordersById,
					existingLinks: existing.rows,
					matchedPos: matchedPos.rows,
					poLines
				});
				const ops = [
					...(toDelete.length > 0 ? [ctx.delete.order_line_purchase_links(toDelete)] : []),
					...(toCreate.length > 0 ? [ctx.create.order_line_purchase_links(toCreate)] : [])
				];
				if (ops.length > 0) yield* ctx.transaction(ops);
				return;
			}
			case 'lower_reservations': {
				if (task.caps.length === 0) return;
				const now = yield* ctx.query.order_lines({
					name: 'row',
					where: { id: { in: task.caps.map(({ id }) => id) } },
					limit: task.caps.length
				});
				const updates = planReservationLoweringUpdates(
					now.rows,
					task.caps.map(({ id, most }) => ({ id, most: parseDecimalUnsafe(most) }))
				);
				if (updates.length > 0) yield* ctx.update.order_lines(updates);
				return;
			}
			case 'sync_credit_release_links': {
				if (task.release_ids.length === 0) return;
				const releases = yield* ctx.query.credit_releases({
					name: 'row',
					where: { id: { in: [...task.release_ids] } },
					limit: task.release_ids.length
				});
				yield* withCreditReleaseLinks(
					ctx,
					Effect.gen(function* () {
						const links = yield* CreditReleaseLinksService;
						yield* links.syncLinks(releases.rows);
					})
				);
				return;
			}
		}
	}
});
