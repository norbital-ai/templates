import { Effect } from 'effect';
import { automation } from '@norbital-ai/fuselage';
import { readCommission } from '../service/commission/io.js';
import { staffOf } from '../service/order_notices/+service.js';
import { firstOfMonth } from '../service/period/+service.js';

/**
 * A month's commission as it stands, for the commission page. What it is worked out with (the rules, and everyone's
 * invoices) is not a salesperson's to read, so it is worked out here and they are told their own alone. Everyone's is
 * told to managers, Finance and administrators.
 */
export default automation({
	description: 'automations.month_commission.description',
	mode: 'call',
	input: {
		of: { kind: 'enum', values: ['mine', 'everyone'], default: 'mine' },
		/** Any day of the month. */
		month: { kind: 'date' }
	},
	output: {
		kind: 'object',
		fields: {
			rows: {
				kind: 'object',
				many: true,
				fields: {
					$id: { kind: 'text' },
					owner_name: { kind: 'text' },
					currency: { kind: 'text' },
					invoices: { kind: 'int' },
					amount: { kind: 'text' },
					unresolved: { kind: 'int' }
				}
			}
		}
	},
	policies: ['reports', 'commission'],
	starters: ['manager', 'finance', 'sales', 'sales_all_orders'],
	run: function* ({ of, month }, ctx) {
		const { trigger } = ctx;
		if (trigger.kind !== 'person' || trigger.actor.kind !== 'member')
			return yield* ctx.refuse('errors.commission_scope');
		const { id } = trigger.actor;
		if (of === 'everyone') {
			const { sys_user, sys_team } = yield* Effect.all(
				{
					sys_user: ctx.query.sys_user({ name: 'default', where: { id: { eq: id } }, limit: 1 }),
					sys_team: ctx.query.sys_team({ name: 'default', limit: 1000 })
				},
				{ concurrency: 'unbounded' }
			);
			if (
				!sys_user.rows[0]?.admin &&
				staffOf(sys_user.rows, sys_team.rows)('manager', 'finance').length === 0
			)
				return yield* ctx.refuse('errors.commission_scope');
		}
		const { rows } = yield* readCommission(ctx, firstOfMonth(month), {
			owner: of === 'mine' ? id : null
		});
		return { rows: [...rows] };
	}
});
