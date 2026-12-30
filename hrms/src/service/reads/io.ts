import { Effect, Record as Records, Schema } from 'effect';
import {
	id_of,
	type Cursor,
	type Id,
	type Page,
	type QueryAnswer,
	type QueryRead,
	type SnapshotQuery
} from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import {
	Refusal,
	calculated,
	getErrorMessage,
	jsonValues,
	type CalculatedRoots
} from '../foundation/+service.js';

const JsonRecord = Schema.Record(Schema.String, Schema.Json);
const decodeRows = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Array(JsonRecord)));
export type IdModel = Parameters<typeof id_of>[0];

/** A server body's reads: every one is a literal over a model's named query, bounded by its `limit`. */
export type Reader = SnapshotQuery['query'];
type PageReadFailed = Effect.Error<ReturnType<PageContext['refresh']>>;
/** Where a page starts: nowhere for the first, the last one's `next` for each after it. */
type From = { readonly after?: Cursor };
type QueryParamName<C extends keyof Reader> = Reader[C] extends (read: infer R) => unknown
	? R extends { readonly name: infer N }
		? N
		: never
	: never;
/** The reads a page and a server body both make: `ctx.query` of either. */
export type AnyReader = {
	readonly [C in keyof Reader]: {
		read<const R extends { readonly name: QueryParamName<C> } & QueryRead<C, R['name']>>(
			read: R
		): Effect.Effect<QueryAnswer<C, R>, PageReadFailed>;
	}['read'];
};
/**
 * One read of `queryRows`: a page, refused where rows are left past it (no calculation works on a cut page), or, for one
 * that may outgrow a page, a read of each page from the last one's cursor.
 */
type Read<E> = Effect.Effect<Page<unknown>, E> | ((from: From) => Effect.Effect<Page<unknown>, E>);
type Answers<R> = {
	readonly [N in keyof R]: R[N] extends (from: From) => infer P
		? Effect.Success<P>
		: Effect.Success<R[N]>;
};

/** The rows after a page, each next page read by the last one's cursor: a read a run may outgrow one page of. */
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
/** Every row of a read: its one page, or all its pages. */
const rowsOf = <E>(name: string, read: Read<E>) =>
	typeof read === 'function'
		? Effect.flatMap(read({}), (first) =>
				Effect.map(
					restOf(first, (after) => read({ after })),
					(later) => [...first.rows, ...later]
				)
			)
		: Effect.flatMap(read, (page) =>
				page.next === null
					? Effect.succeed(page.rows)
					: Effect.fail(
							new Refusal({
								message: `${name}: more rows than its read's limit; calculation cannot use an incomplete page.`
							})
						)
			);
/**
 * Several reads in one request, their rows as the calculation's plain objects, each typed as its query's. The first pages
 * cross together; the others of a read by cursor follow.
 */
export const queryRows = <const R extends Readonly<Record<string, Read<unknown>>>, E>(
	reads: R & Readonly<Record<string, Read<E>>>
) =>
	Effect.forEach(
		Records.toEntries<string, Read<E>>(reads),
		([name, read]) => Effect.map(rowsOf(name, read), (rows) => [name, jsonValues(rows)] as const),
		{ concurrency: 'unbounded' }
	).pipe(
		Effect.flatMap((roots) =>
			Effect.try({
				try: (): CalculatedRoots<Answers<R>> => {
					const copies = decodeRows(Object.fromEntries(roots));
					if (!calculated<Answers<R>>(copies))
						throw new Refusal({ message: 'A decimal fact did not read as a number.' });
					return copies;
				},
				catch: (error) =>
					error instanceof Refusal ? error : new Refusal({ message: getErrorMessage(error) })
			})
		)
	);

export function idOf<C extends IdModel>(model: C, value: unknown): Id<C> {
	return Schema.decodeUnknownSync(id_of(model))(value);
}

/** Ids of one model, each decoded: what a typed `in` filter takes. */
export const idsOf = <C extends IdModel>(model: C, values: Iterable<unknown>): Id<C>[] => {
	const decode = Schema.decodeUnknownSync(id_of(model));
	return [...new Set([...values].map(String))].map((value) => decode(value));
};
