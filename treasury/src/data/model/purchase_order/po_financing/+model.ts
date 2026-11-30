import { model } from '@norbital-ai/fuselage';
/**
 * A purchase order and the line that pays it, usually its LC: one LC can cover several POs and a PO can be split
 * across lines.
 */
export default model('po_financing', {
	description: 'A purchase order linked to the line that pays it.',
	icon: 'lucide:link',
	record_label:
		"(record.purchase_order.po_number != null ? record.purchase_order.po_number : 'PO') + ' · ' + (record.drawdown.bank_reference != null ? record.drawdown.bank_reference : string(record.drawdown.product))",
	fields: {
		purchase_order: {
			kind: 'ref',
			to: 'purchase_order',
			inverse: 'financings',
			on_delete: 'cascade'
		},
		drawdown: { kind: 'ref', to: 'drawdown', inverse: 'financings', on_delete: 'cascade' }
	},
	constraints: {
		one_link: { unique: ['purchase_order', 'drawdown'] }
	},
	outputs: {
		default: {
			fields: 'all',
			purchase_order: {
				fields: ['po_number', 'po_date', 'currency'],
				lines: { fields: ['amount'] }
			},
			drawdown: {
				fields: [
					'bank_reference',
					'product',
					'currency',
					'amount',
					'status',
					'lc_number',
					'due_date'
				]
			}
		}
	},
	create: { fields: ['purchase_order', 'drawdown'] },
	delete: {}
});
