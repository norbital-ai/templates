import { model } from '@norbital-ai/fuselage';

/** Payments recorded against those statements. Kept as a record; nothing writes them now. */
export default model('commission_payouts', {
	description: 'models.commission_payouts.description',
	record_label: 'record.order.number',
	fields: {
		statement: { kind: 'ref', to: 'commission_statements', inverse: 'payouts' },
		order: { kind: 'ref', to: 'orders', inverse: 'commission_payouts' },
		paid_by: { kind: 'ref', to: 'sys_user' },
		paid_at: { kind: 'instant' },
		sequence: { kind: 'int', optional: true },
		allocations: {
			kind: 'json',
			optional: true,
			hidden: true,
			shape: {
				kind: 'object',
				many: true,
				fields: {
					line: { kind: 'text' },
					period: { kind: 'text' },
					before: { kind: 'text' },
					through: { kind: 'text' },
					total: { kind: 'text' },
					receipts: {
						kind: 'object',
						many: true,
						fields: { payment: { kind: 'text' }, amount: { kind: 'text' } }
					}
				}
			}
		}
	},
	outputs: { default: 'all' },
	constraints: {
		one_order_per_statement: { unique: ['order', 'statement'] },
		payout_sequence: { unique: ['order', 'sequence'] }
	}
});
