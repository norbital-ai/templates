import { isJsonObject, stableJson, type Json, type JsonObject } from '../foundation/+service.ts';

/**
 * A dated change: from `effective_from`, the values in `patch` are now these. A patch holds only what it changes;
 * `null` takes a value away. A person's, a company's and a law's changes are all read by the one fold below.
 */
export interface Change {
	readonly id: string;
	readonly effective_from: string;
	readonly patch: JsonObject;
}

/** One dated fact as a profile lists it: from `from`, `name` is `value`. An empty value takes the fact away. */
export interface Fact {
	readonly name: string;
	readonly value: Json;
	readonly from: string;
}

/** How a dated model holds its facts: `fields` as its own fields, any other name as a key of its `record` field. */
export interface FactShape {
	readonly fields: readonly string[];
	readonly record?: string;
	/** Fields of the row that are no dated fact (the day a change was signed): listed and stored, never taken away. */
	readonly attributes?: readonly string[];
	/** Own object fields listed key by key, each a fact named `<field>.<key>`. */
	readonly keyed?: readonly string[];
}

/** The day a fact that never changed is true as of, where no first day is known: before any month a law here can price. */
export const ALWAYS = '2000-01-01';

/** Where a value sits in the folded state: its keys joined, as `subtotal/GROSS/expression` or `rate`. */
const SEP = '/';

const cmpStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * How deep a patch is read: so many keys, or whether the value at a path is read key by key. Below that a value is
 * replaced whole.
 */
export type Depth = number | ((path: readonly string[]) => boolean);

/** Whether the value at `path` is read key by key. */
export const opens = (depth: Depth, path: readonly string[]) =>
	typeof depth === 'number' ? path.length < depth : depth(path);

/** How many of a path's keys reach the value a patch replaces whole: the rest name a part of that value. */
export const leafLength = (depth: Depth, path: readonly string[]): number => {
	for (let length = 1; length < path.length; length++)
		if (!opens(depth, path.slice(0, length))) return length;
	return path.length;
};

/** The values a patch names, by path. A patch is read as deep as `depth` says; below that a value is replaced whole. */
export const leaves = (
	patch: JsonObject,
	depth: Depth,
	prefix: readonly string[] = []
): readonly (readonly [string, Json])[] =>
	Object.entries(patch).flatMap(([key, value]) =>
		isJsonObject(value) && opens(depth, [...prefix, key])
			? leaves(value, depth, [...prefix, key])
			: [[[...prefix, key].join(SEP), value] as const]
	);

/**
 * The patch that turns `before` into `after`, both whole documents: a changed value whole, a value gone as `null`.
 * Read as deep as the document is folded, so what the edit left alone is not restated.
 */
