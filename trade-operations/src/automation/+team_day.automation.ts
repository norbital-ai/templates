import { automation } from '@norbital-ai/fuselage';
import { soldOrders, tonnesOf } from '../lib/selling-limit.js';
import { plainDecimal } from '../lib/unit-display.js';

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
	run: function* ({ owner, on, order }, ctx) {
		const { sys_user } = yield* ctx.query({
			sys_user: { where: { id: { eq: owner } }, fields: ['team'], limit: 1 }
		});
		const team = sys_user.rows[0]?.team ?? null;
		if (team === null) return { team, sold: '0' };
		const { sys_user: members } = yield* ctx.query({
			sys_user: { where: { team: { eq: team } }, fields: ['team'], limit: 10_000 }
		});
		const { order_lines } = yield* ctx.query({
			order_lines: {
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
				fields: ['quantity', 'unit'],
				limit: 10_000
			}
		});
		return {
			team,
			sold: plainDecimal(tonnesOf(order_lines.rows))
		};
	}
});
