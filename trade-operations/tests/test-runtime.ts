import {
	input_schema,
	type Id,
	type Kind,
	type ModelName,
	type ReadAnswer,
	type ReadRequest,
	type ReadRequestBase
} from '@norbital-ai/fuselage';
import { BigDecimal, Context, Effect, Layer, Predicate, Schema } from 'effect';
import {
	TestWorkspace,
	type Caller,
	type Kit,
	type TestOptions,
	type TestPorts
} from '@norbital-ai/fuselage-cli/test';
import type { EngineManifest } from '@norbital-ai/fuselage/engine';
/** Each caller owns this workspace's scope and every engine service it acquired. */
export const workspace = Effect.fnUntraced(function* <P extends TestPorts = never>(
	options: TestOptions<P>
) {
	const services = yield* Layer.build(TestWorkspace.layer({ ...options }));
	const t = Context.get(services, TestWorkspace);
	/** A caller whose reads answer the request's own typed tree, checked against the running manifest. */
	const typed = (who: Caller) => ({
		...who,
		query: <const R extends ReadRequestBase>(request: ReadRequest<R>) =>
			who
				.query(request)
				.pipe(Effect.flatMap(Schema.decodeUnknownEffect(answer<R>(t.manifest, request))))
	});
	/** A row as it now stands, the target a write names: its id at its stored revision. */
	const at = Effect.fnUntraced(function* <C extends ModelName>(model: C, id: Id<C>) {
		const revision = yield* t.db.value(Schema.Int, {
			text: `SELECT revision FROM ${model} WHERE id = $1`,
			params: [id]
		});
		return { id, revision };
	});
	/**
	 * A caller as a sign-in resolves them: the kit's holders carry no team tree, and a signed-in member's is their team
	 * and every team under it.
	 */
	const as = Effect.fnUntraced(function* (who: Parameters<Kit['as']>[0]) {
		if (!('id' in who) || typeof who.id !== 'string') return typed(yield* t.as(who));
		const teamTree = (yield* t.db.rows(Schema.Struct({ id: Schema.String }), {
			text: `WITH RECURSIVE tree AS (
				SELECT team AS id FROM sys_user WHERE id = $1 AND team IS NOT NULL
				UNION SELECT below.id FROM sys_team below JOIN tree ON below.parent = tree.id
			) SELECT id FROM tree`,
			params: [who.id]
		})).map((team) => team.id);
		return typed(yield* t.as({ ...who, teamTree }));
	});
	return {
		...t,
		at,
		as,
		visitor: (...args: Parameters<Kit['visitor']>) => Effect.map(t.visitor(...args), typed)
	};
});
export type Typed = Effect.Success<ReturnType<Effect.Success<ReturnType<typeof workspace>>['as']>>;
const OPTIONS = new Set([
	'where',
	'fields',
	'order_by',
	'limit',
	'search',
	'aggregate',
	'output',
	'after',
	'as_of'
]);
/**
 * The request's answer as the running manifest shapes it: each root a page or a single aggregate, each named field by its kind's own
 * codec (a ref's id, a system column), a ref layer in place of its key (the row or `null`) and a many-layer as its rows.
 * Only a value this schema admits takes the request's static answer type.
 */
