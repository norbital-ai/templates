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
import type { PageContext } from '@norbital-ai/fuselage/page';
import { JsonObject } from './contracts.js';
import { calculated, getErrorMessage, isJsonObject, jsonValues, Refusal } from './foundation.js';

const decodeRows = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Array(JsonObject)));
const decodeObject = Schema.decodeUnknownSync(JsonObject);
export type IdModel = Parameters<typeof id_of>[0];

/** A server body's typed read: every request is a literal over model names, bounded by its `limit`. */
export type Reader = SnapshotQuery['query'];
type PageReadFailed = Effect.Error<ReturnType<PageContext['refresh']>>;
/** A typed read made on a page or by a server body. */
export type AnyReader = <const R extends ReadRequestBase>(
	request: ReadRequest<R>
) => Effect.Effect<ReadAnswer<R>, PageReadFailed>;
const isPage = (page: unknown): page is Page<unknown> =>
	Predicate.hasProperty(page, 'rows') && Array.isArray(page.rows);
const pageOf = (name: string, page: unknown): Effect.Effect<Page<unknown>, Refusal> =>
	isPage(page)
		? Effect.succeed(page)
		: Effect.fail(new Refusal({ message: `${name}: the read answered no rows.` }));
/** An answer's roots as plain objects, each typed as its read layer; `rest` reads what a root has past its page. */
const rowsOf = <R extends ReadRequestBase, E>(
	answer: Effect.Effect<ReadAnswer<R>, E>,
	rest: (
		name: keyof R & string,
		page: Page<unknown>,
		pages: ReadAnswer<R>
	) => Effect.Effect<readonly unknown[], E | Refusal>
) =>
	answer.pipe(
		Effect.flatMap((pages) =>
			Effect.forEach(
				Records.toEntries(
					Records.map<keyof R & string, unknown, Effect.Effect<readonly unknown[], E | Refusal>>(
						pages,
						(held, name) =>
							Effect.flatMap(pageOf(name, held), (page) =>
								page.next == null
									? Effect.succeed(page.rows)
									: Effect.map(rest(name, page, pages), (later) => [...page.rows, ...later])
							)
					)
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
	rowsOf<R, ReadFailed>(read(request), (name, _, pages) => {
		const more = rest[name];
		return more === undefined
			? Effect.fail(
					new Refusal({
						message: `${name}: more rows than its read's limit; calculation cannot use an incomplete page.`
					})
				)
			: more(pages);
	});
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
/** `queryRows` for a report, on a page or a server: every root reads on past its `limit`, so none is cut. */
export const everyRow = <const R extends ReadRequestBase>(
	read: AnyReader,
	request: ReadRequest<R>
) =>
	rowsOf<R, PageReadFailed>(read(request), (name, first) =>
		restOf(first, (after) => {
			const next: ReadRequestBase = { [name]: { ...request[name], after } };
			return read(next).pipe(
				Effect.flatMap((pages: Readonly<Record<string, unknown>>) => pageOf(name, pages[name]))
			);
		})
	);
/** The id a ref holds, read as its id or as its row. */
export const refId = (value: unknown): string | undefined =>
	typeof value === 'string'
		? value
		: isJsonObject(value) && typeof value.id === 'string'
			? value.id
			: undefined;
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
