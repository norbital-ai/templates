import { DateTime, Effect, Option, Schema } from 'effect';
import { id_of, type Id, type Row } from '@norbital-ai/fuselage';
import { isJsonObject, Refusal, type Json, type JsonObject } from '../../../../lib/foundation.js';
import { idsOf, queryRows, type Reader } from '../../../../lib/reads.js';

/**
 * The reads a law's registered rules and effects may declare. A rule states its reads as data (`reads`, a layer per
 * model), so the models and the keys a read may be found by are fixed here: each model's `KEYS` are the paths of its
 * `where` an `eq` or `in` may key it by. A read with none of them has no key and is refused, when the law is written
 * and when it is read. Every declared read of a batch is one typed request: each model once, by the keys its rules
 * named and the bounds all of them share (`range`, `set`), and each rule's own `where` then picks its rows from the
 * answer.
 */
const KEYS = {
	contract_terms: ['employment_id', 'employment_id.is.employee_id'],
	employee_balance: ['id', 'employee_id', 'employee_id.is.employment.some.entity_id'],
	entity: ['id'],
	entity_change: ['entity_id'],
	holiday: ['entity_id'],
	leave_catalog_entry: ['id', 'employment_id', 'employment_id.is.employee_id', 'entity_id'],
	leave_catalog_entry_day: [
		'leave_entry_id',
		'leave_entry_id.is.employment_id',
		'leave_entry_id.is.employment_id.is.employee_id'
	],
	obligation: ['occurrence_key', 'employment_id', 'entity_id', 'employee_id'],
	payroll_run: ['id'],
	payslip: ['payroll_run_id', 'employment_id', 'employee_id', 'payroll_run_id.is.entity_id'],
	roster_entry: ['employment_id', 'employment_id.is.employee_id'],
	shift_definition: ['id', 'entity_id'],
	workplace_case_catalog_entry: ['employment_id', 'entity_id']
} as const;
type Model = keyof typeof KEYS;
const isModel = (name: string): name is Model => Object.hasOwn(KEYS, name);

/** The ref fields a typed read answers as their row, for a `where` that reaches through them. */
const THROUGH: Partial<Record<Model, readonly string[]>> = {
	contract_terms: ['employment_id'],
	employee_balance: ['employee_id'],
	leave_catalog_entry: ['employment_id'],
	leave_catalog_entry_day: ['leave_entry_id'],
	payslip: ['payroll_run_id'],
	roster_entry: ['employment_id']
};

const whereOf = (layer: JsonObject): JsonObject => (isJsonObject(layer.where) ? layer.where : {});
/** The test a `where` holds at a dotted path (`employment_id.is.employee_id`), if it holds one. */
const testAt = (where: JsonObject, path: string): JsonObject | undefined => {
	let at: Json | undefined = where;
	for (const key of path.split('.')) at = isJsonObject(at) ? at[key] : undefined;
	return isJsonObject(at) ? at : undefined;
};
/** The key a declared read is found by: its model's first key path the `where` tests with `eq` or `in`. */
export const keyOf = (
	model: string,
	layer: JsonObject
): { readonly path: string; readonly values: readonly Json[] } | undefined => {
	if (!isModel(model)) return undefined;
	const where = whereOf(layer);
	for (const path of KEYS[model]) {
		const test = testAt(where, path);
		if (test === undefined) continue;
		if (test.eq !== undefined) return { path, values: [test.eq] };
		if (Array.isArray(test.in)) return { path, values: test.in };
		// a hole not yet filled (`{ var: … }`) still names the key
		if (isJsonObject(test.in)) return { path, values: [] };
	}
	return undefined;
};
/** Why a law may not declare this read, if it may not. */
export const unreadable = (model: string, layer: JsonObject): string | undefined =>
	!isModel(model)
		? `${model}: a registered read may not read this model.`
		: keyOf(model, layer) === undefined
			? `${model}: a registered read needs a key: one of ${KEYS[model].join(', ')} by eq or in.`
			: undefined;

