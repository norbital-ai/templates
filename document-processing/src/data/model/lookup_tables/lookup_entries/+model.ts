import { model } from '@norbital-ai/fuselage';

export default model('lookup_entries', {
	description: 'models.lookup_entries.description',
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
	queries: {
		default: { fields: 'all', table_id: { fields: ['key', 'name'] } },
		row: { fields: 'all' }
	},
	create: {
		fields: 'all',
		transform: function* (changes, ctx) {
			const sets = [];
			for (const [row, { set }] of changes.entries()) {
				const code = set.code.trim();
				const label = set.label.trim();
				if (code === '') return yield* ctx.refuse('errors.entries_blank', { row, field: 'code' });
				if (label === '') return yield* ctx.refuse('errors.entries_blank', { row, field: 'label' });
				sets.push({ ...set, code, label });
			}
			return sets;
		}
	},
	update: {
		fields: ['code', 'label', 'attributes'],
		transform: function* (changes, ctx) {
			const sets = [];
			for (const [row, { set }] of changes.entries()) {
				const code = set.code?.trim();
				const label = set.label?.trim();
				if (code === '') return yield* ctx.refuse('errors.entries_blank', { row, field: 'code' });
				if (label === '') return yield* ctx.refuse('errors.entries_blank', { row, field: 'label' });
				sets.push({
					...set,
					...(code !== undefined ? { code } : {}),
					...(label !== undefined ? { label } : {})
				});
			}
			return sets;
		}
	},
	delete: {}
});
