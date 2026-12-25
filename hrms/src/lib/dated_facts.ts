import { id_of } from '@norbital-ai/fuselage';
import { Option, Schema } from 'effect';
import { isJsonObject, stableJson, type Json, type JsonObject } from './foundation.js';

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

const held = (row: JsonObject, shape: FactShape): Record<string, Json> => {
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
			Object.entries(held(row, shape)).map(([name, value]) => ({
				name,
				value,
				from: String(row.effective_from)
			}))
		)
		.toSorted((a, b) => a.name.localeCompare(b.name) || a.from.localeCompare(b.from));

const target = (row: JsonObject) => ({ id: row.id ?? null, revision: row.revision ?? null });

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
		return row === undefined || stableJson(held(row, shape)) === stableJson(named)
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
		update: changed.map(({ row, named }) => ({ target: target(row), set: body(named) })),
		delete: gone.map(([, row]) => ({ target: target(row) })),
		dates: [
			...added.map(([from]) => from),
			...changed.map(({ from }) => from),
			...gone.map(([from]) => from)
		]
	};
};

/**
 * The rows of `factWrites` as the writes of the dated model `of` take them, each value read as the kind its field holds.
 * `unfinished`: a row does not read yet, such as a rate without its amount, and a form that holds one is not saved.
 */
export const factRows = <const Of extends Parameters<typeof id_of>[0], Created, Changed>(
	of: Of,
	created: Schema.ConstraintDecoder<Created>,
	changed: Schema.ConstraintDecoder<Changed>
) => {
	const whole = { onExcessProperty: 'error' } as const;
	const targetOf = Schema.decodeUnknownOption(
		Schema.Struct({ id: id_of(of), revision: Schema.Int })
	);
	const createdOf = Schema.decodeUnknownOption(created);
	const changedOf = Schema.decodeUnknownOption(changed);
	return (writes: Pick<ReturnType<typeof factWrites>, 'create' | 'update' | 'delete'>) => {
		const create = writes.create.map((row) => createdOf(row, whole));
		const update = writes.update.map(({ target, set }) =>
			Option.all({ target: targetOf(target), set: changedOf(set, whole) })
		);
		return {
			create: create.flatMap(Option.toArray),
			update: update.flatMap(Option.toArray),
			delete: writes.delete.flatMap(({ target }) =>
				Option.toArray(Option.map(targetOf(target), (stored) => ({ target: stored })))
			),
			unfinished: create.some(Option.isNone) || update.some(Option.isNone)
		};
	};
};