const TESTS = new Set(['eq', 'ne', 'in', 'not_in', 'gt', 'gte', 'lt', 'lte', 'is_null', 'like']);
const idOrValue = (value: Json | undefined): Json | undefined =>
	isJsonObject(value) && value.id !== undefined ? value.id : value;
const tested = (value: Json | undefined, test: JsonObject): boolean =>
	Object.entries(test).every(([op, wanted]) => {
		const held = idOrValue(value) ?? null;
		switch (op) {
			case 'eq':
				return held === wanted;
			case 'ne':
				return held !== wanted;
			case 'in':
				return Array.isArray(wanted) && wanted.includes(held);
			case 'not_in':
				return Array.isArray(wanted) && !wanted.includes(held);
			case 'is_null':
				return (held === null) === wanted;
			case 'like':
				return (
					typeof held === 'string' &&
					typeof wanted === 'string' &&
					new RegExp(
						`^${wanted
							.split('%')
							.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
							.join('.*')}$`
					).test(held)
				);
			default:
				if (held === null || wanted === null) return false;
				return op === 'gt'
					? held > wanted
					: op === 'gte'
						? held >= wanted
						: op === 'lt'
							? held < wanted
							: held <= wanted;
		}
	});
/** Validates every operator in a declared `where` upfront so `matches` never throws. */
const invalidWhere = (where: JsonObject): string | undefined => {
	for (const [key, test] of Object.entries(where)) {
		if (key === 'or') {
			if (!Array.isArray(test)) continue;
			for (const one of test) {
				if (!isJsonObject(one)) continue;
				const bad = invalidWhere(one);
				if (bad !== undefined) return bad;
			}
			continue;
		}
		if (!isJsonObject(test)) continue;
		if (isJsonObject(test.some)) {
			const bad = invalidWhere(test.some);
			if (bad !== undefined) return bad;
			continue;
		}
		if (isJsonObject(test.is)) {
			const bad = invalidWhere(test.is);
			if (bad !== undefined) return bad;
			continue;
		}
		if (!Object.keys(test).every((op) => TESTS.has(op)))
			return `${key}: a registered read cannot test ${Object.keys(test).join(', ')}.`;
	}
	return undefined;
};
/** Whether a row answers a declared `where`: its tests, `or`, and `is` through a ref the read answered as its row. */
const matches = (row: JsonObject, where: JsonObject): boolean =>
	Object.entries(where).every(([key, test]) => {
		if (key === 'or')
			return Array.isArray(test) && test.some((one) => isJsonObject(one) && matches(row, one));
		if (!isJsonObject(test)) return false;
		if (isJsonObject(test.some)) {
			const children = row[key];
			const some = test.some;
			return (
				Array.isArray(children) &&
				children.some((child) => isJsonObject(child) && matches(child, some))
			);
		}
		if (isJsonObject(test.is)) {
			const through = row[key];
			return isJsonObject(through) && matches(through, test.is);
		}
		return Object.keys(test).every((op) => TESTS.has(op)) && tested(row[key], test);
	});

/** An ISO date the database takes as one. */
const isDay = (value: Json): value is string =>
	typeof value === 'string' &&
	/^\d{4}-\d{2}-\d{2}$/.test(value) &&
	Option.exists(DateTime.make(value), (day) => DateTime.formatIsoDateUtc(day) === value);
const isText = (value: Json): value is string => typeof value === 'string';
const isRunId = Schema.is(id_of('payroll_run'));
const isRun = (value: Json): value is Id<'payroll_run'> =>
	typeof value === 'string' &&
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) &&
	isRunId(value);
type TaskState = Row<'obligation'>['state'];
const TASK_STATES: readonly TaskState[] = ['OPEN', 'FULFILLED', 'WAIVED'];
const isTaskState = (value: Json): value is TaskState =>
	TASK_STATES.some((state) => state === value);

