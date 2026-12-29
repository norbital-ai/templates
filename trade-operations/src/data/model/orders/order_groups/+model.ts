import { Effect } from 'effect';
import { model } from '@norbital-ai/fuselage';
import { logisticsOrderGroup } from '../../../../service/order_review/+service.js';
import { moved } from '../../../../service/order_notices/+service.js';
import { kingdeeEnded } from '../../../../service/order_state/+service.js';
import {
	OrderNoticeService,
	ordersWithHeaderChangeAt,
	withOrderNotices
} from '../../../../service/order_notices/io.js';

export default model('order_groups', {
	description: 'models.order_groups.description',
	record_label:
		"'B' + string(record.sequence) + ' (' + string(record.estimated_delivery_date) + ')'",
	fields: {
		order: { kind: 'ref', to: 'orders', inverse: 'groups', owned: true },
		sequence: { kind: 'int', min: 1, default: 1 },
		estimated_delivery_date: { kind: 'date' },
		// actual customer arrival / POD date (到货日); workspace-local, never synced back to Kingdee
		arrived_on: { kind: 'date', optional: true },
		// What the Kingdee sync knows the batch by (`groupKey`), whatever date it moves to. Without one, it is its date.
		source_key: { kind: 'text', optional: true, hidden: true }
	},
	queries: {
		default: {
			fields: 'all',
			order: {
				fields: [
					'number',
					'direction',
					'ledger',
					'warehouse',
					'linked',
					'archived',
					'active',
					'owner',
					'owner_name'
				]
			},
			// which batches hold lines: the Kingdee read drops one left empty on a date Kingdee no longer holds
			lines: { fields: ['source_entry_id'] }
		},
		row: { fields: 'all' },
		schedule: {
			fields: ['order', 'sequence', 'estimated_delivery_date'],
			order: {
				fields: [
					'number',
					'direction',
					'ledger',
					'warehouse',
					'linked',
					'active',
					'owner',
					'owner_name'
				]
			}
		},
		logistics: {
			fields: logisticsOrderGroup,
			order: {
				fields: ['number', 'direction', 'ledger', 'warehouse', 'linked', 'active']
			}
		}
	},
	constraints: {
		one_batch_per_date: { unique: ['order', 'estimated_delivery_date'], import_key: true }
	},
	indexes: {
		by_order_date: { on: ['order', 'estimated_delivery_date'] },
		by_date: { on: ['estimated_delivery_date'] }
	},
	create: {
		// `source_key` is the Kingdee read's to give; a batch made here gets its own below
		fields: ['order', 'sequence', 'estimated_delivery_date', 'source_key'],
		transform: function* (changes, ctx) {
			if (ctx.approving) return changes.map(({ set }) => set);
			if (ctx.actor.kind === 'system' && 'sync' in ctx.actor.by)
				return changes.map(({ set }) => set);
			const orderIds = [...new Set(changes.map(({ after }) => after.order))];
			const orders = yield* ctx.query.orders({
				name: 'row',
				where: { id: { in: orderIds } },
				as_of: 'write',
				limit: Math.max(1, orderIds.length)
			});
			const orderById = new Map(orders.rows.map((o) => [o.id, o]));
			for (const [row, { after }] of changes.entries()) {
				const order = orderById.get(after.order);
				if (!order || order.archived) return yield* ctx.refuse('errors.order_archived', { row });
				if (
					!order.linked &&
					order.source_order_key?.startsWith('kingdee:') &&
					ctx.actor.kind !== 'system'
				)
					return yield* ctx.refuse('errors.evidence_sealed', { row });
				if (ctx.actor.kind !== 'system' && kingdeeEnded(order))
					return yield* ctx.refuse('errors.kingdee_ended', { row });
			}
			return changes.map(({ set }) => ({ ...set, source_key: crypto.randomUUID() }));
		}
	},
	update: {
		fields: ['sequence', 'estimated_delivery_date', 'arrived_on'],
		transform: function* (changes, ctx) {
			if (ctx.approving) return changes.map(({ set }) => set);
			if (ctx.actor.kind === 'system' && 'sync' in ctx.actor.by)
				return changes.map(({ set }) => set);
			const orderIds = [...new Set(changes.map(({ before }) => before.order))];
			const orders = yield* ctx.query.orders({
				name: 'row',
				where: { id: { in: orderIds } },
				as_of: 'write',
				limit: Math.max(1, orderIds.length)
			});
			const orderById = new Map(orders.rows.map((o) => [o.id, o]));
			const revived: (typeof changes)[number]['before']['id'][] = [];
			const sets = [];
			for (const [row, { before, set }] of changes.entries()) {
				const order = orderById.get(before.order);
				if (!order || order.archived) return yield* ctx.refuse('errors.order_archived', { row });
				if (
					!order.linked &&
					order.source_order_key?.startsWith('kingdee:') &&
					ctx.actor.kind !== 'system'
				)
					return yield* ctx.refuse('errors.evidence_sealed', { row });
				const dateChanged =
					set.estimated_delivery_date !== undefined &&
					set.estimated_delivery_date !== before.estimated_delivery_date;
				if (ctx.actor.kind !== 'system' && dateChanged && kingdeeEnded(order))
					return yield* ctx.refuse('errors.kingdee_ended', {
						row,
						field: 'estimated_delivery_date'
					});
				if (dateChanged && before.estimated_delivery_date < ctx.today) revived.push(before.id);
				// Kingdee's read knew the batch by the date it leaves
				sets.push(
					dateChanged && before.source_key === null
						? { ...set, source_key: before.estimated_delivery_date }
						: set
				);
			}
			if (revived.length === 0) return sets;
			// a reservation ran out when its batch's date passed: a new date does not bring it back
			const expired = yield* ctx.query.order_lines({
				name: 'row',
				where: { group: { in: revived }, reserved: { gt: '0' } },
				as_of: 'write',
				limit: 10_000
			});
			if (expired.rows.length === 0) return sets;
			return {
				sets,
				with: {
					order_lines: {
						update: expired.rows.map(({ id, revision }) => ({
							target: { id, revision },
							set: { reserved: '0.000' }
						}))
					}
				}
			};
		},
		effect: function* (changes, ctx) {
			const movedGroups = changes.filter(
				({ before, after }) => after.estimated_delivery_date !== before.estimated_delivery_date
			);
			if (movedGroups.length === 0) return;
			const orderIds = [...new Set(movedGroups.map(({ after }) => after.order))];
			const orders = yield* ctx.query.orders({
				name: 'row',
				where: { id: { in: orderIds } },
				limit: orderIds.length
			});
			const firstAt = movedGroups[0]?.after.updated_at;
			const headerEdited =
				firstAt !== undefined
					? yield* ordersWithHeaderChangeAt(ctx, orders.rows, firstAt)
					: new Set<string>();
			const events = movedGroups.flatMap(({ before, after }) => {
				// Skip when synced by `orders.update` in the same transaction (already included in the order's notice).
				if (headerEdited.has(after.order)) return [];
				return [
					{
						action: 'edited' as const,
						order: after.order,
						facts: [moved(before.estimated_delivery_date, after.estimated_delivery_date)],
						recordIds: [after.id, after.order],
						at: after.updated_at
					}
				];
			});
			yield* withOrderNotices(
				ctx,
				Effect.gen(function* () {
					const notices = yield* OrderNoticeService;
					yield* notices.notifyOrders(events);
				})
			);
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			if (ctx.actor.kind === 'system' && 'sync' in ctx.actor.by) return;
			const orderIds = [...new Set(changes.map(({ before }) => before.order))];
			const orders = yield* ctx.query.orders({
				name: 'row',
				where: { id: { in: orderIds } },
				limit: Math.max(1, orderIds.length)
			});
			if (orders.rows.some((o) => o.archived)) return yield* ctx.refuse('errors.order_archived');
			if (ctx.actor.kind !== 'system' && orders.rows.some(kingdeeEnded))
				return yield* ctx.refuse('errors.kingdee_ended');
		}
	}
});
