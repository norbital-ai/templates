import { automation } from '@norbital-ai/fuselage';
import { orderActions } from '../lib/order-notices.js';

/** Keeps what a save did to orders until `order_notices` tells it. The model effects start it, whoever saved. */
export default automation({
	description: 'automations.note_order_changes.description',
	input: {
		by: { kind: 'ref', to: 'sys_user', optional: true },
		notes: {
			kind: 'object',
			many: true,
			fields: {
				action: { kind: 'enum', values: [...orderActions] },
				order: { kind: 'ref', to: 'orders', optional: true },
				release: { kind: 'ref', to: 'credit_releases', optional: true },
				facts: { kind: 'text', many: true },
				former_owner: { kind: 'ref', to: 'sys_user', optional: true },
				named: { kind: 'text', optional: true },
				subject: { kind: 'text', optional: true },
				silent: { kind: 'bool', optional: true }
			}
		}
	},
	// a notice that is not noted is never told: a failed write is tried again
	retry: { attempts: 3 },
	policies: ['reports', 'order_notices'],
	run: function* ({ by, notes }, ctx) {
		const named = [...new Set(notes.flatMap(({ order }) => order ?? []))];
		const { orders } = yield* ctx.query({
			orders: { where: { id: { in: named } }, fields: ['number'], limit: Math.max(1, named.length) }
		});
		// an order deleted since takes its lines' news with it: its own deletion is told
		const there = new Set(orders.rows.map(({ id }) => id));
		const kept = notes.filter(({ order }) => !order || there.has(order));
		if (kept.length > 0)
			yield* ctx.act(
				{
					'order_changes.create': kept.map(
						({ action, order, release, facts, former_owner, named, subject, silent }) => ({
							action,
							by: by ?? null,
							order: order ?? null,
							release: release ?? null,
							facts: [...facts],
							former_owner: former_owner ?? null,
							named: named ?? null,
							subject: subject ?? null,
							silent: silent ?? false
						})
					)
				},
				{ key: `${ctx.trigger.id}:note` }
			);
	}
});
