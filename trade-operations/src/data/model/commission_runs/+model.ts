import { model } from '@norbital-ai/fuselage';

/** A run is written whole, with what it pays each salesperson and why. */
const statementTree = {
	fields: [
		'owner',
		'currency',
		'invoices',
		'earned',
		'adjustments',
		'carried_in',
		'amount',
		'carried_out',
		'to_recover',
		'unresolved'
	],
	lines: {
		fields: [
			'status',
			'period',
			'subject',
			'reason',
			'order',
			'reference',
			'invoiced_on',
			'product',
			'quantity',
			'unit',
			'currency',
			'floor_net',
			'spread',
			'basis_unit',
			'receipt',
			'due_on',
			'received_on',
			'days_to_pay',
			'received',
			'paid_before',
			'amount'
		]
	}
} as const;

/**
 * One payment of commission. A monthly run pays the month that has ended; an off-cycle run pays only what closed months
 * have come to since. Until it is closed it follows every change to what it is worked out from. Closed, it never
 * changes: a later correction is paid, or taken back, by the next run.
 */
export default model('commission_runs', {
	description: 'models.commission_runs.description',
	record_label: 'record.number',
	fields: {
		number: { kind: 'seq', pattern: 'CR-{yyyy}-{0000}' },
		kind: { kind: 'enum', values: ['monthly', 'off_cycle'], default: 'monthly' },
		// the first day of the month it pays; of the last closed month, off cycle
		period: { kind: 'date', precision: 'month' },
		status: {
			kind: 'state',
			initial: 'preparing',
			states: {
				preparing: { to: ['draft'] },
				draft: { to: ['preparing', 'closed'] },
				closed: { to: [] }
			}
		},
		// who had it prepared, and when
		prepared_by: { kind: 'ref', to: 'sys_user', optional: true },
		prepared_at: { kind: 'instant' },
		note: { kind: 'text', optional: true }
	},
	queries: {
		default: {
			fields: 'all',
			prepared_by: { fields: ['name'] },
			statements: { fields: 'all', owner: { fields: ['name'] } },
			closings: { fields: ['created_at', 'created_by'] }
		},
		row: { fields: 'all' }
	},
	constraints: {
		one_run_a_month: {
			unique: ['period'],
			where: { kind: { eq: 'monthly' } },
			message: 'errors.commission_month_taken'
		},
		closed_run: {
			locked: { status: { eq: 'closed' } },
			message: 'errors.commission_run_closed'
		}
	},
	create: {
		fields: ['kind', 'period', 'prepared_by', 'prepared_at'],
		statements: statementTree
	},
	update: {
		fields: ['status', 'note'],
		statements: statementTree,
		transform: function* (changes) {
			const sets = changes.map(({ set }) => set);
			const closing = changes.flatMap(({ before, after }) =>
				after.status === 'closed' ? [before.id] : []
			);
			if (closing.length === 0) return sets;
			return {
				sets,
				// at once when no approval holds the closing
				on_approved: { commission_closings: { create: closing.map((run) => ({ run })) } }
			};
		}
	},
	delete: {}
});
