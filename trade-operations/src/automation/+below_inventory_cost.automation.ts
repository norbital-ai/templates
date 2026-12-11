import { automation } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { purchaseLotCostRead } from '../lib/lot-cost.js';
import { belowInventoryCost, quotationCostRead } from '../lib/quotation.js';

/**
 * Checks whether any line of a draft sales order is priced below its product's remaining
 * inventory cost, returning only product names so staff without cost access get the
 * warning without ever seeing purchase cost figures.
 */
export default automation({
	description: 'automations.below_inventory_cost.description',
	mode: 'call',
	input: {
		order: { kind: 'ref', to: 'orders' }
	},
	output: {
		kind: 'object',
		fields: {
			products: { kind: 'text', many: true }
		}
	},
	policies: ['manager'],
	run: function* (input, ctx) {
		if (ctx.trigger.kind !== 'person') return yield* ctx.refuse('errors.sales_scope');
		const member =
			ctx.trigger.actor.kind === 'envoy' ? ctx.trigger.actor.linked : ctx.trigger.actor;
		if (member?.kind !== 'member') return yield* ctx.refuse('errors.sales_scope');
		const { orders } = yield* ctx.query({
			orders: {
				where: { id: { eq: input.order } },
				fields: ['revision', 'direction', 'status', 'owner', 'ledger'],
				limit: 1,
				lines: { fields: ['product'] }
			}
		});
		const order = orders.rows[0];
		if (!order) return yield* ctx.refuse('errors.sales_scope');
		if (!member.admin && (order.direction !== 'sales' || order.owner !== member.id))
			return yield* ctx.refuse('errors.sales_scope');
		if (order.direction !== 'sales' || order.status !== 'draft' || order.lines.length === 0)
			return { products: [] };
		const [costAnswer, purchaseAnswer] = yield* Effect.all([
			ctx.query(quotationCostRead(order)),
			ctx.query(purchaseLotCostRead(order.ledger))
		]);
		return {
			products: belowInventoryCost(costAnswer, purchaseAnswer.source_lot_costs.rows[0])
		};
	}
});
