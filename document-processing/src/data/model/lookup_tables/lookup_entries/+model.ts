import { model } from '@norbital-ai/fuselage';

export default model('lookup_entries', {
	description: 'One entry of a lookup table: its code, its name, and the figures checked against.',
	icon: 'lucide:list',
	record_label: "record.code + ' · ' + record.label",
	fields: {
		table_id: { kind: 'ref', to: 'lookup_tables', inverse: 'entries', owned: true },
		code: { kind: 'text' },
		label: { kind: 'text' },
		attributes: {
			kind: 'json',
			optional: true,
			shape: { kind: 'record', of: { kind: 'json' } }
		}
	},
	constraints: { table_code: { unique: ['table_id', 'code'], import_key: true } },
	indexes: { find: { text: ['code', 'label'] }, code: { on: ['code'] } },
	outputs: { default: { fields: 'all', table_id: { fields: ['key', 'name'] } } },
	create: { fields: 'all' },
	update: { fields: 'all' },
	delete: {}
});