export const patchOf = (
	before: JsonObject,
	after: JsonObject,
	depth: Depth,
	prefix: readonly string[] = []
): JsonObject =>
	Object.fromEntries(
		[...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap(
			(key): (readonly [string, Json])[] => {
				const was = before[key];
				const now = after[key];
				if (now === undefined || now === null)
					return was === undefined || was === null ? [] : [[key, null]];
				if (isJsonObject(now) && opens(depth, [...prefix, key])) {
					const inner = patchOf(isJsonObject(was) ? was : {}, now, depth, [...prefix, key]);
					return Object.keys(inner).length === 0 ? [] : [[key, inner]];
				}
				return stableJson(was) === stableJson(now) ? [] : [[key, now]];
			}
		)
	);

const clearOwners = (
	held: Json | undefined,
	depth: Depth,
	set_by: Record<string, string>,
	prefix: string[],
	path: string
): void => {
	delete set_by[path];
	if (!isJsonObject(held) || !opens(depth, prefix)) return;
	for (const [key, value] of Object.entries(held)) {
		prefix.push(key);
		clearOwners(value, depth, set_by, prefix, `${path}${SEP}${key}`);
		prefix.pop();
	}
};

const applyWithOwners = (
	state: JsonObject,
	patch: JsonObject,
	depth: Depth,
	rowId: string,
	set_by: Record<string, string>,
	prefix: string[],
	parentPath: string
): JsonObject => {
	const next: Record<string, Json> = { ...state };
	for (const [key, value] of Object.entries(patch)) {
		const held = next[key];
		const path = parentPath === '' ? key : `${parentPath}${SEP}${key}`;
		prefix.push(key);
		if (value === null) {
			delete next[key];
			if (held !== undefined) clearOwners(held, depth, set_by, prefix, path);
		} else if (isJsonObject(value) && opens(depth, prefix)) {
			next[key] = applyWithOwners(
				isJsonObject(held) ? held : {},
				value,
				depth,
				rowId,
				set_by,
				prefix,
				path
			);
		} else {
			if (held !== undefined && isJsonObject(held) && opens(depth, prefix))
				clearOwners(held, depth, set_by, prefix, path);
			next[key] = value;
			set_by[path] = rowId;
		}
		prefix.pop();
	}
	return next;
};

const isOrdered = (rows: readonly Change[]): boolean => {
	for (let i = 1; i < rows.length; i++) {
		const prev = rows[i - 1],
			curr = rows[i];
		if (prev === undefined || curr === undefined) continue;
		const cmp = cmpStr(prev.effective_from, curr.effective_from);
		if (cmp > 0 || (cmp === 0 && cmpStr(prev.id, curr.id) > 0)) return false;
	}
	return true;
};

export const ordered = (rows: readonly Change[]) =>
	isOrdered(rows)
		? rows
		: rows.toSorted((a, b) => cmpStr(a.effective_from, b.effective_from) || cmpStr(a.id, b.id));

/**
 * What is in force on a day: the changes dated on or before it, applied oldest first. `set_by` names the change that
 * last set each path, so a value wrong since it was set is corrected on that row.
 */
export const inForce = (
	rows: readonly Change[],
	day: string,
	depth: Depth = 1
): { readonly state: JsonObject; readonly set_by: Readonly<Record<string, string>> } => {
	let state: JsonObject = {};
	const set_by: Record<string, string> = {};
	const prefix: string[] = [];
	for (const row of ordered(rows)) {
		if (row.effective_from > day) break;
		state = applyWithOwners(state, row.patch, depth, row.id, set_by, prefix, '');
	}
	return { state, set_by };
};

const put = (state: JsonObject, keys: readonly string[], value: Json | undefined): JsonObject => {
	const [key, ...rest] = keys;
	if (key === undefined) return state;
	const next: Record<string, Json> = { ...state };
	if (rest.length === 0) {
		if (value === undefined) delete next[key];
		else next[key] = value;
		return next;
	}
	const held = next[key];
	const inner = put(isJsonObject(held) ? held : {}, rest, value);
	// a key left holding nothing no longer says anything
	if (value === undefined && Object.keys(inner).length === 0) delete next[key];
	else next[key] = inner;
	return next;
};

/**
 * A correction: the values were always so. Each goes on the change that set it, and one nothing set goes on the first
 * change. A value taken away leaves every change that set it or anything under it. `set_by` is the fold's, on the day
 * being corrected; the answer is the patch each touched change now holds.
 */
export const corrected = (
	rows: readonly Change[],
	set_by: Readonly<Record<string, string>>,
	patch: JsonObject,
	depth: Depth = 1
): ReadonlyMap<string, JsonObject> => {
	const first = ordered(rows)[0];
	const held = new Map(rows.map((row) => [row.id, row.patch]));
	const out = new Map<string, JsonObject>();
	const write = (id: string, path: string, value: Json | undefined) =>
		out.set(id, put(out.get(id) ?? held.get(id) ?? {}, path.split(SEP), value));
	for (const [path, value] of leaves(patch, depth)) {
		if (value !== null) {
			const owner = set_by[path] ?? first?.id;
			if (owner !== undefined) write(owner, path, value);
			continue;
		}
		for (const row of rows)
			for (const [other] of leaves(row.patch, depth))
				if (other === path || other.startsWith(`${path}${SEP}`)) write(row.id, other, undefined);
	}
	return out;
};

/** The first day a write touches: the earliest an altered row was or is dated; none where the rows say the same. */
export const firstTouched = (
	before: readonly Change[],
	after: readonly Change[]
): string | undefined => {
	const said = (rows: readonly Change[]) =>
		new Map(rows.map((row) => [stableJson(row), row.effective_from]));
	const [was, is] = [said(before), said(after)];
	return [...was, ...is]
		.flatMap(([row, day]) => (was.has(row) && is.has(row) ? [] : [day]))
		.toSorted()[0];
};

/** Whether a range holds any day of `from` to `to`, or the one day. */
export const covers = (range: unknown, from: string, to = from): boolean => {
	if (!isJsonObject(range)) return false;
	const start = range.from,
		end = range.to;
	return (
		typeof start === 'string' &&
		start <= to &&
		(end === null || end === undefined || (typeof end === 'string' && end >= from))
	);
};

const heldFactMap = (row: JsonObject, shape: FactShape): Record<string, Json> => {
	const record = shape.record === undefined ? undefined : row[shape.record];
	return {
		...Object.fromEntries(
			(Array.isArray(row.clears) ? row.clears : []).map((name): [string, Json] => [
				String(name),
				null
			])
		),
		...Object.fromEntries(
			[...shape.fields, ...(shape.attributes ?? [])].flatMap((name): [string, Json][] => {
				const value = row[name];
				return value == null ? [] : [[name, value]];
			})
		),
		...Object.fromEntries(
			(shape.keyed ?? []).flatMap((field) =>
				Object.entries(isJsonObject(row[field]) ? row[field] : {}).flatMap(
					([key, value]): [string, Json][] => (value === null ? [] : [[`${field}.${key}`, value]])
				)
			)
		),
		...Object.fromEntries(
			Object.entries(isJsonObject(record) ? record : {}).filter(([, value]) => value !== null)
		)
	};
};

/** The facts a family's stored rows hold: one per value a row sets or takes away, dated as its row, by name then date. */
export const factsOf = (rows: readonly JsonObject[], shape: FactShape): readonly Fact[] =>
	rows
		.flatMap((row) =>
			Object.entries(heldFactMap(row, shape)).map(([name, value]) => ({
				name,
				value,
				from: String(row.effective_from)
			}))
		)
		.toSorted((a, b) => cmpStr(a.name, b.name) || cmpStr(a.from, b.from));

const factTarget = (row: JsonObject) => ({ id: row.id ?? null, revision: row.revision ?? null });

/**
 * The writes that store a list of facts as typed: the facts of one date are one row. A date with no row gains one, a
 * row whose facts differ is rewritten, and a row left with no fact is deleted. A fact with no name or date is not
 * stored; of two with one name and date, the later in the list stands.
 */
export const factWrites = (
	rows: readonly JsonObject[],
	facts: readonly Fact[],
	owner: JsonObject,
	shape: FactShape
): {
	readonly create: readonly JsonObject[];
	readonly update: readonly JsonObject[];
	readonly delete: readonly JsonObject[];
	/** The dates of the rows written. */
	readonly dates: readonly string[];
} => {
	const wanted = new Map(
		[
			...Map.groupBy(
				facts.filter((fact) => fact.name !== '' && fact.from !== ''),
				(fact) => fact.from
			)
		].map(([from, list]) => [from, Object.fromEntries(list.map((fact) => [fact.name, fact.value]))])
	);
	const stored = new Map(rows.map((row) => [String(row.effective_from), row]));
	const own = [...shape.fields, ...(shape.attributes ?? [])];
	const part = (name: string) => (shape.keyed ?? []).find((field) => name.startsWith(`${field}.`));
	const body = (named: Record<string, Json>): Record<string, Json> => ({
		...Object.fromEntries(own.map((name) => [name, named[name] ?? null])),
		...Object.fromEntries(
			(shape.keyed ?? []).map((field): [string, Json] => {
				const keys = Object.entries(named).flatMap(([name, value]): [string, Json][] =>
					part(name) === field && value !== null ? [[name.slice(field.length + 1), value]] : []
				);
				return [field, keys.length === 0 ? null : Object.fromEntries(keys)];
			})
		),
		...(shape.record === undefined
			? {}
			: {
					[shape.record]: Object.fromEntries(
						Object.entries(named).filter(
							([name, value]) => value !== null && !own.includes(name) && part(name) === undefined
						)
					)
				}),
		clears: Object.keys(named).filter(
			(name) => named[name] === null && !(shape.attributes ?? []).includes(name)
		)
	});
	const added = [...wanted].filter(([from]) => !stored.has(from));
	const changed = [...wanted].flatMap(([from, named]) => {
		const row = stored.get(from);
		return row === undefined || stableJson(heldFactMap(row, shape)) === stableJson(named)
			? []
			: [{ from, row, named }];
	});
	const gone = [...stored].filter(([from]) => !wanted.has(from));
	return {
		create: added.map(([from, named]) => ({
			...owner,
			effective_from: from,
			...Object.fromEntries(
				Object.entries(body(named)).filter(
					([, value]) => value !== null && !(Array.isArray(value) && value.length === 0)
				)
			)
		})),
		update: changed.map(({ row, named }) => ({ target: factTarget(row), set: body(named) })),
		delete: gone.map(([, row]) => ({ target: factTarget(row) })),
		dates: [
			...added.map(([from]) => from),
			...changed.map(({ from }) => from),
			...gone.map(([from]) => from)
		]
	};
};
