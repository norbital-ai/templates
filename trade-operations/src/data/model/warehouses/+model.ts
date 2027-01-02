import { model } from '@norbital-ai/fuselage';
export default model('warehouses', {
	description: 'models.warehouses.description',
	record_label: 'record.name',
	fields: {
		external_code: {
			kind: 'text'
		},
		source_number: { kind: 'text', optional: true },
		name: {
			kind: 'text'
		},
		address: {
			kind: 'text',
			optional: true
		},
		// workspace-local address override (never touched by Kingdee sync; used when Kingdee has no warehouse address)
		address_override: {
			kind: 'text',
			optional: true
		},
		group_code: {
			kind: 'text',
			optional: true
		},
		group_name: {
			kind: 'text',
			optional: true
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
	// the ledger's name and connection: the dashboard judges each ledger's health through its warehouses
	queries: {
		default: { fields: 'all', source: { fields: ['name', 'active', 'status'] } },
		row: { fields: 'all' }
	},
	constraints: { source_code: { unique: ['source', 'external_code'], import_key: true } },
	indexes: { search: { text: ['name', 'external_code', 'group_code', 'group_name'] } },
	// `address_override` is excluded from `create` so Fuselage treats it as workspace-local rather than sync-owned.
	create: {
		fields: [
			'external_code',
			'source_number',
			'name',
			'address',
			'group_code',
			'group_name',
			'active',
			'source_updated_at',
			'source'
		]
	},
	update: {
		fields: [
			'external_code',
			'source_number',
			'name',
			'address',
			'address_override',
			'group_code',
			'group_name',
			'active',
			'source_updated_at',
			'source'
		]
	}
});
