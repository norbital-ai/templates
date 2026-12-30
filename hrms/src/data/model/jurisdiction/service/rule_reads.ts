import { Array as Arr, Effect, Predicate } from 'effect';
import { PlainDate, type Page } from '@norbital-ai/fuselage';
import type { ReadFailed } from '@norbital-ai/fuselage/errors';
import {
	isDynObject,
	isJsonObject,
	Refusal,
	stableJson,
	type Json,
	type JsonObject
} from '../../../../service/foundation/+service.js';
import { objectValue, refId } from '../../../../service/foundation/+service.js';
import { queryRows, type Reader } from '../../../../service/reads/io.js';
import { contextReads, evaluate } from './expressions.js';
import { LAW_ROWS } from './law.js';

/**
 * The reads a law's registered rules and effects may declare. A rule states its reads as data (`reads`, a layer per
 * model), so the models and the keys a read may be found by are fixed here: each model's `KEYS` are the paths of its
 * `where` an `eq` or `in` may key it by. A read with none of them has no key and is refused, when the law is written
 * and when it is read. A law's own families need no key: the law in force answers them.
 */
const KEYS: Readonly<Record<string, readonly string[]>> = {
	contract_terms: ['employment_id', 'employment_id.is.employee_id'],
	employee_balance: ['employee_id'],
	employment: ['id', 'employee_id', 'entity_id'],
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
};

export type RuleReader = Pick<
	Reader,
	| 'contract_terms'
	| 'employee_balance'
	| 'entity_change'
	| 'holiday'
	| 'leave_catalog_entry'
	| 'leave_catalog_entry_day'
	| 'obligation'
	| 'payroll_run'
	| 'payslip'
	| 'roster_entry'
	| 'shift_definition'
	| 'workplace_case_catalog_entry'
>;
type Asked<C extends keyof RuleReader> = RuleReader[C] extends (read: infer R) => unknown
	? R
	: never;
/** What a declared read asks of a model, worked out at run time. */
type Stored = { readonly where: JsonObject; readonly limit: number };
/** How each of those models is read: `facts` joins the refs a `where` may reach through. */
const READS: Readonly<
	Record<string, (read: RuleReader, stored: Stored) => Effect.Effect<Page<unknown>, ReadFailed>>
> = {
	contract_terms: (read, stored) => {
		const asked: Asked<'contract_terms'> = { name: 'facts', ...stored };
		return read.contract_terms(asked);
	},
	employee_balance: (read, stored) => {
		const asked: Asked<'employee_balance'> = { name: 'row', ...stored };
		return read.employee_balance(asked);
	},
	entity_change: (read, stored) => {
		const asked: Asked<'entity_change'> = { name: 'row', ...stored };
		return read.entity_change(asked);
	},
	holiday: (read, stored) => {
		const asked: Asked<'holiday'> = { name: 'row', ...stored };
		return read.holiday(asked);
	},
	leave_catalog_entry: (read, stored) => {
		const asked: Asked<'leave_catalog_entry'> = { name: 'facts', ...stored };
		return read.leave_catalog_entry(asked);
	},
	leave_catalog_entry_day: (read, stored) => {
		const asked: Asked<'leave_catalog_entry_day'> = { name: 'default', ...stored };
		return read.leave_catalog_entry_day(asked);
	},
	obligation: (read, stored) => {
		const asked: Asked<'obligation'> = { name: 'row', ...stored };
		return read.obligation(asked);
	},
	payroll_run: (read, stored) => {
		const asked: Asked<'payroll_run'> = { name: 'row', ...stored };
		return read.payroll_run(asked);
	},
	// a draft's payslip is a calculation: a read that counts what was paid asks for a closed run by `state`
	payslip: (read, stored) => {
		const asked: Asked<'payslip'> = { name: 'facts', ...stored };
		return read.payslip(asked);
	},
	roster_entry: (read, stored) => {
		const asked: Asked<'roster_entry'> = { name: 'facts', ...stored };
		return read.roster_entry(asked);
	},
	shift_definition: (read, stored) => {
		const asked: Asked<'shift_definition'> = { name: 'row', ...stored };
		return read.shift_definition(asked);
	},
	workplace_case_catalog_entry: (read, stored) => {
		const asked: Asked<'workplace_case_catalog_entry'> = { name: 'facts', ...stored };
		return read.workplace_case_catalog_entry(asked);
	}
};
/** The refs a read answers as their row, given back to the law as the ids they are. */
const THROUGH = ['employment_id', 'leave_entry_id', 'payroll_run_id'];
/** What a law reads of a model that a ref of `THROUGH` holds for it: an entry's company, a payslip's company and month. */
const HELD: Readonly<Record<string, Readonly<Record<string, string>>>> = {
	leave_catalog_entry: { entity_id: 'employment_id' },
	payslip: { entity_id: 'payroll_run_id', period: 'payroll_run_id' },
	workplace_case_catalog_entry: { entity_id: 'employment_id' }
};
/** A `where` as the tables hold it: a test of what a ref holds asks the ref, unless the ref is named itself. */
const storedWhere = (model: string, where: JsonObject): JsonObject => {
	const held = Object.entries(HELD[model] ?? {}).filter(([field]) => where[field] !== undefined);
	const stored: Record<string, Json> = Object.fromEntries(
		Object.entries(where).filter(([field]) => !held.some(([own]) => own === field))
	);
	for (const [field, ref] of held) {
		const { is } = objectValue(stored[ref]);
		if (stored[ref] === undefined || isJsonObject(is))
			stored[ref] = { is: { ...objectValue(is), [field]: where[field] ?? null } };
	}
	return stored;
};

