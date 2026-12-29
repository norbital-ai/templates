import { model } from '@norbital-ai/fuselage';
import { logisticsProduct } from '../../../../service/order_review/+service.js';

export default model('stock_snapshots', {
	description: 'models.stock_snapshots.description',
	record_label:
		"record.product.name + ' · ' + record.warehouse.name + (record.lot_number != null ? ' · ' + record.lot_number : '')",
	fields: {
		lot_number: { kind: 'text', optional: true },
		external_code: {
			kind: 'text'
		},
		unit: {
			kind: 'text',
			optional: true
		},
		on_hand: {
			kind: 'decimal',
			scale: 3
		},
		as_of: {
			kind: 'instant'
		},
		// the lot's first receipt into the company, wherever it has moved since; none known for a lot without a document
		received_on: { kind: 'date', optional: true },
		// when it first reached the warehouse it is in now, and when any of it was last delivered to a customer
		arrived_on: { kind: 'date', optional: true },
		shipped_on: { kind: 'date', optional: true },
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } },
		product: { kind: 'ref', to: 'products' },
		warehouse: { kind: 'ref', to: 'warehouses' }
	},
	queries: {
		default: { fields: 'all', product: 'all', warehouse: 'all' },
		row: { fields: 'all' },
		// the lots in stock by age: many at once, so no more than that
		lots: {
			fields: [
				'source',
				'lot_number',
				'unit',
				'on_hand',
				'received_on',
				'arrived_on',
				'shipped_on'
			],
			product: { fields: ['external_code', 'source_number', 'name'] },
			warehouse: { fields: ['name', 'group_code', 'group_name'] }
		},
		logistics: {
			fields: 'all',
			product: { fields: logisticsProduct },
			warehouse: 'all'
		}
	},
	constraints: { natural_key: { unique: ['source', 'external_code'], import_key: true } },
	// availability names each snapshot's product and warehouse
	indexes: {
		search: { text: ['product', 'warehouse', 'lot_number', 'external_code'] },
		by_product_warehouse: { on: ['product', 'warehouse'] }
	},
	create: { fields: 'all' },
	update: { fields: 'all' },
	delete: {}
});
