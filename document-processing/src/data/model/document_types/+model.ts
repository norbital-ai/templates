import { model, type WriteCtx } from '@norbital-ai/fuselage';
import { validateRuleFormula } from '../../../service/cel_rules/io.js';
import { FIELD_TYPES, KEY, problemOf, withKeys } from '../../../service/document_type/+service.js';

function refuseProblem(
	problem: NonNullable<ReturnType<typeof problemOf>>,
	row: number,
	ctx: WriteCtx<'document_types'>
) {
	switch (problem.key) {
		case 'errors.type_title':
			return ctx.refuse(problem.key, { field: problem.field, row });
		case 'errors.type_check_name':
			return ctx.refuse(problem.key, { field: problem.field, row });
		case 'errors.type_empty':
		case 'errors.type_key':
		case 'errors.type_choices':
		case 'errors.type_attribute':
		case 'errors.type_percent':
		case 'errors.type_duplicate_name':
		case 'errors.type_question':
			return ctx.refuse(problem.key, { field: problem.field, row, values: problem.values });
		case 'errors.type_path':
			return ctx.refuse(problem.key, { field: problem.field, row, values: problem.values });
		case 'errors.type_rule':
			return ctx.refuse(problem.key, { field: problem.field, row, values: problem.values });
		case 'errors.type_table':
			return ctx.refuse(problem.key, { field: problem.field, row, values: problem.values });
	}
}

export default model('document_types', {
	description: 'models.document_types.description',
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
		named_by: { kind: 'text', many: true, optional: true },
		guidance: { kind: 'text', optional: true },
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
	queries: { default: 'all' },
	create: {
		fields: { exclude: ['status'] },
		filled: { fields: ['version'] },
		transform: function* (changes, ctx) {
			for (const [row, { set }] of changes.entries()) {
				const key = set.key.trim();
				if (!KEY.test(key))
					return yield* ctx.refuse('errors.type_key', { row, field: 'key', values: { name: key } });
				if (set.name.trim() === '')
					return yield* ctx.refuse('errors.type_title', { row, field: 'name' });
			}
			const keys = changes.map(({ set }) => set.key.trim());
			const document_types = yield* ctx.query.document_types({
				name: 'default',
				where: { key: { in: keys } },
				aggregate: { max: ['version'], by: 'key' },
				limit: keys.length
			});
			const last = new Map(document_types.rows.map((row) => [row.key.key, row.max?.version ?? 0]));
			return changes.map(({ set }) => {
				const key = set.key.trim();
				const version = set.version ?? (last.get(key) ?? 0) + 1;
				last.set(key, version);
				return { ...set, key, name: set.name.trim(), sections: withKeys(set.sections), version };
			});
		}
	},
	update: {
		fields: { exclude: ['key', 'version'] },
		transform: function* (changes, ctx) {
			const referencedTables = [
				...new Set(
					changes.flatMap(({ after }) =>
						after.status === 'published' ? (after.lookups ?? []).map((lookup) => lookup.table) : []
					)
				)
			];
			const tables =
				referencedTables.length === 0
					? new Set<string>()
					: new Set(
							(yield* ctx.query.lookup_tables({
								name: 'default',
								where: { key: { in: referencedTables } },
								limit: referencedTables.length
							})).rows.map((table) => table.key)
						);
			const sets = [];
			for (const [row, { set, after }] of changes.entries()) {
				if (set.name !== undefined && set.name.trim() === '')
					return yield* ctx.refuse('errors.type_title', { row, field: 'name' });
				const sections = withKeys(after.sections);
				if (after.status === 'published') {
					const problem = problemOf({ ...after, sections }, tables, validateRuleFormula);
					if (problem !== null) return yield* refuseProblem(problem, row, ctx);
				}
				sets.push({
					...set,
					...(set.name !== undefined ? { name: set.name.trim() } : {}),
					...(set.sections !== undefined ? { sections } : {})
				});
			}
			return sets;
		}
	},
	delete: {}
});