export const pathValue = (value: unknown, path: string): unknown => {
	let current = value;
	for (const part of path.split('.')) {
		if (current === null || current === undefined || typeof current !== 'object') return undefined;
		current = Reflect.get(current, part);
	}
	return current;
};

/** A hole of a declared read, a value worked out from the row it is read for: the paths it reads, and what fills it. */
interface Hole {
	readonly reads: readonly string[];
	readonly fill: (data: object) => unknown;
}
const holeOf = (source: string): Hole => {
	const text = source.trim();
	if (/^[+-]?\d+(\.\d+)?$/.test(text)) return { reads: [], fill: () => Number(text) };
	const path = /^(?:ctx\.)?([\w.]+)$/.exec(text)?.[1];
	if (path !== undefined)
		return {
			reads: [path],
			fill: (data) => {
				const value = pathValue(data, path);
				return (isJsonObject(value) && typeof value.id === 'string' ? value.id : value) ?? null;
			}
		};
	const [, name, inner] = DATED_HOLE.exec(text) ?? [];
	if (name !== undefined && inner !== undefined) {
		const holes = inner.split(',').map(holeOf);
		return {
			reads: holes.flatMap(({ reads }) => reads),
			// no day has no month: the test it stands in finds nothing
			fill: (data) => {
				const [day = null, count = null] = holes.map(({ fill }) => fill(data));
				return typeof day === 'string' && PlainDate.parse(day) !== undefined
					? evaluate(`return ${name}(ctx.day, ctx.count);`, { day, count }, 'reads')
					: null;
			}
		};
	}
	const formula = `return ${text};`;
	return {
		reads: [...contextReads(formula).keys()],
		fill: (data) => evaluate(formula, data, 'reads')
	};
};
const DATED_HOLE = /^(month_start|month_end|add_days|add_months)\((.*)\)$/;
/** The hole a value of a declared read is: `{ var: … }`, or text that begins as one. */
const holeAt = (value: unknown): Hole | undefined => {
	if (typeof value === 'string')
		return value.startsWith('ctx.') || DATED_HOLE.test(value) ? holeOf(value) : undefined;
	return isDynObject(value) && Object.keys(value).length === 1 && typeof value.var === 'string'
		? holeOf(value.var)
		: undefined;
};
/** Every hole of a declared read. */
export const holesIn = (value: unknown): readonly Hole[] => {
	const hole = holeAt(value);
	if (hole !== undefined) return [hole];
	return typeof value === 'object' && value !== null ? Object.values(value).flatMap(holesIn) : [];
};
/** A declared read with its holes filled for one row. */
export const resolveRead = (value: unknown, data: object): unknown => {
	const hole = holeAt(value);
	if (hole !== undefined) return hole.fill(data);
	if (Array.isArray(value)) return value.map((item) => resolveRead(item, data));
	return isDynObject(value)
		? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveRead(item, data)]))
		: value;
};

