import { model } from '@norbital-ai/fuselage';
import { firstOfMonth } from '../../../../service/period/+service.js';

/** An exception a manager agreed to: an amount added to, or taken from, one month of one salesperson. */
export default model('commission_overrides', {
	description: 'models.commission_overrides.description',
	record_label: 'record.reason',
	fields: {
		owner: { kind: 'ref', to: 'sys_user' },
		// the first day of the month it is for; a closed month's is paid by the next run
		period: { kind: 'date', precision: 'month' },
		currency: { kind: 'currency' },
		amount: { kind: 'money', currency: 'currency' },
		order: { kind: 'ref', to: 'orders', optional: true, on_delete: 'set_null' },
		reason: { kind: 'text' }
	},
	queries: {
		default: { fields: 'all', owner: { fields: ['name'] }, order: { fields: ['number'] } },
		row: { fields: 'all' }
	},
	constraints: { an_amount: { check: { amount: { ne: '0' } } } },
	indexes: { by_period: { on: ['period'] } },
	create: {
		fields: 'all',
		transform: function* (changes, ctx) {
			const commission_runs = yield* ctx.query.commission_runs({
				name: 'row',
				where: { kind: { eq: 'monthly' } },
				order_by: [{ period: 'asc' }],
				limit: 1
			});
			// a month before commission was first run here is never paid here
			const [first] = commission_runs.rows;
			const early = changes.findIndex(
				({ after }) => first !== undefined && firstOfMonth(after.period) < first.period
			);
			if (early >= 0)
				return yield* ctx.refuse('errors.commission_exception_early', {
					row: early,
					field: 'period'
				});
			return changes.map(({ set, after }) => ({ ...set, period: firstOfMonth(after.period) }));
		}
	},
	// another month, salesperson or currency is another exception
	update: { fields: ['amount', 'order', 'reason'] },
	delete: {}
});
