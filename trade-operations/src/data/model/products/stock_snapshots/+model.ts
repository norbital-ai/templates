import { model } from '@norbital-ai/fuselage';
import { logisticsProduct } from '../../../../lib/logistics.js';

export default model('stock_snapshots', {
	description: 'models.stock_snapshots.description',
	record_label:
		"record.product.name + ' · ' + record.warehouse.name + (record.lot_number != null ? ' · ' + record.lot_number : '')",
	fields: {
		lot_number: { kind: 'text', optional: true },
		currency: { kind: 'currency', optional: true },
		unit_cost: { kind: 'decimal', scale: 8, optional: true },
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
	outputs: {
		default: { fields: 'all', product: 'all', warehouse: 'all' },
		availability: {
			fields: { exclude: ['currency', 'unit_cost'] },
			product: 'all',
			warehouse: 'all'
		},
		logistics: {
			fields: { exclude: ['currency', 'unit_cost'] },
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
