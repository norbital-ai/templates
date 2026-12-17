import { model, type Id } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { logisticsOrderGroup } from '../../../../lib/logistics.js';
import { kingdeeEnded } from '../../../../lib/order-review.js';
import {
	DEFAULT_RESERVATION_WINDOW_DAYS,
	isWithinReservationWindow
} from '../../../../lib/stock-reservations.js';

export default model('order_groups', {
	description: 'models.order_groups.description',
	record_label:
		"(record.label != null ? record.label : 'B' + string(record.sequence)) + ' (' + string(record.estimated_delivery_date) + ')'",
	fields: {
		order: { kind: 'ref', to: 'orders', inverse: 'groups', owned: true },
		sequence: { kind: 'int', min: 1, default: 1 },
		label: { kind: 'text', optional: true },
		estimated_delivery_date: { kind: 'date' },
		notes: { kind: 'text', optional: true }
	},
	outputs: {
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
		schedule: {
			fields: ['order', 'sequence', 'label', 'estimated_delivery_date'],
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
		fields: ['order', 'sequence', 'label', 'estimated_delivery_date', 'notes'],
		transform: function* (changes, ctx) {
			if (ctx.approving) return changes.map(({ set }) => set);
			if (ctx.actor.kind === 'system' && 'sync' in ctx.actor.by)
				return changes.map(({ set }) => set);
			const orderIds = [...new Set(changes.map(({ after }) => after.order))];
			const { orders } = yield* ctx.query({
				orders: {
					where: { id: { in: orderIds } },
					fields: ['archived', 'linked', 'direction', 'kingdee', 'source_order_key'],
					as_of: 'act',
					limit: Math.max(1, orderIds.length)
				}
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
			return changes.map(({ set }) => set);
		}
	},
	update: {
		fields: ['sequence', 'label', 'estimated_delivery_date', 'notes'],
		transform: function* (changes, ctx) {
			if (ctx.approving) return changes.map(({ set }) => set);
			if (ctx.actor.kind === 'system' && 'sync' in ctx.actor.by)
				return changes.map(({ set }) => set);
			const orderIds = [...new Set(changes.map(({ before }) => before.order))];
			const groupIds = changes.map(({ before }) => before.id);
			const { orders, order_lines, commercial_settings } = yield* ctx.query({
				orders: {
					where: { id: { in: orderIds } },
					fields: ['archived', 'linked', 'direction', 'kingdee', 'source_order_key'],
					as_of: 'act',
					limit: Math.max(1, orderIds.length)
				},
				order_lines: {
					where: { group: { in: groupIds }, reserved: { eq: true } },
					fields: ['group', 'revision', 'reserved'],
					limit: 10_000
				},
				commercial_settings: {
					where: { code: { eq: 'default' } },
					fields: ['reservation_window_days'],
					limit: 1
				}
			});
			const orderById = new Map(orders.rows.map((o) => [o.id, o]));
			const reservedByGroup = Map.groupBy(order_lines.rows, (l) => l.group);
			const windowDays =
				commercial_settings.rows[0]?.reservation_window_days ?? DEFAULT_RESERVATION_WINDOW_DAYS;
			const routedForApproval =
				!ctx.admin && ctx.actor.kind === 'member' && !ctx.policies.includes('manager');

			const unreserveUpdates: {
				readonly target: { readonly id: Id<'order_lines'>; readonly revision: number };
				readonly set: { readonly reserved: false };
			}[] = [];

			for (const [row, { before, set, after }] of changes.entries()) {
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
				if (dateChanged) {
					const reservedLines = reservedByGroup.get(before.id) ?? [];
					const movedOutside = !isWithinReservationWindow(
						after.estimated_delivery_date,
						ctx.today,
						windowDays
					);
					if (reservedLines.length > 0 && movedOutside) {
						if (routedForApproval)
							return yield* ctx.refuse('errors.unreserve_before_edit', {
								row,
								field: 'estimated_delivery_date'
							});
						for (const line of reservedLines) {
							unreserveUpdates.push({
								target: { id: line.id, revision: line.revision },
								set: { reserved: false }
							});
						}
					}
				}
			}

			const sets = changes.map(({ set }) => set);
			if (unreserveUpdates.length > 0) {
				return {
					sets,
					with: { order_lines: { update: unreserveUpdates } }
				};
			}
			return sets;
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			if (ctx.actor.kind === 'system' && 'sync' in ctx.actor.by) return;
			const orderIds = [...new Set(changes.map(({ before }) => before.order))];
			const groupIds = changes.map(({ before }) => before.id);
			const [{ orders }, { order_lines }] = yield* Effect.all(
				[
					ctx.query({
						orders: {
							where: { id: { in: orderIds } },
							fields: ['archived', 'linked', 'direction', 'kingdee'],
							limit: Math.max(1, orderIds.length)
						}
					}),
					ctx.query({
						order_lines: {
							where: { group: { in: groupIds } },
							fields: ['group', 'reserved'],
							limit: 10_000
						}
					})
				],
				{ concurrency: 'unbounded' }
			);
			if (orders.rows.some((o) => o.archived)) return yield* ctx.refuse('errors.order_archived');
			if (ctx.actor.kind !== 'system' && orders.rows.some(kingdeeEnded))
				return yield* ctx.refuse('errors.kingdee_ended');
			if (order_lines.rows.length > 0) return yield* ctx.refuse('errors.group_has_lines');
		}
	}
});
