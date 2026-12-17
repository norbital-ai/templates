import { model } from '@norbital-ai/fuselage';

/** Monthly statements approved before commission became one table. Kept as a record; nothing writes them now. */
export default model('commission_statements', {
	description: 'models.commission_statements.description',
	record_label: 'record.number',
	fields: {
		owner: { kind: 'ref', to: 'sys_user' },
		acknowledged_by: { kind: 'ref', to: 'sys_user', default: { var: 'actor.id' } },
		number: { kind: 'seq', pattern: 'CS-{yyyy}-{0000}' },
		period: { kind: 'date' },
		currency: { kind: 'currency' },
		calculation_hash: { kind: 'text', hidden: true },
		amount: { kind: 'money', currency: 'currency' },
		order_count: { kind: 'int' },
		acknowledged_at: { kind: 'instant' },
		snapshot: {
			hidden: true,
			kind: 'json',
			shape: {
				kind: 'object',
				fields: {
					order: { kind: 'text' },
					number: { kind: 'text' },
					calculation_hash: { kind: 'text' },
					amount: { kind: 'text', optional: true },
					unresolved_lines: { kind: 'int' },
					awaiting_approval: { kind: 'bool' }
				},
				many: true
			}
		}
	},
	outputs: { default: { fields: 'all', payouts: { fields: ['paid_at'] } } },
	constraints: {
		one_monthly_commission_statement: {
			unique: ['owner', 'period', 'currency', 'calculation_hash']
		}
	}
});
