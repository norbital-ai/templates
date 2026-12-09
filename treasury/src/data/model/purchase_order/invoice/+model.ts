import { model } from '@norbital-ai/fuselage';
/**
 * A supplier invoice, keyed in from the bank's returned documents with the quantity and amount per PO item, checked
 * back against the purchase order, and tied to the financing that paid it.
 */
export default model('invoice', {
	description: 'A supplier invoice recorded against a purchase order.',
	icon: 'lucide:receipt-text',
	record_label: 'record.invoice_number',
	fields: {
		po: { kind: 'ref', to: 'purchase_order', inverse: 'invoices', on_delete: 'cascade' },
		invoice_number: { kind: 'text', max: 60 },
		invoice_date: { kind: 'date' },
		currency: { kind: 'currency', default: 'USD' },
		amount: { kind: 'money', currency: 'currency', scale: 2 },
		bank_bill_number: { kind: 'text', optional: true },
		drawdown: {
			kind: 'ref',
			to: 'drawdown',
			inverse: 'invoices',
			optional: true,
			on_delete: 'set_null'
		},
		notes: { kind: 'text', optional: true }
	},
	constraints: {
		amount_not_negative: {
			check: { amount: { gte: 0 } },
			message: 'errors.amount_negative'
		},
		invoice_per_po: { unique: ['po', 'invoice_number'] }
	},
	outputs: {
		default: {
			fields: 'all',
			po: { fields: ['po_number'] },
			drawdown: { fields: ['bank_reference', 'product', 'currency', 'amount'] },
			lines: { fields: ['po_line', 'quantity', 'amount'] }
		}
	}
});
