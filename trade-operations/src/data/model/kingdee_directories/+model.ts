import { model } from '@norbital-ai/fuselage';

const namedList = {
	kind: 'object',
	many: true,
	fields: {
		id: { kind: 'text' },
		name: { kind: 'text' }
	}
} as const;

const currencyList = {
	kind: 'object',
	many: true,
	fields: {
		id: { kind: 'text' },
		name: { kind: 'text' },
		code: { kind: 'text' }
	}
} as const;

/**
 * Synced Kingdee account identity and internal directory choices (users, employees, currencies,
 * settlement terms) per Kingdee connection, read by the connection settings screen strictly from
 * this synced model instead of querying SQL Server directly from UI pages.
 */
export default model('kingdee_directories', {
	description: 'models.kingdee_directories.description',
	record_label: 'record.account_name',
	fields: {
		source: {
			kind: 'ref',
			to: 'sys_integration',
			where: { integration: { eq: 'kingdee' } },
			on_delete: 'cascade'
		},
		account_id: { kind: 'text' },
		account_name: { kind: 'text' },
		users: { kind: 'json', shape: namedList },
		employees: { kind: 'json', shape: namedList },
		terms: { kind: 'json', shape: namedList },
		currencies: { kind: 'json', shape: currencyList },
		observed_at: { kind: 'instant' }
	},
	constraints: {
		per_source: { unique: ['source'] }
	},
	queries: {
		default: { fields: 'all' }
	},
	create: { fields: 'all' },
	update: { fields: 'all' },
	delete: {}
});
