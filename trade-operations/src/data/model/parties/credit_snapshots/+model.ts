import { model } from '@norbital-ai/fuselage';
export default model('credit_snapshots', {
	description: 'credit snapshots',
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
		as_of: {
			kind: 'instant'
		},
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } },
		party: { kind: 'ref', to: 'parties' }
	},
	outputs: {
		default: {
			fields: 'all',
			party: { fields: ['name', 'external_code'], orders: { fields: ['id'] } }
		}
	},
	constraints: { natural_key: { unique: ['source', 'external_code'], import_key: true } },
	indexes: {
		search: { text: ['party', 'external_code'] },
		by_party: { on: ['party'] }
	},
	create: {
		fields: [
			'external_code',
			'currency',
			'credit_limit',
			'credit_used',
			'credit_hold',
			'as_of',
			'source',
			'party'
		]
	},
	update: {
		fields: [
			'external_code',
			'currency',
			'credit_limit',
			'credit_used',
			'credit_hold',
			'as_of',
			'source',
			'party'
		]
	}
});
