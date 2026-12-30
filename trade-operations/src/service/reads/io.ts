// What a read shared by the pages, server code and the tests is written against.
import type { QueryAnswer, QueryRead, SnapshotQuery } from '@norbital-ai/fuselage';
import type { Effect } from 'effect';

type Queries = SnapshotQuery['query'];
type QueryNameOf<C extends keyof Queries> = Queries[C] extends (read: infer R) => unknown
	? R extends { readonly name: infer N }
		? N
		: never
	: never;

/** A read anyone may make. A page's is live as well: it holds its answer, its failure and whether it is still under way. */
export interface Read<A, E> extends Effect.Effect<A, E> {
	readonly current?: A | undefined;
	readonly error?: E | undefined;
	readonly loading?: boolean;
}
/** A single model's read function restricted to a subset of named queries. */
export type ModelReader<
	C extends keyof Queries,
	Q extends QueryNameOf<C> = QueryNameOf<C>,
	E = unknown
> = {
	read<const R extends { readonly name: Q } & QueryRead<C, R['name']>>(
		read: R
	): Read<QueryAnswer<C, R>, E>;
}['read'];

/** Reads for a specific subset of models and query names (covariant with narrowed `PageContext<P>` and server contexts). */
export type ReaderFor<E, Needs extends { readonly [C in keyof Queries]?: QueryNameOf<C> }> = {
	readonly query: {
		readonly [C in keyof Needs & keyof Queries]: ModelReader<C, Needs[C] & QueryNameOf<C>, E>;
	};
};

/** Reads by model and query name, whoever makes them: `ctx` of a page, of an automation or of a write callback. */
export type Reader<E> = {
	readonly query: {
		readonly [C in keyof Queries]: ModelReader<C, QueryNameOf<C>, E>;
	};
};
