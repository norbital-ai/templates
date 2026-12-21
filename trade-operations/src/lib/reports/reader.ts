// How the reports read: whole answers a page at a time, or a failure, never a part of one.
import { Effect, Option, Schema, Stream } from 'effect';
import {
	type Cursor,
	type Page,
	type ReadAnswer,
	type ReadRequest,
	type ReadRequestBase
} from '@norbital-ai/fuselage';

export class ReportRowsChanged extends Schema.TaggedError<ReportRowsChanged>()(
	'ReportRowsChanged',
	{}
) {}

/** A first page counts its rows; a later one (read `after` a cursor) carries no count. */
type Counted<A> = Page<A> & { readonly total: number };
type Answered<A> = Page<A> & { readonly total?: number };
/** The count a first page always carries: its absence is a broken read contract, not a report's failure. */
const counted = <A>(first: Answered<A>): Effect.Effect<Counted<A>> =>
	first.total === undefined
		? Effect.die(new Error('a first page read without a cursor carries no count'))
		: Effect.succeed({ ...first, total: first.total });

const collectReportPages = <A extends { readonly id: string }, E>(
	first: Counted<A>,
	read: (after: Cursor) => Effect.Effect<Page<A>, E>
) =>
	Stream.paginate<Cursor | null, A, E>(null, (after) =>
		Effect.map(
			after === null ? Effect.succeed(first) : read(after),
			(page) => [page.rows, Option.fromNullOr(page.next)] as const
		)
	).pipe(
		Stream.runCollect,
		Effect.flatMap((rows) =>
			rows.length === first.total && new Set(rows.map((row) => row.id)).size === rows.length
				? Effect.succeed(rows)
				: Effect.fail(new ReportRowsChanged())
		)
	);

export const reportPages = <A extends { readonly id: string }, E>(
	first: Counted<A>,
	read: (after: Cursor) => Effect.Effect<Page<A>, E>,
	refetchFirst?: () => Effect.Effect<Answered<A>, E>
) =>
	refetchFirst
		? collectReportPages(first, read).pipe(
				Effect.catchTag('ReportRowsChanged', () =>
					refetchFirst().pipe(
						Effect.flatMap(counted),
						Effect.flatMap((fresh) => collectReportPages(fresh, read))
					)
				)
			)
		: collectReportPages(first, read);

export const readAllPages = <A extends { readonly id: string }, E>(
	read: (after: Cursor | null) => Effect.Effect<Answered<A>, E>
) =>
	read(null).pipe(
		Effect.flatMap(counted),
		Effect.flatMap((first) =>
			reportPages(
				first,
				(after) => read(after),
				() => read(null)
			)
		)
	);

export type ReportReader<E> = {
	query<const R extends ReadRequestBase>(request: ReadRequest<R>): Effect.Effect<ReadAnswer<R>, E>;
};
/** Every row that `keys` name, read in batches small enough for one request and each batch whole. */
export const readNamed = <K, A extends { readonly id: string }, E>(
	keys: Iterable<K>,
	read: (batch: readonly K[], page: { readonly after?: Cursor }) => Effect.Effect<Answered<A>, E>
) =>
	Effect.forEach(
		chunked([...new Set(keys)]),
		(batch) => readAllPages((after) => read(batch, after ? { after } : {})),
		{ concurrency: 4 }
	).pipe(Effect.map((pages) => pages.flat()));
/** Every related party, as `<ledger>:<Kingdee code>` and `<ledger>:<id>`: the reports tell their amounts apart. */
export const readRelatedKeys = <E>(reader: ReportReader<E>) =>
	readAllPages((after) =>
		Effect.map(
			reader.query({
				parties: {
					where: { related_party: { eq: true } },
					fields: ['source', 'external_code'],
					limit: 1000,
					...(after ? { after } : {})
				}
			}),
			(page) => page.parties
		)
	).pipe(
		Effect.map(
			(parties): ReadonlySet<string> =>
				new Set(
					parties.flatMap((party) => [
						`${party.source}:${party.external_code}`,
						`${party.source}:${party.id}`
					])
				)
		)
	);
function chunked<T>(items: readonly T[]): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += 500) out.push(items.slice(i, i + 500));
	return out;
}
