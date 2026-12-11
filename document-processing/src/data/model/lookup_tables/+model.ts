import { model } from '@norbital-ai/fuselage';

export default model('lookup_tables', {
	description: 'models.lookup_tables.description',
	icon: 'lucide:table-properties',
	record_label: 'record.name',
	fields: {
		key: { kind: 'text' },
		name: { kind: 'text' },
		description: { kind: 'text', optional: true }
	},
	constraints: { key: { unique: ['key'], import_key: true } },
	indexes: { find: { text: ['key', 'name', 'description'] } },
	outputs: { default: 'all' },
	create: { fields: 'all' },
	update: { fields: { exclude: ['key'] } },
	delete: {}
});
