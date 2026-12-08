import { Effect, Predicate, Record as Records, Schema } from 'effect';
import {
	id_of,
	type Cursor,
	type Id,
	type Page,
	type ReadAnswer,
	type ReadRequest,
	type ReadRequestBase,
	type SnapshotQuery
} from '@norbital-ai/fuselage';
import type { ReadFailed } from '@norbital-ai/fuselage/errors';
import { JsonObject } from './contracts.js';
import { calculated, getErrorMessage, jsonValues, Refusal } from './foundation.js';

const decodeRows = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Array(JsonObject)));
const decodeObject = Schema.decodeUnknownSync(JsonObject);
type IdModel = Parameters<typeof id_of>[0];

/** A server body's typed read: every request is a literal over model names, bounded by its `limit`. */
export type Reader = SnapshotQuery['query'];
/**
 * One typed, bounded read, its rows as the calculation's plain objects, each typed as its read layer. A root that did
 * not fit its `limit` is refused: no calculation works on a cut page. A root a calculation may outgrow one page of reads
 * on by cursor (`rest`, with `restOf`): its first page crosses with the request, the others follow it.
 */
export const queryRows = <const R extends ReadRequestBase>(
	read: Reader,
	request: ReadRequest<R>,
	rest: {
		readonly [N in keyof R]?: (
			answer: ReadAnswer<R>
		) => Effect.Effect<readonly unknown[], ReadFailed>;
	} = {}
) =>
	read(request).pipe(
		Effect.flatMap((pages) =>
			Effect.forEach(
				Records.toEntries(
					Records.map<
						keyof R & string,
						unknown,
						Effect.Effect<readonly unknown[], ReadFailed | Refusal>
					>(pages, (page, name) => {
						if (!Predicate.hasProperty(page, 'rows') || !Array.isArray(page.rows))
							return Effect.fail(new Refusal({ message: `${name}: the read answered no rows.` }));
						const first: readonly unknown[] = page.rows;
						if (!Predicate.hasProperty(page, 'next') || page.next == null)
							return Effect.succeed(first);
						const more = rest[name];
						return more === undefined
							? Effect.fail(
									new Refusal({
										message: `${name}: more rows than its read's limit; calculation cannot use an incomplete page.`
									})
								)
							: Effect.map(more(pages), (later) => [...first, ...later]);
					})
				),
				([name, rows]) => Effect.map(rows, (all) => [name, jsonValues(all)] as const),
				{ concurrency: 'unbounded' }
			).pipe(
				Effect.flatMap((roots) =>
					Effect.try({
						try: () => {
							const copies = decodeRows(Object.fromEntries(roots));
							if (!calculated(copies, pages))
								throw new Refusal({ message: 'A decimal fact did not read as a number.' });
							return copies;
						},
						catch: (error) =>
							error instanceof Refusal ? error : new Refusal({ message: getErrorMessage(error) })
					})
				)
			)
		)
	);
/** The rows after a page, each next page read by the last one's cursor: a root a run may outgrow one page of. */
export const restOf = Effect.fnUntraced(function* <Row, E>(
	first: Page<Row>,
	page: (after: Cursor) => Effect.Effect<Page<Row>, E>
) {
	const rows: Row[] = [];
	for (let after = first.next; after !== null;) {
		const got = yield* page(after);
		rows.push(...got.rows);
		after = got.next;
	}
	return rows;
});
export function idOf<C extends IdModel>(model: C, value: unknown): Id<C> {
	return Schema.decodeUnknownSync(id_of(model))(value);
}
/** Ids of one model, each decoded: what a typed `in` filter takes. */
export const idsOf = <C extends IdModel>(model: C, values: Iterable<unknown>): Id<C>[] => {
	const decode = Schema.decodeUnknownSync(id_of(model));
	return [...new Set([...values].map(String))].map((value) => decode(value));
};
export const valueText = (row: JsonObject, key: string): string => {
	const value = row[key];
	if (typeof value !== 'string') throw new Refusal({ message: `${key}: missing text fact.` });
	return value;
};
// a row's own object is decoded once however often a calculation asks for it
const objects = new WeakMap<object, JsonObject>();
export const objectValue = (value: unknown): JsonObject => {
	const held = typeof value === 'object' && value !== null ? objects.get(value) : undefined;
	if (held !== undefined) return held;
	const decoded = decodeObject(jsonValues(value));
	if (typeof value === 'object' && value !== null) objects.set(value, decoded);
	objects.set(decoded, decoded);
	return decoded;
};
