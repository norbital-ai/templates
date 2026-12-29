// What a read shared by the pages, server code and the tests is written against.
import type { QueryAnswer, QueryRead, SnapshotQuery } from '@norbital-ai/fuselage';
import type { Effect } from 'effect';

type Queries = SnapshotQuery['query'];
/** A read anyone may make. A page's is live as well: it holds its answer, its failure and whether it is still under way. */
export interface Read<A, E> extends Effect.Effect<A, E> {
	readonly current?: A | undefined;
	readonly error?: E | undefined;
	readonly loading?: boolean;
}
/** Reads by model and query name, whoever makes them: `ctx` of a page, of an automation or of a write callback. */
export type Reader<E> = {
	readonly query: {
		readonly [C in keyof Queries]: {
			read<const R extends Parameters<Queries[C]>[0] & QueryRead<C, R['name']>>(
				read: R
			): Read<QueryAnswer<C, R>, E>;
		}['read'];
	};
};