const answer = <R extends ReadRequestBase>(m: EngineManifest, request: R) => {
	const value = (kind: Kind) => Schema.NullOr(Schema.toType(input_schema(kind)));
	const instant = Schema.toType(input_schema({ kind: 'instant' }));
	const system: Record<string, Schema.Top> = {
		id: Schema.String,
		revision: Schema.Int,
		created_at: instant,
		updated_at: instant,
		created_by: Schema.NullOr(Schema.String),
		updated_by: Schema.NullOr(Schema.String)
	};
	const plain = {
		text: { kind: 'text' },
		int: { kind: 'int' },
		bool: { kind: 'bool' },
		date: { kind: 'date' },
		instant: { kind: 'instant' }
	} as const satisfies Record<string, Kind>;
	/** A model's own fields, computed ones included, and references, as a row holds them. */
	const ownOf = (model: string): [string, Schema.Top][] => [
		...Object.entries(m.models[model]?.fields ?? {}).map(([name, kind]): [string, Schema.Top] => [
			name,
			value(kind)
		]),
		...Object.entries(m.models[model]?.computed ?? {}).map(
			([name, { kind, scale = 0 }]): [string, Schema.Top] => [
				name,
				value(kind === 'decimal' || kind === 'money' ? { kind: 'decimal', scale } : plain[kind])
			]
		),
		...Object.entries(m.relationships).flatMap(([key, spec]): [string, Schema.Top][] =>
			key.startsWith(`${model}.`) && typeof spec.to === 'string'
				? [
						[
							key.slice(model.length + 1),
							spec.optional === true ? Schema.NullOr(Schema.String) : Schema.String
						]
					]
				: []
		)
	];
	const row = (model: string, node: unknown): Schema.Top => {
		const layer = Predicate.isObject(node) ? node : {};
		const named = Array.isArray(layer['fields']) ? new Set(layer['fields'].map(String)) : undefined;
		const columns: Record<string, Schema.Top> = { id: Schema.String };
		const own = ownOf(model);
		if (Predicate.isObject(layer['aggregate'])) {
			const aggregate = layer['aggregate'];
			const fields = new Map(own);
			const field = (name: string): Schema.Top => {
				// a field of a record this one names
				const [relation = '', hop] = name.split('.');
				const target = m.relationships[`${model}.${relation}`]?.to;
				if (hop !== undefined && typeof target === 'string') {
					const schema = new Map(ownOf(target)).get(hop);
					if (schema) return Schema.NullOr(schema);
				}
				const systemField = Object.hasOwn(system, name) ? system[name] : undefined;
				const schema = fields.get(name) ?? (systemField ? Schema.NullOr(systemField) : undefined);
				if (!schema) throw new Error(`${model}.${name}: no aggregate field`);
				return schema;
			};
			const buckets =
				aggregate['by'] === undefined
					? []
					: Array.isArray(aggregate['by'])
						? aggregate['by']
						: [aggregate['by']];
			const columns: Record<string, Schema.Top> = {};
			if (buckets.length || aggregate['count'] === true) columns['count'] = Schema.Int;
			if (buckets.length)
				columns['key'] = Schema.Struct(
					Object.fromEntries(
						buckets.map((bucket) => {
							if (typeof bucket === 'string') return [bucket, field(bucket)];
							if (!Predicate.isObject(bucket)) throw new Error('Invalid calendar bucket');
							const name = Object.values(bucket)[0];
							if (typeof name !== 'string') throw new Error('Missing calendar field');
							field(name);
							return [name, value({ kind: 'date' })];
						})
					)
				);
			for (const measure of ['sum', 'avg', 'min', 'max'] as const) {
				const names = aggregate[measure];
				if (Array.isArray(names))
					columns[measure] = Schema.Struct(
						Object.fromEntries(
							names.map((name) => {
								if (typeof name !== 'string') throw new Error('Invalid measure field');
								const schema = field(name);
								return [
									name,
									measure === 'sum' || measure === 'avg'
										? value({ kind: 'decimal', scale: 0 })
										: schema
								];
							})
						)
					);
			}
			return Schema.Struct(columns);
		}
		for (const [name, value] of own) {
			if (named !== undefined && !named.has(name)) continue;
			columns[name] = named === undefined ? Schema.optionalKey(value) : value;
		}
		for (const [name, value] of Object.entries(system)) if (named?.has(name)) columns[name] = value;
		for (const [relation, child] of Object.entries(layer)) {
			if (OPTIONS.has(relation)) continue;
			const own = m.relationships[`${model}.${relation}`];
			const target = own?.to;
			if (typeof target === 'string') {
				columns[relation] =
					own?.optional === true ? Schema.NullOr(row(target, child)) : row(target, child);
				continue;
			}
			const many = Object.entries(m.relationships).find(
				([key, spec]) => spec.to === model && spec.inverse === relation && key.includes('.')
			);
			if (many === undefined) throw new Error(`${model}.${relation}: no relation`);
			columns[relation] = Schema.Array(row(many[0].slice(0, many[0].indexOf('.')), child));
		}
		return Schema.StructWithRest(Schema.Struct(columns), [
			Schema.Record(Schema.String, Schema.Unknown)
		]);
	};
	const rootAnswer = (model: string, node: unknown) => {
		const aggregate = Predicate.isObject(node) ? node['aggregate'] : undefined;
		if (Predicate.isObject(aggregate) && aggregate['by'] === undefined) return row(model, node);
		return Schema.Struct({
			rows: Schema.Array(row(model, node)),
			next: Schema.optionalKey(Schema.NullOr(Schema.String)),
			total: Schema.optionalKey(Schema.Number)
		});
	};
	const whole = Schema.Struct(
		Object.fromEntries(
			Object.entries(request).map(([root, node]) => [root, rootAnswer(root, node)])
		)
	);
	return Schema.declare<ReadAnswer<R>>((input): input is ReadAnswer<R> => Schema.is(whole)(input));
};
export type T = Effect.Success<ReturnType<typeof workspace>>;
/** Named integration slots use the catalogue's text identity; other fixture references use UUIDs. */
export const fixtureId = <C extends string>(model: C, value: string) =>
	Schema.decodeUnknownSync(
		Schema.declare<Id<C>>((input): input is Id<C> =>
			Schema.is(
				input_schema(model === 'sys_integration' ? { kind: 'text' } : { kind: 'ref', to: model })
			)(input)
		)
	)(value);
/** A decimal equal to `expected`: its exact text, or a `BigDecimal` of the same value. */
export const decimalText = (expected: string) => ({
	asymmetricMatch: (value: unknown) =>
		value === expected ||
		(BigDecimal.isBigDecimal(value) &&
			BigDecimal.Equivalence(value, BigDecimal.fromStringUnsafe(expected))),
	toString: () => `Decimal(${expected})`,
	getExpectedType: () => 'Decimal'
});
/** Whether a decimal text holds the expected value, whatever its scale. */
export const sameDecimal = (
	value: string | BigDecimal.BigDecimal | null | undefined,
	expected: string
) =>
	value != null &&
	BigDecimal.Equivalence(
		typeof value === 'string' ? BigDecimal.fromStringUnsafe(value) : value,
		BigDecimal.fromStringUnsafe(expected)
	);
export function firstRow<A>(rows: readonly A[]) {
	const row = rows[0];
	if (row === undefined) throw new Error('Fixture row required');
	return row;
}
