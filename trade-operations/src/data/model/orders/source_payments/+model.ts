import { model } from '@norbital-ai/fuselage';

export default model('source_payments', {
	description: 'models.source_payments.description',
	record_label: 'record.reference',
	fields: {
		external_code: { kind: 'text' },
		kind: { kind: 'enum', values: ['receipt', 'payment', 'refund', 'offset'] },
		reference: { kind: 'text' },
		offset_against: { kind: 'text', optional: true },
		// the day Kingdee matched it to the invoice; `received_on` is the day the money came in
		settled_on: { kind: 'date' },
		received_on: { kind: 'date', optional: true },
		currency: { kind: 'currency' },
		amount: { kind: 'money', currency: 'currency' },
		allocations: {
			kind: 'json',
			hidden: true,
			optional: true,
			shape: {
				kind: 'object',
				many: true,
				fields: {
					line: { kind: 'text' },
					gross: { kind: 'decimal', scale: 8 },
					amount: { kind: 'decimal', scale: 8 }
				}
			}
		},
		active: { kind: 'bool', default: true },
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } },
		invoice: { kind: 'ref', to: 'transactions', optional: true },
		order: { kind: 'ref', to: 'orders', inverse: 'source_payments' }
	},
	// the payment ledger reads each payment's order (and its party) and invoice
	outputs: {
		default: {
			fields: 'all',
			order: { fields: 'all', ledger: { fields: ['name'] }, party: { fields: 'all' } },
			invoice: { fields: 'all' }
		}
	},
	constraints: {
		natural_key: { unique: ['source', 'external_code'], import_key: true }
	},
	indexes: {
		by_order_active: { on: ['order', 'active'] },
		by_invoice_active: { on: ['invoice', 'active'] },
		by_active_settled: { on: ['active', 'settled_on'] }
	},
	create: { fields: 'all' },
	update: { fields: 'all' }
});
