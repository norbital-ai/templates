// Thin `Effect`/`Reader` I/O adapter for paginated report reads, trade group queries, and order/purchase listings.
import { Effect, Option, Schema, Stream } from 'effect';
import type { Cursor, Id, Page, Row } from '@norbital-ai/fuselage';
import type { Read, ReaderFor } from '../reads/io.js';
import type { TradeLine } from '../purchase_listing/+service.js';
import {
	borderNotices,
	chunkKeys,
	linesWhere,
	makeTradeGroup,
	mapUnpaidEntries,
	mergePurchaseLines,
	orderCountLookup,
	orderLines,
	ordersReportRead,
	ordersWhere,
	purchaseEntryLines,
	tradeViews,
	type BorderNotice,
	type TradeBy,
	type TradeDays,
	type TradeDirection,
	type TradeScope
} from './+service.js';

export type { BorderNotice };

export const TradeView = Schema.Literals(tradeViews);

export class ReportRowsChanged extends Schema.TaggedError<ReportRowsChanged>()(
	'ReportRowsChanged',
	{}
) {}

type Counted<A> = Page<A> & { readonly total: number };
type Answered<A> = Page<A> & { readonly total?: number };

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

/** Every row that `keys` name, read in batches small enough for one request and each batch whole. */
export const readNamed = <K, A extends { readonly id: string }, E>(
	keys: Iterable<K>,
	read: (batch: readonly K[], page: { readonly after?: Cursor }) => Effect.Effect<Answered<A>, E>
) =>
	Effect.forEach(
		chunkKeys(keys),
		(batch) => readAllPages((after) => read(batch, after ? { after } : {})),
		{ concurrency: 4 }
	).pipe(Effect.map((pages) => pages.flat()));

