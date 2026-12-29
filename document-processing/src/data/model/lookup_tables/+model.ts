import { model } from '@norbital-ai/fuselage';
import { KEY } from '../../../service/document_type/+service.js';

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
	queries: { default: 'all' },
	create: {
		fields: 'all',
		transform: function* (changes, ctx) {
			for (const [row, { set }] of changes.entries()) {
				const key = set.key.trim();
				if (!KEY.test(key))
					return yield* ctx.refuse('errors.type_key', { row, field: 'key', values: { name: key } });
			}
			return changes.map(({ set }) => ({ ...set, key: set.key.trim(), name: set.name.trim() }));
		}
	},
	update: {
		fields: { exclude: ['key'] },
		transform: function* (changes) {
			return changes.map(({ set }) => ({
				...set,
				...(set.name !== undefined ? { name: set.name.trim() } : {})
			}));
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			const keys = new Set(changes.map(({ before }) => before.key));
			const document_types = yield* ctx.query.document_types({
				name: 'default',
				omit: ['sections', 'named_by', 'guidance', 'rules', 'semantic_checks']
			});
			const referenced = new Set(
				document_types.rows.flatMap((type) =>
					(type.lookups ?? []).flatMap((lookup) => (keys.has(lookup.table) ? [lookup.table] : []))
				)
			);
			const row = changes.findIndex(({ before }) => referenced.has(before.key));
			if (row >= 0)
				return yield* ctx.refuse('errors.table_in_use', {
					row,
					values: { name: changes[row]?.before.name ?? '' }
				});
		}
	}
});
