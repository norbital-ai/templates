import { model } from '@norbital-ai/fuselage';
import { logisticsOrderGroup } from '../../../../lib/logistics.js';
import { kingdeeEnded } from '../../../../lib/order-review.js';
import { checkOnHand } from '../../../../lib/stock-on-hand.js';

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
			const { orders } = yield* ctx.query({
				orders: {
					where: { id: { in: orderIds } },
					fields: ['archived', 'linked', 'direction', 'kingdee', 'source_order_key'],
					as_of: 'act',
					limit: Math.max(1, orderIds.length)
				}
			});
			const orderById = new Map(orders.rows.map((o) => [o.id, o]));
			const moved: {
				readonly id: (typeof changes)[number]['before']['id'];
				readonly row: number;
			}[] = [];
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
				if (dateChanged && order.direction === 'sales') moved.push({ id: before.id, row });
			}
			// a batch moved into today or tomorrow may not promise more than is on hand once the whole save stands
			if (moved.length > 0 && ctx.actor.kind !== 'system') {
				const { order_lines } = yield* ctx.query({
					order_lines: {
						where: { group: { in: moved.map(({ id }) => id) } },
						fields: ['group', 'product'],
						limit: 10_000
					}
				});
				const refusal = yield* checkOnHand(
					ctx,
					order_lines.rows.flatMap(({ group, product }) =>
						moved.flatMap(({ id, row }) => (id === group ? [{ product, row }] : []))
					)
				);
				if (refusal)
					return yield* ctx.refuse('errors.not_on_hand', {
						field: 'estimated_delivery_date',
						...refusal
					});
			}
			return changes.map(({ set }) => set);
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			if (ctx.actor.kind === 'system' && 'sync' in ctx.actor.by) return;
			const orderIds = [...new Set(changes.map(({ before }) => before.order))];
			const { orders } = yield* ctx.query({
				orders: {
					where: { id: { in: orderIds } },
					fields: ['archived', 'linked', 'direction', 'kingdee'],
					limit: Math.max(1, orderIds.length)
				}
			});
			if (orders.rows.some((o) => o.archived)) return yield* ctx.refuse('errors.order_archived');
			if (ctx.actor.kind !== 'system' && orders.rows.some(kingdeeEnded))
				return yield* ctx.refuse('errors.kingdee_ended');
		}
	}
});
