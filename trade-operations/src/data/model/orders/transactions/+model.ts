import {
	logisticsDocument,
	logisticsOrder,
	logisticsOrderGroup
} from '../../../../service/order_review/+service.js';
import { model } from '@norbital-ai/fuselage';

const transactionItems = {
	kind: 'object',
	fields: {
		lot_number: { kind: 'text', optional: true },
		net_amount: { kind: 'decimal', scale: 8, optional: true },
		order_line_id: { kind: 'text' },
		// an invoice line's delivery, as `<document>/<entry>`
		delivery: { kind: 'text', optional: true },
		product_name: { kind: 'text' },
		unit: { kind: 'text' },
		quantity: { kind: 'decimal', scale: 3 }
	},
	many: true
} as const;
export default model('transactions', {
	description: 'models.transactions.description',
	record_label: 'record.reference',
	fields: {
		erp_id: { kind: 'text', hidden: true },
		kind: { kind: 'enum', values: ['invoice', 'delivery'] },
		reference: { kind: 'text' },
		currency: { kind: 'currency' },
		status: { kind: 'enum', values: ['draft', 'issued', 'void'], default: 'issued' },
		items: { kind: 'json', shape: transactionItems, optional: true },
		issued_on: { kind: 'date', optional: true },
		due_on: { kind: 'date', optional: true },
		total: { kind: 'money', currency: 'currency', optional: true },
		// red-ink credit note (`FROB = -1` in Kingdee), upward debit/adjustment note, and the invoice number referenced
		credit_note: { kind: 'bool', default: false },
		debit_note: { kind: 'bool', default: false },
		original_invoice: { kind: 'text', optional: true },
		// the Kingdee employee who sold it, on an invoice: whose commission it is, whoever holds the order since
		employee: { kind: 'text', hidden: true, optional: true },
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } },
		order: { kind: 'ref', to: 'orders', inverse: 'transactions' }
	},
	queries: {
		default: {
			fields: 'all',
			order: {
				fields: 'all',
				ledger: { fields: ['name'] },
				warehouse: { fields: ['name'] },
				groups: { fields: logisticsOrderGroup }
			}
		},
		row: { fields: 'all' },
		// lean list query for payment & margin analytical ledger
		invoice_list: {
			fields: [
				'kind',
				'reference',
				'status',
				'issued_on',
				'due_on',
				'currency',
				'total',
				'credit_note',
				'debit_note',
				'original_invoice',
				'items'
			],
			order: {
				fields: ['number', 'direction', 'party_name', 'owner_name', 'currency']
			}
		},
		// the invoices commission is counted on
		commission: {
			fields: ['order', 'kind', 'status', 'erp_id', 'reference', 'currency', 'employee', 'due_on']
		},
		logistics: {
			fields: logisticsDocument,
			order: {
				fields: logisticsOrder,
				warehouse: { fields: ['name'] },
				groups: { fields: logisticsOrderGroup }
			}
		}
	},
	constraints: { natural_key: { unique: ['source', 'erp_id'], import_key: true } },
	// aging and sales collection query by order/kind/status, issued_on, and invoice reference
	indexes: {
		search: { text: ['reference', 'kind'] },
		by_order_kind_status: { on: ['order', 'kind', 'status'] },
		by_kind_status_issued: { on: ['kind', 'status', 'issued_on'] },
		by_kind_issued_ref: { on: ['kind', 'issued_on', 'reference'] },
		by_source_reference: { on: ['source', 'reference'] }
	},
	create: { fields: 'all' },
	update: { fields: 'all' }
});