/** Every related party, as `<ledger>:<Kingdee code>` and `<ledger>:<id>`: the reports tell their amounts apart. */
export const readRelatedKeys = <E>(reader: ReaderFor<E, { parties: 'default' }>) =>
	readAllPages((after) =>
		reader.query.parties({
			name: 'default',
			where: { related_party: { eq: true } },
			limit: 1000,
			...(after ? { after } : {})
		})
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

type Currency = Row<'orders'>['currency'];

type Told<A, E> = {
	readonly current: A | null;
	readonly error: E | undefined;
	readonly once: Effect.Effect<A, E>;
};

const told = <A, T, E>(lines: Read<A, E>, says: (lines: A) => T): Told<T, E> => ({
	get current() {
		return lines.current === undefined ? null : says(lines.current);
	},
	get error() {
		return lines.error;
	},
	once: Effect.map(lines, says)
});

const toldBoth = <A, B, T, E>(
	orders: Read<A, E>,
	lines: Read<B, E>,
	says: (orders: A, lines: B) => T
): Told<T, E> => ({
	get current() {
		return orders.current === undefined || lines.current === undefined
			? null
			: says(orders.current, lines.current);
	},
	get error() {
		return orders.error ?? lines.error;
	},
	once: Effect.map(Effect.all([orders, lines], { concurrency: 'unbounded' }), ([a, b]) =>
		says(a, b)
	)
});

const moneyCols = ['quantity', 'net', 'cost', 'margin'] as const;
const perLine = { by: ['currency', 'unit'], sum: moneyCols, max: ['cost_currency'] } as const;
const costed = <K extends object>(
	key: K,
	max: { readonly cost_currency?: Currency | null } | undefined
) => ({ ...key, cost_currency: max?.cost_currency ?? null });
const within = (scope: TradeScope) => ({ order: { is: ordersWhere(scope) } });

type OrdersTradeReader<E> = ReaderFor<E, { orders: 'default'; order_lines: 'traded' }>;
type LinesTradeReader<E> = ReaderFor<E, { trade_lines: 'default' }>;
type TradeGroupsReader<E> = OrdersTradeReader<E> & LinesTradeReader<E>;
type OrderLinesReader<E> = ReaderFor<
	E,
	{ orders: 'report'; products: 'row'; source_payments: 'row' }
>;
type PurchaseOrderLinesReader<E> = ReaderFor<
	E,
	{
		source_purchase_orders: 'row';
		parties: 'default';
		orders: 'report' | 'kingdee_lines';
		products: 'row';
		source_payments: 'row';
	}
>;

const ofOrders = {
	party: <E>({ query }: OrdersTradeReader<E>, scope: TradeScope) =>
		toldBoth(
			query.orders({
				name: 'default',
				as_of: 'approved',
				where: ordersWhere(scope),
				aggregate: { by: ['party', 'currency'] }
			}),
			query.order_lines({
				name: 'traded',
				as_of: 'approved',
				where: within(scope),
				aggregate: {
					by: ['order.party', 'currency', 'unit'],
					sum: ['quantity', 'net'],
					max: ['order.party_name']
				}
			}),
			(orders, lines) => {
				const count = orderCountLookup(orders.rows, (key) => key.party);
				return lines.rows.map(({ key, sum, max }) =>
					makeTradeGroup(
						key['order.party'],
						max['order.party_name'],
						{ ...key, party: key['order.party'] },
						sum,
						count(key['order.party'], key.currency)
					)
				);
			}
		),
	model: <E>({ query }: OrdersTradeReader<E>, scope: TradeScope) =>
		told(
			query.order_lines({
				name: 'traded',
				as_of: 'approved',
				where: within(scope),
				aggregate: {
					by: ['product', 'currency', 'unit'],
					sum: ['quantity', 'net'],
					max: ['product_spec', 'product_name']
				}
			}),
			(lines) =>
				lines.rows.map(({ key, sum, max }) =>
					makeTradeGroup(key.product, max.product_spec || max.product_name, key, sum)
				)
		),
	staff: <E>({ query }: OrdersTradeReader<E>, scope: TradeScope) =>
		toldBoth(
			query.orders({
				name: 'default',
				as_of: 'approved',
				where: ordersWhere(scope),
				aggregate: { by: ['owner_name', 'currency'] }
			}),
			query.order_lines({
				name: 'traded',
				as_of: 'approved',
				where: within(scope),
				aggregate: { by: ['order.owner_name', 'currency', 'unit'], sum: ['quantity', 'net'] }
			}),
			(orders, lines) => {
				const count = orderCountLookup(orders.rows, (key) => key.owner_name);
				return lines.rows.map(({ key, sum }) =>
					makeTradeGroup(
						key['order.owner_name'],
						key['order.owner_name'],
						key,
						sum,
						count(key['order.owner_name'], key.currency)
					)
				);
			}
		),
	date: <E>({ query }: OrdersTradeReader<E>, scope: TradeScope) =>
		toldBoth(
			query.orders({
				name: 'default',
				as_of: 'approved',
				where: ordersWhere(scope),
				aggregate: {
					by: [
						scope.from === null
							? ({ month: 'ordered_on' } as const)
							: ({ day: 'ordered_on' } as const),
						'currency'
					]
				}
			}),
			query.order_lines({
				name: 'traded',
				as_of: 'approved',
				where: within(scope),
				aggregate: {
					by: [
						scope.from === null
							? ({ month: 'order.ordered_on' } as const)
							: ({ day: 'order.ordered_on' } as const),
						'currency',
						'unit'
					],
					sum: ['quantity', 'net']
				}
			}),
			(orders, lines) => {
				const count = orderCountLookup(orders.rows, (key) => key.ordered_on);
				return lines.rows.map(({ key, sum }) =>
					makeTradeGroup(
						key['order.ordered_on'],
						key['order.ordered_on'],
						key,
						sum,
						count(key['order.ordered_on'], key.currency)
					)
				);
			}
		)
};

const ofLines = {
	party: <E>({ query }: LinesTradeReader<E>, scope: TradeScope) =>
		told(
			query.trade_lines({
				name: 'default',
				where: linesWhere(scope),
				aggregate: {
					by: ['party', ...perLine.by],
					sum: moneyCols,
					max: ['party.name', ...perLine.max]
				}
			}),
			(lines) =>
				lines.rows.map(({ key, sum, max }) =>
					makeTradeGroup(key.party, max['party.name'], costed(key, max), sum)
				)
		),
	model: <E>({ query }: LinesTradeReader<E>, scope: TradeScope) =>
		told(
			query.trade_lines({
				name: 'default',
				where: linesWhere(scope),
				aggregate: {
					by: ['product', ...perLine.by],
					sum: moneyCols,
					max: ['product.spec', 'product.name', ...perLine.max]
				}
			}),
			(lines) =>
				lines.rows.map(({ key, sum, max }) =>
					makeTradeGroup(
						key.product,
						max['product.spec'] || max['product.name'],
						costed(key, max),
						sum
					)
				)
		),
	staff: <E>({ query }: LinesTradeReader<E>, scope: TradeScope) =>
		told(
			query.trade_lines({
				name: 'default',
				as_of: 'approved',
				where: linesWhere(scope),
				aggregate: { by: ['order.owner_name', ...perLine.by], sum: moneyCols, max: perLine.max }
			}),
			(lines) =>
				lines.rows.map(({ key, sum, max }) =>
					makeTradeGroup(key['order.owner_name'], key['order.owner_name'], costed(key, max), sum)
				)
		),
	date: <E>({ query }: LinesTradeReader<E>, scope: TradeScope) =>
		told(
			query.trade_lines({
				name: 'default',
				where: linesWhere(scope),
				aggregate: {
					by: [
						scope.from === null ? ({ month: 'dated_on' } as const) : ({ day: 'dated_on' } as const),
						...perLine.by
					],
					sum: moneyCols,
					max: perLine.max
				}
			}),
			(lines) =>
				lines.rows.map(({ key, sum, max }) =>
					makeTradeGroup(key.dated_on, key.dated_on, costed(key, max), sum)
				)
		)
};

/** A period counted one way. */
export const tradeGroups = <E>(reader: TradeGroupsReader<E>, scope: TradeScope, by: TradeBy) =>
	(scope.basis === 'order' ? ofOrders : ofLines)[by](reader, scope);

/** What is left unpaid on the invoices of a period's orders, as their accounts stand now, by order currency. */
export const unpaidOfOrders = <E>(
	{ query }: ReaderFor<E, { account_entries: 'unpaid' }>,
	scope: TradeScope
) =>
	told(
		query.account_entries({
			name: 'unpaid',
			as_of: 'approved',
			where: { direction: { eq: scope.direction }, kind: { eq: 'invoice' }, ...within(scope) },
			aggregate: { by: ['order.currency', 'currency'], sum: ['remaining'] }
		}),
		(entries) => mapUnpaidEntries(entries.rows)
	);

/** How many lines Kingdee has not costed yet: the margin leaves them out. */
export const linesWithoutCost = <E>({ query }: LinesTradeReader<E>, scope: TradeScope) =>
	told(
		query.trade_lines({
			name: 'default',
			where: { ...linesWhere(scope), cost: { is_null: true } },
			aggregate: { count: true }
		}),
		(lines) => lines.count
	);

const readCategories = <E>(
	reader: ReaderFor<E, { products: 'row' }>,
	products: Iterable<Id<'products'>>
) =>
	readNamed(products, (batch, page) =>
		reader.query.products({ name: 'row', where: { id: { in: batch } }, limit: 500, ...page })
	).pipe(
		Effect.map(
			(rows): ReadonlyMap<string, string | null> =>
				new Map(rows.map(({ id, category }) => [id, category]))
		)
	);

/**
 * The lines of the orders written in `range` and linked to Kingdee, but for those of a `covered` ledger, whose own list
 * is read instead.
 */
export const readOrderLines = <E>(
	reader: OrderLinesReader<E>,
	direction: TradeDirection,
	range: TradeDays,
	covered: readonly Id<'sys_integration'>[] = []
) =>
	Effect.gen(function* () {
		const request = ordersReportRead(direction, range, covered);
		const orders = yield* readAllPages((after) =>
			reader.query.orders({ ...request, ...(after ? { after } : {}) })
		);
		const invoices = orders.flatMap(({ transactions }) =>
			transactions.flatMap(({ id, kind, status }) =>
				kind === 'invoice' && status === 'issued' ? [id] : []
			)
		);
		const [categories, payments] = yield* Effect.all(
			[
				readCategories(
					reader,
					orders.flatMap(({ lines }) => lines.map(({ product }) => product))
				),
				readNamed(invoices, (batch, page) =>
					reader.query.source_payments({
						name: 'row',
						where: { invoice: { in: batch }, active: { eq: true } },
						limit: 1000,
						...page
					})
				)
			],
			{ concurrency: 2 }
		);
		return orderLines(orders, categories, payments);
	});

/** The orders held here of some Kingdee orders, by `<ledger>:<Kingdee id>`. */
export const readOrdersOfKingdee = <E>(
	reader: ReaderFor<E, { orders: 'kingdee_lines' }>,
	direction: TradeDirection,
	keys: readonly { readonly ledger: Id<'sys_integration'>; readonly fid: string }[]
) => {
	const ledgers = [...new Set(keys.map(({ ledger }) => ledger))];
	return readNamed(
		keys.map(({ fid }) => fid),
		(batch, page) =>
			reader.query.orders({
				name: 'kingdee_lines',
				as_of: 'approved',
				where: {
					direction: { eq: direction },
					ledger: { in: ledgers },
					kingdee_fid: { in: batch }
				},
				limit: 500,
				...page
			})
	).pipe(
		Effect.map(
			(orders) => new Map(orders.map((order) => [`${order.ledger}:${order.kingdee_fid}`, order]))
		)
	);
};

/** The purchase lines ordered in `range`: from each ledger's own list where it has one, else from the orders here. */
export const readPurchaseOrderLines = <E>(
	reader: PurchaseOrderLinesReader<E>,
	range: TradeDays,
	may: { readonly orders: boolean }
) =>
	Effect.gen(function* () {
		const { from, to } = range;
		const [heads, periods, related] = yield* Effect.all(
			[
				readAllPages((after) =>
					reader.query.source_purchase_orders({
						name: 'row',
						omit: ['entries'],
						limit: 500,
						...(after ? { after } : {})
					})
				),
				readAllPages((after) =>
					reader.query.source_purchase_orders({
						name: 'row',
						where: from === null ? {} : { period: { gte: from.slice(0, 7), lte: to.slice(0, 7) } },
						limit: 500,
						...(after ? { after } : {})
					})
				),
				readRelatedKeys(reader)
			],
			{ concurrency: 3 }
		);
		const covered = [...new Set(heads.map(({ source }) => source))];
		const [held, own] = yield* Effect.all(
			[
				may.orders
					? readOrdersOfKingdee(
							reader,
							'purchasing',
							periods.flatMap(({ source, entries }) =>
								entries.map(({ order_id }) => ({ ledger: source, fid: order_id }))
							)
						)
					: Effect.succeed(new Map<string, never>()),
				may.orders
					? readOrderLines(reader, 'purchasing', range, covered)
					: Effect.succeed<readonly TradeLine[]>([])
			],
			{ concurrency: 2 }
		);
		return {
			lines: mergePurchaseLines(purchaseEntryLines(periods, range, related, held), own),
			notices: borderNotices(heads)
		};
	});
