import { model } from '@norbital-ai/fuselage';

export default model('order_amendments', {
	description: 'models.order_amendments.description',
	record_label: 'record.field_name',
	fields: {
		external_code: { kind: 'text', hidden: true },
		version: { kind: 'text' },
		changed_on: { kind: 'date' },
		changed_by: { kind: 'text', optional: true },
		change_type: { kind: 'enum', values: ['add', 'edit', 'delete'] },
		scope: { kind: 'enum', values: ['header', 'line'] },
		field_name: { kind: 'text' },
		product: { kind: 'ref', to: 'products', optional: true },
		line_no: { kind: 'text', optional: true },
		before_value: { kind: 'text', optional: true },
		after_value: { kind: 'text', optional: true },
		reason: { kind: 'text', optional: true },
		commercial: { kind: 'bool', default: false },
		source_updated_at: { kind: 'instant' },
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } },
		order: { kind: 'ref', to: 'orders', inverse: 'amendments' }
	},
	queries: {
		default: {
			fields: 'all',
			order: { fields: ['number', 'direction'] },
			product: { fields: ['name'] }
		},
		row: { fields: 'all' },
		logistics: {
			fields: [
				'version',
				'changed_on',
				'changed_by',
				'change_type',
				'scope',
				'field_name',
				'product',
				'line_no',
				'before_value',
				'after_value',
				'commercial',
				'source_updated_at',
				'source',
				'order'
			],
			order: { fields: ['number', 'direction'] },
			product: { fields: ['name'] }
		}
	},
	constraints: { natural_key: { unique: ['source', 'external_code'], import_key: true } },
	indexes: {
		by_order_date: { on: ['order', 'changed_on'] }
	},
	create: { fields: 'all' },
	update: { fields: 'all' }
});
