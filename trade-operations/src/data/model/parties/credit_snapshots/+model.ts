import { model } from '@norbital-ai/fuselage';
export default model('credit_snapshots', {
	description: 'models.credit_snapshots.description',
	record_label: 'record.party.name',
	fields: {
		external_code: {
			kind: 'text'
		},
		currency: {
			kind: 'currency'
		},
		credit_limit: {
			kind: 'money',
			currency: 'currency',
			optional: true
		},
		credit_days: {
			kind: 'int',
			optional: true
		},
		credit_used: {
			kind: 'money',
			currency: 'currency',
			optional: true
		},
		credit_available: {
			kind: 'decimal',
			scale: 2,
			computed: 'credit_limit - credit_used'
		},
		credit_hold: {
			kind: 'bool',
			default: false
		},
		credit_managed: {
			kind: 'bool',
			default: true
		},
		credit_object_present: {
			kind: 'bool',
			default: false
		},
		day_control: {
			kind: 'bool',
			default: false
		},
		control_mode: {
			kind: 'enum',
			values: ['disabled', 'off', 'warn', 'password', 'block'],
			default: 'block'
		},
		control_scope: {
			kind: 'enum',
			values: ['none', 'amount', 'term', 'both'],
			default: 'amount'
		},
		as_of: {
			kind: 'instant'
		},
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } },
		party: { kind: 'ref', to: 'parties' }
	},
	queries: {
		default: {
			fields: 'all',
			party: { fields: ['name', 'external_code', 'related_party'], orders: { fields: ['id'] } }
		},
		// how each customer stands against its limit
		standing: {
			fields: ['currency', 'credit_limit', 'credit_used', 'credit_hold'],
			party: { fields: ['name', 'related_party'] }
		},
		row: { fields: 'all' }
	},
	constraints: { natural_key: { unique: ['source', 'external_code'], import_key: true } },
	indexes: {
		search: { text: ['party', 'external_code'] },
		by_party: { on: ['party'] }
	},
	create: { fields: 'all' },
	update: { fields: 'all' }
});