const BOUNDING = ['eq', 'gt', 'gte', 'lt', 'lte'] as const;
/**
 * The test each of these reads makes on a field, when every one makes one and all its bounds are values `is` takes:
 * one `null` bound, or one the database would refuse, and the field bounds nothing.
 */
const testsOf = (
	needs: readonly Need[],
	field: string,
	is: (value: Json) => boolean
): readonly JsonObject[] | undefined => {
	const tests = needs.map(({ layer }) => testAt(whereOf(layer), field));
	return tests.length > 0 &&
		tests.every(
			(test): test is JsonObject =>
				test !== undefined &&
				BOUNDING.every((op) => {
					const value = test[op];
					return value === undefined || is(value);
				}) &&
				(test.in === undefined || (Array.isArray(test.in) && test.in.every(is))) &&
				(test.is_null === undefined || typeof test.is_null === 'boolean')
		)
		? tests
		: undefined;
};
/** The `is_null` every test agrees on, if they do. */
const agreed = (tests: readonly JsonObject[]): boolean | undefined => {
	const [first] = tests;
	const held = first?.is_null;
	return typeof held === 'boolean' && tests.every((test) => test.is_null === held)
		? held
		: undefined;
};
/** Every value a test's `ops` and `in` name that `is` takes; all of them, or none when one test names none. */
const named = <V extends Json>(
	tests: readonly JsonObject[],
	ops: readonly string[],
	is: (value: Json) => value is V
): readonly V[] => {
	const each = tests.map((test) =>
		[...ops.map((op) => test[op]), ...(Array.isArray(test.in) ? test.in : [])].filter(
			(value): value is V => value !== undefined && is(value)
		)
	);
	return each.every((values) => values.length > 0) ? each.flat() : [];
};
/**
 * A date or period field bounded for every read of a model at once: from the earliest lower bound any of them holds it
 * to, through the latest upper one, and `is_null` where they all agree. Each read's rows lie inside, so the answer
 * holds them all and `matches` still picks each one's own.
 */
const range = (needs: readonly Need[], field: string, is: (value: Json) => value is string) => {
	const tests = testsOf(needs, field, is);
	if (tests === undefined) return [];
	const low = named(tests, ['gte', 'gt', 'eq'], is).toSorted()[0];
	const high = named(tests, ['lte', 'lt', 'eq'], is).toSorted().at(-1);
	const nulls = agreed(tests);
	const test = {
		...(low === undefined ? {} : { gte: low }),
		...(high === undefined ? {} : { lte: high }),
		...(nulls === undefined ? {} : { is_null: nulls })
	};
	return Object.keys(test).length === 0 ? [] : [test];
};
/** Any other field bounded the same way: the values every read names by `eq` or `in`, at most an `in` list's 1,000. */
const set = <V extends Json>(
	needs: readonly Need[],
	field: string,
	is: (value: Json) => value is V
) => {
	const tests = testsOf(needs, field, is);
	if (tests === undefined) return [];
	const values = [...new Set(tests.flatMap((test) => named([test], ['eq'], is)))];
	const listed =
		tests.every((test) => test.eq !== undefined || test.in !== undefined) && values.length <= 1000;
	const nulls = agreed(tests);
	const test = {
		...(listed ? { in: values } : {}),
		...(nulls === undefined ? {} : { is_null: nulls })
	};
	return Object.keys(test).length === 0 ? [] : [test];
};

const IN_LIMIT = 1000;
/** Splits an `in` list into chunks within Fuselage's 1,000-item bound while keeping small lists untouched. */
const inChunks = <T>(values: readonly T[]): readonly (readonly T[])[] =>
	values.length <= IN_LIMIT
		? [values]
		: Array.from({ length: Math.ceil(values.length / IN_LIMIT) }, (_, index) =>
				values.slice(index * IN_LIMIT, (index + 1) * IN_LIMIT)
			);

type Need = { readonly model: string; readonly layer: JsonObject };
/**
 * Every declared read of a batch, in one typed request. Each answer is its need's rows: those its own `where` picks,
 * a ref the read reached through given back as its id.
 */
