import { model } from '@norbital-ai/fuselage';
// Kingdee's packaging list (包装规格), mirrored read-only: an order line names one
export default model('packagings', {
	description: 'models.packagings.description',
	record_label: 'record.name',
	fields: {
		external_code: { kind: 'text' },
		name: { kind: 'text' },
		active: { kind: 'bool', default: true },
		source_updated_at: { kind: 'instant' },
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } }
	},
	outputs: { default: 'all' },
	constraints: { source_code: { unique: ['source', 'external_code'], import_key: true } },
	indexes: { search: { text: ['name'] } },
	create: { fields: 'all' },
	update: { fields: 'all' }
});
