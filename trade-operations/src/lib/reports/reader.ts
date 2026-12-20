// How the reports read: whole answers a page at a time, or a failure, never a part of one.
import { BigDecimal, Effect, Option, Schema, Stream } from 'effect';
import {
	type Cursor,
	type Page,
	type ReadAnswer,
	type ReadRequest,
	type ReadRequestBase
} from '@norbital-ai/fuselage';
import { fixedDecimal } from '../purchase-listing.js';

export class ReportRowsChanged extends Schema.TaggedError<ReportRowsChanged>()(
	'ReportRowsChanged',
	{}
) {}

const collectReportPages = <A extends { readonly id: string }, E>(
	first: Page<A> & { readonly total: number },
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
	first: Page<A> & { readonly total: number },
	read: (after: Cursor) => Effect.Effect<Page<A>, E>,
	refetchFirst?: () => Effect.Effect<Page<A> & { readonly total: number }, E>
) =>
	refetchFirst
		? collectReportPages(first, read).pipe(
				Effect.catchTag('ReportRowsChanged', () =>
					refetchFirst().pipe(Effect.flatMap((fresh) => collectReportPages(fresh, read)))
				)
			)
		: collectReportPages(first, read);

export const readAllPages = <A extends { readonly id: string }, E>(
	read: (after: Cursor | null) => Effect.Effect<Page<A> & { readonly total: number }, E>
) =>
	read(null).pipe(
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
	read: (
		batch: readonly K[],
		page: { readonly after?: Cursor }
	) => Effect.Effect<Page<A> & { readonly total: number }, E>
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
export function chunked<T>(items: readonly T[], size = 500): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
	return out;
}
export const formatExact = (value: BigDecimal.BigDecimal, scale = Math.max(0, value.scale)) =>
	fixedDecimal(value, scale);
