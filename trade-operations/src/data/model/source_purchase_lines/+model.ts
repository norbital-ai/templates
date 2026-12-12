import { model } from '@norbital-ai/fuselage';

export default model('source_purchase_lines', {
	description: 'models.source_purchase_lines.description',
	record_label: 'record.reference',
	fields: {
		// `<kind>:<document id>:<entry>`
		external_code: { kind: 'text' },
		kind: { kind: 'enum', values: ['receipt', 'invoice'] },
		reference: { kind: 'text' },
		business_on: { kind: 'date' },
		supplier_code: { kind: 'text', optional: true },
		supplier_name: { kind: 'text', optional: true },
		product_code: { kind: 'text' },
		product_name: { kind: 'text', optional: true },
		lot_number: { kind: 'text', optional: true },
		warehouse_code: { kind: 'text', optional: true },
		unit: { kind: 'text' },
		quantity: { kind: 'decimal', scale: 3 },
		currency: { kind: 'currency' },
		net_amount: { kind: 'money', currency: 'currency', optional: true },
		tax_amount: { kind: 'money', currency: 'currency', optional: true },
		// a receipt line's purchase order number
		order_reference: { kind: 'text', optional: true },
		// the line it was made from: a receipt's order line, an invoice's receipt line (`<kind>:<id>:<entry>`)
		upstream: { kind: 'text', optional: true },
		// Invoice totals repeated across its entries. Only the account-wide AP report owns due dates.
		billed_amount: { kind: 'money', currency: 'currency', optional: true },
		open_amount: { kind: 'money', currency: 'currency', optional: true },
		// The source contact's FRPDate is audit evidence, not a scheduled payment deadline.
		due_on: { kind: 'date', optional: true, hidden: true },
		paid_on: { kind: 'date', optional: true },
		active: { kind: 'bool', default: true },
		source_updated_at: { kind: 'instant' },
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } }
	},
	outputs: { default: 'all' },
	constraints: {
		natural_key: { unique: ['source', 'external_code'], import_key: true },
		receipt_no_payable: {
			check: {
				or: [
					{ kind: { eq: 'invoice' } },
					{
						billed_amount: { is_null: true },
						open_amount: { is_null: true },
						due_on: { is_null: true },
						paid_on: { is_null: true }
					}
				]
			}
		},
		invoice_no_order_reference: {
			check: {
				or: [{ kind: { eq: 'receipt' } }, { order_reference: { is_null: true } }]
			}
		}
	},
	indexes: {
		search: {
			text: ['reference', 'supplier_name', 'product_name', 'lot_number', 'order_reference']
		},
		by_lot_lookup: { on: ['lot_number', 'active', 'kind'] },
		by_source_product_lot: { on: ['source', 'product_code', 'lot_number'] },
		by_source_kind_reference: { on: ['source', 'kind', 'reference'] }
	},
	create: { fields: 'all' },
	update: { fields: 'all' }
});
