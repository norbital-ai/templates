import { model } from '@norbital-ai/fuselage';
import { logisticsProduct } from '../../../service/order_review/+service.js';

export default model('products', {
	description: 'models.products.description',
	record_label: 'record.name',
	fields: {
		external_code: {
			kind: 'text'
		},
		source_number: { kind: 'text', optional: true },
		name: {
			kind: 'text'
		},
		spec: {
			kind: 'text',
			optional: true
		},
		category: { kind: 'text', optional: true },
		producing_area: { kind: 'text', optional: true },
		brand: { kind: 'ref', to: 'brands', inverse: 'products', optional: true },
		brand_en: { kind: 'text', optional: true },
		unit: {
			kind: 'text',
			optional: true
		},
		tax_rate: {
			kind: 'decimal',
			scale: 2,
			optional: true,
			min: 0,
			max: 100
		},
		active: {
			kind: 'bool',
			default: true
		},
		source_updated_at: {
			kind: 'instant'
		},
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } }
	},
	// each completed feed dates what Kingdee last confirmed of this product’s stock and costs
	queries: {
		default: {
			fields: 'all',
			brand: { fields: ['name'] },
			source: { fields: ['state', 'status'] },
			// the price book names each priced product once, by its floors
			pricing_floors: {
				fields: ['product', 'group_code', 'currency', 'effective_on', 'floor_net', 'unit']
			}
		},
		row: { fields: 'all' },
		// the products on offer, as an order form and a price book list them: every one at once
		listed: {
			fields: [
				'external_code',
				'source_number',
				'name',
				'spec',
				'brand',
				'category',
				'unit',
				'tax_rate',
				'active',
				'created_at'
			],
			brand: { fields: ['name'] }
		},
		// what the stock of a product is matched and named by
		stock: { fields: ['source', 'external_code', 'source_number', 'name', 'unit'] },
		logistics: {
			fields: logisticsProduct,
			brand: { fields: ['name'] },
			source: { fields: ['state', 'status'] }
		}
	},
	constraints: { natural_key: { unique: ['source', 'external_code'], import_key: true } },
	indexes: { search: { text: ['name', 'external_code', 'source_number'] } },
	create: {
		fields: [
			'external_code',
			'source_number',
			'name',
			'spec',
			'category',
			'producing_area',
			'brand',
			'brand_en',
			'unit',
			'tax_rate',
			'active',
			'source_updated_at',
			'source'
		]
	},
	update: { fields: 'all' }
});
