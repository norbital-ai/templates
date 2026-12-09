import { model } from '@norbital-ai/fuselage';
import { FIELD_TYPES, problemOf, withKeys } from '../../../lib/document-type.js';

export default model('document_types', {
	description:
		'One version of a kind of document: the values read from it and the checks made on them. Published versions never change.',
	icon: 'lucide:file-cog',
	record_label: 'record.title',
	fields: {
		key: { kind: 'text' },
		name: { kind: 'text' },
		version: { kind: 'int', min: 1 },
		status: {
			kind: 'state',
			initial: 'draft',
			states: { draft: { to: ['published'] }, published: {} }
		},
		title: { kind: 'text', computed: "name + ' v' + string(version)" },
		/** What to read, in groups. A repeating group is a list: one line per row of a table. */
		sections: {
			kind: 'json',
			optional: true,
			shape: {
				kind: 'object',
				many: true,
				fields: {
					key: { kind: 'text', optional: true },
					title: { kind: 'text' },
					repeats: { kind: 'bool', optional: true },
					fields: {
						kind: 'object',
						many: true,
						fields: {
							key: { kind: 'text', optional: true },
							title: { kind: 'text' },
							type: { kind: 'enum', values: FIELD_TYPES },
							unit: { kind: 'text', optional: true },
							choices: { kind: 'text', many: true, optional: true },
							required: { kind: 'bool', optional: true },
							hint: { kind: 'text', optional: true }
						}
					}
				}
			}
		},
		/** The values a document is named after once it is read. */
		named_by: { kind: 'text', many: true, optional: true },
		/** What the reader should know of these documents. */
		guidance: { kind: 'text', optional: true },
		/** Formulas over the values read, calculated. */
		rules: {
			kind: 'json',
			optional: true,
			shape: {
				kind: 'object',
				many: true,
				fields: {
					name: { kind: 'text' },
					formula: { kind: 'text', format: 'cel' },
					severity: { kind: 'enum', values: ['error', 'warning'] }
				}
			}
		},
		/** Values compared with an entry of a lookup table, calculated. */
		lookups: {
			kind: 'json',
			optional: true,
			shape: {
				kind: 'object',
				many: true,
				fields: {
					name: { kind: 'text' },
					value: { kind: 'text' },
					table: { kind: 'text' },
					code: { kind: 'text' },
					compare: {
						kind: 'enum',
						values: ['listed', 'equal_to', 'at_most', 'at_least', 'within_percent']
					},
					attribute: { kind: 'text', optional: true },
					percent: { kind: 'number', optional: true },
					severity: { kind: 'enum', values: ['error', 'warning'] }
				}
			}
		},
		/** Questions the reader answers from the pages, with the words that show it. */
		semantic_checks: {
			kind: 'json',
			optional: true,
			shape: {
				kind: 'object',
				many: true,
				fields: {
					name: { kind: 'text' },
					question: { kind: 'text' },
					severity: { kind: 'enum', values: ['error', 'warning'] }
				}
			}
		}
	},
	constraints: {
		key_version: { unique: ['key', 'version'] },
		published: { locked: { status: { eq: 'published' } } }
	},
	indexes: { find: { text: ['key', 'name'] }, status: { on: ['status'] } },
	outputs: { default: 'all' },
	create: {
		fields: { exclude: ['status'] },
		filled: { fields: ['version'] },
		transform: function* (changes, ctx) {
			const { document_types } = yield* ctx.query({
				document_types: {
					where: { key: { in: changes.map(({ set }) => set.key) } },
					aggregate: { max: ['version'], by: 'key' },
					limit: changes.length
				}
			});
			const last = new Map(document_types.rows.map((row) => [row.key.key, row.max?.version ?? 0]));
			return changes.map(({ set }) => {
				const version = set.version ?? (last.get(set.key) ?? 0) + 1;
				last.set(set.key, version);
				return { ...set, sections: withKeys(set.sections), version };
			});
		}
	},
	update: {
		fields: { exclude: ['key', 'version'] },
		transform: function* (changes, ctx) {
			const { lookup_tables } = yield* ctx.query({
				lookup_tables: { fields: ['key'], limit: 1000 }
			});
			const tables = new Set(lookup_tables.rows.map((table) => table.key));
			const sets = [];
			for (const [row, { set, after }] of changes.entries()) {
				const sections = withKeys(after.sections);
				if (after.status === 'published') {
					const problem = problemOf({ ...after, sections }, tables);
					if (problem !== null) return yield* ctx.refuse(problem.key, { ...problem, row });
				}
				sets.push(set.sections === undefined ? set : { ...set, sections });
			}
			return sets;
		}
	},
	delete: {}
});
