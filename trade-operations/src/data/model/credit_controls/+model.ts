import { model } from '@norbital-ai/fuselage';

export default model('credit_controls', {
	description: 'models.credit_controls.description',
	record_label: 'record.source.name',
	fields: {
		external_code: { kind: 'text', hidden: true },
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } },
		enforcement: {
			kind: 'enum',
			values: ['disabled', 'off', 'warn', 'password', 'block'],
			default: 'disabled'
		},
		control_scope: {
			kind: 'enum',
			values: ['none', 'amount', 'term', 'both'],
			default: 'none'
		},
		customer_targeted: {
			kind: 'bool',
			default: false
		},
		observed_at: {
			kind: 'instant'
		}
	},
	queries: {
		default: {
			fields: 'all',
			source: { fields: ['name'] }
		},
		row: { fields: 'all' }
	},
	constraints: { natural_key: { unique: ['source', 'external_code'], import_key: true } },
	create: { fields: 'all' },
	update: { fields: 'all' }
});
