import { model } from '@norbital-ai/fuselage';
import { logisticsParty } from '../../../lib/logistics.js';

export default model('parties', {
	description: 'models.parties.description',
	record_label: 'record.name',
	fields: {
		external_code: {
			kind: 'text'
		},
		source_number: { kind: 'text', optional: true },
		name: {
			kind: 'text'
		},
		kind: {
			kind: 'enum',
			values: ['customer', 'supplier', 'both']
		},
		currency: {
			kind: 'currency'
		},
		active: {
			kind: 'bool',
			default: true
		},
		region: {
			kind: 'text',
			optional: true
		},
		// workspace-owned profile fields (never overwritten by Kingdee polling)
		related_party: {
			kind: 'bool',
			default: false
		},
		tax_id: {
			kind: 'text',
			optional: true
		},
		bank_name: {
			kind: 'text',
			optional: true
		},
		bank_account: {
			kind: 'text',
			optional: true
		},
		profile_notes: {
			kind: 'text',
			optional: true
		},
		address: {
			kind: 'text',
			optional: true
		},
		phone: {
			kind: 'text',
			format: 'phone',
			optional: true
		},
		source_updated_at: {
			kind: 'instant'
		},
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } }
	},
	outputs: {
		default: { fields: 'all' },
		// no bank account, tax number or notes
		logistics: { fields: logisticsParty }
	},
	constraints: { natural_key: { unique: ['source', 'external_code'], import_key: true } },
	indexes: { search: { text: ['name', 'external_code', 'source_number', 'tax_id'] } },
	create: {
		fields: [
			'external_code',
			'source_number',
			'name',
			'kind',
			'currency',
			'active',
			'region',
			'address',
			'phone',
			'source_updated_at',
			'source'
		]
	},
	update: {
		fields: [
			'external_code',
			'source_number',
			'name',
			'kind',
			'currency',
			'active',
			'region',
			'related_party',
			'tax_id',
			'bank_name',
			'bank_account',
			'profile_notes',
			'address',
			'phone',
			'source_updated_at',
			'source'
		]
	}
});