export const ruleRead = Effect.fnUntraced(function* (read: Reader, needs: readonly Need[]) {
	const keyed = new Map<string, Set<string>>();
	for (const { model, layer } of needs) {
		const problem = unreadable(model, layer) ?? invalidWhere(whereOf(layer));
		if (problem !== undefined) return yield* Effect.fail(new Refusal({ message: problem }));
		const key = keyOf(model, layer);
		if (key === undefined) continue;
		const at = `${model}/${key.path}`;
		const held = keyed.get(at) ?? new Set<string>();
		for (const value of key.values) if (typeof value === 'string') held.add(value);
		keyed.set(at, held);
	}
	const by = (model: Model, path: string) => [...(keyed.get(`${model}/${path}`) ?? [])];
	const of = (model: Model) => needs.filter((need) => need.model === model);
	const found = yield* queryRows(read, {
		contract_terms: {
			where: {
				or: [
					...inChunks(idsOf('employment', by('contract_terms', 'employment_id'))).map((chunk) => ({
						employment_id: { in: [...chunk] }
					})),
					...inChunks(
						idsOf('employee_profile', by('contract_terms', 'employment_id.is.employee_id'))
					).map((chunk) => ({
						employment_id: { is: { employee_id: { in: [...chunk] } } }
					}))
				],
				and: range(of('contract_terms'), 'effective_from', isDay).map((effective_from) => ({
					effective_from
				}))
			},
			limit: 10000,
			employment_id: { fields: ['employee_id', 'entity_id'] }
		},
		employee_balance: {
			where: {
				or: [
					...inChunks(idsOf('employee_balance', by('employee_balance', 'id'))).map((chunk) => ({
						id: { in: [...chunk] }
					})),
					...inChunks(idsOf('employee_profile', by('employee_balance', 'employee_id'))).map(
						(chunk) => ({
							employee_id: { in: [...chunk] }
						})
					),
					...inChunks(
						idsOf('entity', by('employee_balance', 'employee_id.is.employment.some.entity_id'))
					).map((chunk) => ({
						employee_id: { is: { employment: { some: { entity_id: { in: [...chunk] } } } } }
					}))
				]
			},
			limit: 10000,
			employee_id: { fields: ['id'], employment: { fields: ['entity_id'] } }
		},
		entity: { where: { id: { in: idsOf('entity', by('entity', 'id')) } }, limit: 50 },
		entity_change: {
			where: {
				entity_id: { in: idsOf('entity', by('entity_change', 'entity_id')) },
				and: range(of('entity_change'), 'effective_from', isDay).map((effective_from) => ({
					effective_from
				}))
			},
			limit: 10000
		},
		holiday: {
			where: {
				entity_id: { in: idsOf('entity', by('holiday', 'entity_id')) },
				and: range(of('holiday'), 'date', isDay).map((date) => ({ date }))
			},
			limit: 10000
		},
		leave_catalog_entry: {
			where: {
				or: [
					...inChunks(idsOf('leave_catalog_entry', by('leave_catalog_entry', 'id'))).map(
						(chunk) => ({
							id: { in: [...chunk] }
						})
					),
					...inChunks(idsOf('employment', by('leave_catalog_entry', 'employment_id'))).map(
						(chunk) => ({
							employment_id: { in: [...chunk] }
						})
					),
					...inChunks(
						idsOf('employee_profile', by('leave_catalog_entry', 'employment_id.is.employee_id'))
					).map((chunk) => ({
						employment_id: { is: { employee_id: { in: [...chunk] } } }
					})),
					...inChunks(idsOf('entity', by('leave_catalog_entry', 'entity_id'))).map((chunk) => ({
						entity_id: { in: [...chunk] }
					}))
				],
				and: [
					...set(of('leave_catalog_entry'), 'catalog_code', isText).map((catalog_code) => ({
						catalog_code
					})),
					...set(of('leave_catalog_entry'), 'payroll_run_id', isRun).map((payroll_run_id) => ({
						payroll_run_id
					}))
				]
			},
			limit: 10000,
			employment_id: { fields: ['employee_id', 'entity_id'] }
		},
		leave_catalog_entry_day: {
			where: {
				or: [
					...inChunks(
						idsOf('leave_catalog_entry', by('leave_catalog_entry_day', 'leave_entry_id'))
					).map((chunk) => ({
						leave_entry_id: { in: [...chunk] }
					})),
					...inChunks(
						idsOf('employment', by('leave_catalog_entry_day', 'leave_entry_id.is.employment_id'))
					).map((chunk) => ({
						leave_entry_id: { is: { employment_id: { in: [...chunk] } } }
					})),
					...inChunks(
						idsOf(
							'employee_profile',
							by('leave_catalog_entry_day', 'leave_entry_id.is.employment_id.is.employee_id')
						)
					).map((chunk) => ({
						leave_entry_id: { is: { employment_id: { is: { employee_id: { in: [...chunk] } } } } }
					}))
				],
				and: [
					...range(of('leave_catalog_entry_day'), 'incurred_on', isDay).map((incurred_on) => ({
						incurred_on
					})),
					...set(of('leave_catalog_entry_day'), 'payroll_run_id', isRun).map((payroll_run_id) => ({
						payroll_run_id
					}))
				]
			},
			limit: 10000,
			leave_entry_id: {
				fields: ['id', 'employment_id', 'catalog_code', 'payroll_run_id'],
				employment_id: { fields: ['employee_id'] }
			}
		},
		obligation: {
			where: {
				or: [
					...inChunks(by('obligation', 'occurrence_key')).map((chunk) => ({
						occurrence_key: { in: [...chunk] }
					})),
					...inChunks(idsOf('employment', by('obligation', 'employment_id'))).map((chunk) => ({
						employment_id: { in: [...chunk] }
					})),
					...inChunks(idsOf('entity', by('obligation', 'entity_id'))).map((chunk) => ({
						entity_id: { in: [...chunk] }
					})),
					...inChunks(idsOf('employee_profile', by('obligation', 'employee_id'))).map((chunk) => ({
						employee_id: { in: [...chunk] }
					}))
				],
				and: [
					...range(of('obligation'), 'due_on', isDay).map((due_on) => ({ due_on })),
					...set(of('obligation'), 'state', isTaskState).map((state) => ({ state }))
				]
			},
			limit: 10000
		},
		payroll_run: {
			where: {
				or: inChunks(idsOf('payroll_run', by('payroll_run', 'id'))).map((chunk) => ({
					id: { in: [...chunk] }
				}))
			},
			limit: 1000
		},
		payslip: {
			where: {
				or: [
					...inChunks(idsOf('payroll_run', by('payslip', 'payroll_run_id'))).map((chunk) => ({
						payroll_run_id: { in: [...chunk] }
					})),
					...inChunks(idsOf('employment', by('payslip', 'employment_id'))).map((chunk) => ({
						employment_id: { in: [...chunk] }
					})),
					...inChunks(idsOf('employee_profile', by('payslip', 'employee_id'))).map((chunk) => ({
						employee_id: { in: [...chunk] }
					})),
					...inChunks(idsOf('entity', by('payslip', 'payroll_run_id.is.entity_id'))).map(
						(chunk) => ({
							payroll_run_id: { is: { entity_id: { in: [...chunk] } } }
						})
					)
				],
				and: range(of('payslip'), 'period', isText).map((period) => ({ period }))
			},
			limit: 10000,
			payroll_run_id: { fields: ['entity_id', 'pay_date'] }
		},
		roster_entry: {
			where: {
				or: [
					...inChunks(idsOf('employment', by('roster_entry', 'employment_id'))).map((chunk) => ({
						employment_id: { in: [...chunk] }
					})),
					...inChunks(
						idsOf('employee_profile', by('roster_entry', 'employment_id.is.employee_id'))
					).map((chunk) => ({
						employment_id: { is: { employee_id: { in: [...chunk] } } }
					}))
				],
				and: [
					...range(of('roster_entry'), 'work_date', isDay).map((work_date) => ({ work_date })),
					...set(of('roster_entry'), 'payroll_run_id', isRun).map((payroll_run_id) => ({
						payroll_run_id
					}))
				]
			},
			limit: 10000,
			employment_id: { fields: ['employee_id', 'entity_id'] }
		},
		shift_definition: {
			where: {
				or: [
					...inChunks(idsOf('shift_definition', by('shift_definition', 'id'))).map((chunk) => ({
						id: { in: [...chunk] }
					})),
					...inChunks(idsOf('entity', by('shift_definition', 'entity_id'))).map((chunk) => ({
						entity_id: { in: [...chunk] }
					}))
				]
			},
			limit: 1000
		},
		workplace_case_catalog_entry: {
			where: {
				or: [
					...inChunks(idsOf('employment', by('workplace_case_catalog_entry', 'employment_id'))).map(
						(chunk) => ({
							employment_id: { in: [...chunk] }
						})
					),
					...inChunks(idsOf('entity', by('workplace_case_catalog_entry', 'entity_id'))).map(
						(chunk) => ({
							entity_id: { in: [...chunk] }
						})
					)
				],
				and: [
					...set(of('workplace_case_catalog_entry'), 'kind', isText).map((kind) => ({ kind })),
					...range(of('workplace_case_catalog_entry'), 'opened_on', isDay).map((opened_on) => ({
						opened_on
					}))
				]
			},
			limit: 10000
		}
	});
	// lazily index fetched rows by direct key field so large batches filter in O(matches) instead of O(needs × rows)
	const fieldIndex = new Map<string, Map<Json, number[]>>();
	const indexFor = (model: Model, field: string) => {
		const cacheKey = `${model}/${field}`;
		let idx = fieldIndex.get(cacheKey);
		if (idx === undefined) {
			idx = new Map();
			const rows: readonly JsonObject[] = found[model];
			for (let i = 0; i < rows.length; i++) {
				const row = rows[i];
				if (row === undefined) continue;
				const val = idOrValue(row[field]) ?? null;
				const bucket = idx.get(val);
				if (bucket === undefined) idx.set(val, [i]);
				else bucket.push(i);
			}
			fieldIndex.set(cacheKey, idx);
		}
		return idx;
	};
	return needs.map(({ model, layer }): readonly JsonObject[] => {
		if (!isModel(model)) return [];
		const through = THROUGH[model] ?? [];
		const where = whereOf(layer);
		const rows: readonly JsonObject[] = found[model];
		const key = keyOf(model, layer);
		let candidates: readonly JsonObject[] = rows;
		if (key !== undefined && !key.path.includes('.')) {
			const test = where[key.path];
			if (isJsonObject(test) && (test.eq !== undefined || Array.isArray(test.in))) {
				const uniqueValues = new Set(key.values);
				if (uniqueValues.size === 0) return [];
				const idx = indexFor(model, key.path);
				if (uniqueValues.size === 1) {
					const [only] = uniqueValues;
					const positions = only === undefined ? undefined : idx.get(only);
					if (positions === undefined) return [];
					candidates = positions.flatMap((pos) => {
						const row = rows[pos];
						return row === undefined ? [] : [row];
					});
				} else {
					const positions: number[] = [];
					for (const val of uniqueValues) {
						const bucket = idx.get(val);
						if (bucket !== undefined) positions.push(...bucket);
					}
					if (positions.length === 0) return [];
					positions.sort((a, b) => a - b);
					candidates = positions.flatMap((pos) => {
						const row = rows[pos];
						return row === undefined ? [] : [row];
					});
				}
			}
		}
		return candidates
			.filter((row) => matches(row, where))
			.map((row: JsonObject) =>
				through.length === 0
					? row
					: {
							...row,
							...Object.fromEntries(through.map((field) => [field, idOrValue(row[field]) ?? null]))
						}
			);
	});
});
