import { automation } from '@norbital-ai/fuselage';
import { soldOrders, tonnesOf } from '../service/reservation/+service.js';
import { plainDecimal } from '../service/quantities/+service.js';

/**
 * What a salesperson's team has sold on a day, for the order form to hold against the team's limit before it is saved: a
 * total alone, since whoever writes an order may not read a colleague's.
 */
export default automation({
	description: 'automations.team_day.description',
	mode: 'call',
	input: {
		owner: { kind: 'ref', to: 'sys_user' },
		on: { kind: 'date' },
		/** The order being changed, which the form counts itself. */
		order: { kind: 'ref', to: 'orders', optional: true }
	},
	output: {
		kind: 'object',
		fields: {
			team: { kind: 'text', optional: true },
			/** In tonnes. */
			sold: { kind: 'text' }
		}
	},
	policies: ['reports'],
	starters: ['manager', 'sales', 'sales_all_orders'],
	run: function* ({ owner, on, order }, ctx) {
		if (ctx.trigger.kind !== 'person' || ctx.starter === null) {
			return yield* ctx.refuse('errors.sales_scope');
		}
		if (
			!ctx.starter.policies.includes('manager') &&
			!ctx.starter.policies.includes('sales_all_orders') &&
			owner !== ctx.starter.id
		) {
			return yield* ctx.refuse('errors.sales_scope');
		}
		const sys_user = yield* ctx.query.sys_user({
			name: 'default',
			where: { id: { eq: owner } },
			limit: 1
		});
		const team = sys_user.rows[0]?.team ?? null;
		if (team === null) return { team, sold: '0' };
		const members = yield* ctx.query.sys_user({
			name: 'default',
			where: { team: { eq: team } },
			limit: 10_000
		});
		const order_lines = yield* ctx.query.order_lines({
			name: 'default',
			omit: ['product', 'order', 'group'],
			where: {
				order: {
					is: {
						...soldOrders(
							members.rows.map(({ id }) => id),
							[on]
						),
						voided: { eq: false },
						...(order ? { id: { ne: order } } : {})
					}
				}
			},
			limit: 10_000
		});
		return {
			team,
			sold: plainDecimal(tonnesOf(order_lines.rows))
		};
	}
});
