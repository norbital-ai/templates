import { automation } from '@norbital-ai/fuselage';
import { commissionRead, readCommission } from '../lib/monthly-commission.js';
import { staffOf } from '../lib/order-notices.js';
import { firstOfMonth } from '../lib/period.js';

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
	run: function* ({ of, month }, ctx) {
		const { trigger } = ctx;
		if (trigger.kind !== 'person' || trigger.actor.kind !== 'member')
			return yield* ctx.refuse('errors.commission_scope');
		const { id } = trigger.actor;
		if (of === 'everyone') {
			const { sys_user, sys_team } = yield* ctx.query({
				sys_user: { where: { id: { eq: id } }, fields: ['team', 'admin'], limit: 1 },
				sys_team: { fields: ['policies'], limit: 1000 }
			});
			if (
				!sys_user.rows[0]?.admin &&
				staffOf(sys_user.rows, sys_team.rows)('manager', 'finance').length === 0
			)
				return yield* ctx.refuse('errors.commission_scope');
		}
		const period = firstOfMonth(month);
		const request = commissionRead(period);
		const { rows } = yield* readCommission(ctx, request, yield* ctx.query(request), period, {
			owner: of === 'mine' ? id : null
		});
		return { rows: [...rows] };
	}
});