export const whereOf = (layer: Json | undefined): JsonObject =>
	isJsonObject(layer) && isJsonObject(layer.where) ? layer.where : {};
/** The values a test names by `eq` or `in`; a hole not yet filled (`{ var: … }`) names none. */
const valuesOf = (test: unknown): readonly Json[] | undefined => {
	if (!isJsonObject(test) || (test.eq === undefined && test.in === undefined)) return undefined;
	if (test.eq !== undefined) return [test.eq];
	return Array.isArray(test.in) ? test.in.filter((value) => value !== null) : [];
};
/** The key a declared read is found by, its model's first the `where` tests with `eq` or `in`, and the values it names. */
export const keyOf = (model: string, where: JsonObject) => {
	const key = KEYS[model]?.find((path) => valuesOf(pathValue(where, path)) !== undefined);
	const values = key === undefined ? [] : (valuesOf(pathValue(where, key)) ?? []);
	return { key, values: new Set(values.filter((value) => typeof value === 'string')) };
};
/** Why a law may not declare this read, if it may not. */
export const unreadable = (model: string, where: JsonObject): string | undefined => {
	const law = LAW_ROWS.some((family) => family === model);
	const keys = law ? ['code'] : KEYS[model];
	if (keys === undefined) return `${model}: a registered read may not read this model.`;
	const tested = Object.keys(where);
	// the law in force, and a stint as it stands on the row's day, are found by a key and tested by nothing else
	if (law || model === 'employment')
		if (tested.length > 1 || tested.some((field) => !keys.includes(field)))
			return `${model}: a registered read finds it by one of ${keys.join(', ')} alone.`;
	return !law && keyOf(model, where).key === undefined
		? `${model}: a registered read needs a key: one of ${keys.join(', ')} by eq or in.`
		: invalidWhere(where);
};

const idOrValue = (value: Json | undefined): Json =>
	(isJsonObject(value) && value.id !== undefined ? value.id : value) ?? null;
/** The tests a declared `where` may make: what each asks of the value a row holds. */
const TESTS: Readonly<Record<string, (held: Json, wanted: Json) => boolean>> = {
	eq: (held, wanted) => held === wanted,
	in: (held, wanted) => Array.isArray(wanted) && wanted.includes(held),
	is_null: (held, wanted) => (held === null) === wanted,
	like: (held, wanted) =>
		typeof held === 'string' &&
		typeof wanted === 'string' &&
		new RegExp(
			`^${wanted
				.split('%')
				.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
				.join('.*')}$`
		).test(held),
	gt: (held, wanted) => held !== null && wanted !== null && held > wanted,
	gte: (held, wanted) => held !== null && wanted !== null && held >= wanted,
	lt: (held, wanted) => held !== null && wanted !== null && held < wanted,
	lte: (held, wanted) => held !== null && wanted !== null && held <= wanted
};
/** Why a declared `where` cannot be tested, if it cannot. */
const invalidWhere = (where: JsonObject): string | undefined => {
	for (const [key, test] of Object.entries(where)) {
		const inner = key === 'or' ? test : isJsonObject(test) ? test.is : undefined;
		const problem =
			inner !== undefined
				? [inner].flat().filter(isJsonObject).map(invalidWhere).find(Boolean)
				: isJsonObject(test) && Object.keys(test).every((op) => Object.hasOwn(TESTS, op))
					? undefined
					: `${key}: a registered read tests a field with ${Object.keys(TESTS).join(', ')}.`;
		if (problem !== undefined) return problem;
	}
	return undefined;
};
/** Whether a row answers a declared `where`: its tests, `or`, and `is` through a ref the read answered as its row. */
export const matches = (row: JsonObject, where: JsonObject): boolean =>
	Object.entries(where).every(([key, test]) => {
		if (key === 'or')
			return Array.isArray(test) && test.some((one) => isJsonObject(one) && matches(row, one));
		if (!isJsonObject(test)) return false;
		const held = row[key];
		if (isJsonObject(test.is)) return isJsonObject(held) && matches(held, test.is);
		return Object.entries(test).every(
			([op, wanted]) => TESTS[op]?.(idOrValue(held), wanted) === true
		);
	});

/** A date or a period (`2026-01`): what the database takes as a bound. */
const isBound = (value: Json): value is string =>
	typeof value === 'string' && /^\d{4}-\d{2}(-\d{2})?$/.test(value);
