import { model } from '@norbital-ai/fuselage';
// Kingdee's brand list (商品品牌), mirrored read-only: a product names one, and members' profiles say who handles it
export default model('brands', {
	description: 'models.brands.description',
	icon: 'lucide:badge-check',
	record_label: 'record.name',
	fields: {
		external_code: { kind: 'text' },
		source_number: { kind: 'text' },
		name: { kind: 'text' },
		active: { kind: 'bool', default: true },
		source_updated_at: { kind: 'instant' },
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } }
	},
	queries: {
		default: {
			fields: 'all',
			people: { fields: ['brand'], profile: { fields: ['user_id'], user_id: { fields: ['name'] } } }
		},
		row: { fields: 'all' }
	},
	constraints: { source_code: { unique: ['source', 'external_code'], import_key: true } },
	indexes: { search: { text: ['name', 'source_number'] } },
	create: { fields: 'all' },
	update: { fields: 'all' }
});