/**
 * One `where` that takes every row any of these takes: a field each of them tests, by all the values they name, or
 * from their earliest bound to their latest, or for the absence they all ask. `matches` then picks each one's own.
 */
const widest = (wheres: readonly JsonObject[]): JsonObject =>
	Object.fromEntries(
		Object.keys(wheres[0] ?? {}).flatMap((field): [string, JsonObject][] => {
			const tests = wheres.map((where) => where[field]).filter(isJsonObject);
			if (tests.length < wheres.length) return [];
			const inner = tests.map((test) => test.is).filter(isJsonObject);
			if (inner.length === tests.length) {
				const is = widest(inner);
				return Object.keys(is).length === 0 ? [] : [[field, { is }]];
			}
			const named = [...new Set(tests.flatMap((test) => valuesOf(test) ?? [null]))];
			const [value = null] = named;
			if (named.length === 1 && value !== null) return [[field, { eq: value }]];
			if (named.length > 0 && named.length <= 1000 && named.every(Predicate.isString))
				return [[field, { in: named }]];
			const from = tests.map((test) => test.gte ?? test.gt ?? test.eq ?? null);
			const to = tests.map((test) => test.lte ?? test.lt ?? test.eq ?? null);
			const absent = new Set(tests.map((test) => test.is_null ?? null));
			const test = {
				...(from.every(isBound) ? { gte: from.toSorted()[0] ?? null } : {}),
				...(to.every(isBound) ? { lte: to.toSorted().at(-1) ?? null } : {}),
				...(absent.size === 1 && !absent.has(null) ? { is_null: tests[0]?.is_null ?? null } : {})
			};
			return Object.keys(test).length === 0 ? [] : [[field, test]];
		})
	);

/**
 * Every declared read of a batch, in one request: each model once, for the rows any of its reads takes, those found by
 * one key together. Each answer is its read's rows: those its own `where` picks, a ref reached through given back as
 * its id. A key a hole left empty finds no row.
 */
export const ruleRead = Effect.fnUntraced(function* (
	read: RuleReader,
	needs: readonly { readonly model: string; readonly where: JsonObject }[]
) {
	const asked = needs.map(({ model, where }) => ({
		model,
		where,
		stored: storedWhere(model, where),
		...keyOf(model, where)
	}));
	const answer = yield* queryRows(
		Object.fromEntries(
			[
				...Map.groupBy(
					asked.filter(({ values }) => values.size > 0),
					({ model }) => model
				)
			].flatMap(([model, own]) => {
				const sent = READS[model]?.(read, {
					where: {
						or: [...Map.groupBy(own, ({ key }) => key).values()].flatMap((alike) =>
							Arr.chunksOf(
								[...new Map(alike.map(({ stored }) => [stableJson(stored), stored])).values()],
								1000
							).map(widest)
						)
					},
					limit: 10000
				});
				return sent === undefined ? [] : [[model, sent]];
			})
		)
	);
	const found: Readonly<Record<string, readonly JsonObject[]>> = Object.fromEntries(
		Object.entries(answer).map(([model, rows]) => {
			const held = Object.entries(HELD[model] ?? {});
			return [
				model,
				rows.filter(isJsonObject).map((row) => ({
					...row,
					...Object.fromEntries(
						held.map(([field, ref]) => [field, objectValue(row[ref])[field] ?? null])
					)
				}))
			];
		})
	);
	// each read tests only the rows its key finds
	const byKey = new Map<string, Map<Json, JsonObject[]>>();
	return asked.map(({ model, where, key, values }): readonly JsonObject[] => {
		if (key === undefined) return [];
		const rows = found[model] ?? [];
		const at = `${model}/${key}`;
		const held =
			byKey.get(at) ??
			Map.groupBy(rows, (row) => refId(pathValue(row, key.replaceAll('.is.', '.'))) ?? null);
		byKey.set(at, held);
		const [value, ...more] = values;
		return (value === undefined ? [] : more.length > 0 ? rows : (held.get(value) ?? []))
			.filter((row) => matches(row, where))
			.map((row) => ({
				...row,
				...Object.fromEntries(
					THROUGH.flatMap((field) => (field in row ? [[field, idOrValue(row[field])]] : []))
				)
			}));
	});
});
