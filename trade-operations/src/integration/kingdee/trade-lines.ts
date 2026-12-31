// Every audited delivery and invoice line of the account set, of sales and of purchases alike. Kingdee stamps the order
// line on every document made from it, so one statement reads each kind, a month at a time.
import { BigDecimal, Effect, Schema } from 'effect';
import {
	Decimal,
	PlainDate,
	sha256_hex,
	type Id,
	type InstanceId,
	type Json,
	type SyncCtx
} from '@norbital-ai/fuselage';
import { currencyDigits } from '../../service/quantities/+service.js';
import { stepRange } from '../../service/period/+service.js';
import { bills, directionsOf, type Bill, type Direction } from './bills.js';
import {
	kingdeeDeliveryCostAccount,
	kingdeeInvoiceAnalysisAccount,
	oneLedgerPerAccount
} from './configuration.js';
import {
	deleted,
	monthsIn,
	orderFloors,
	ordersHere,
	partiesHere,
	readMonths,
	type OrderFloors
} from './monthly.js';
import { notedLines } from './noted-invoices.js';
import {
	checked,
	exactId,
	inChunks,
	isoCurrency,
	nullableText,
	probeNative,
	readNativeRows,
	sourceDate,
	text,
	type NativeProjection
} from './order-source.js';
import {
	columns,
	currency,
	SourceRowInvalid,
	SourceUnavailable,
	type DatabaseContext,
	type SqlRow
} from './polling.js';

const live = 'h.FCancellation=0 AND h.FCheckDate IS NOT NULL';
/**
 * Where the lines of one kind are, and what each says of itself. Some orders of 2019 have two lines of one number: a
 * delivery is of the one with its goods.
 */
const deliveries = (bill: Bill) => ({
	from: `dbo.ICStockBill h JOIN dbo.ICStockBillEntry e ON e.FInterID=h.FInterID
 OUTER APPLY (SELECT TOP 1 own.FInterID,own.FQty,own.FAmount,own.${bill.price.tax} FROM dbo.${bill.order}Entry own
  WHERE own.FInterID=e.FOrderInterID AND own.FEntryID=e.FOrderEntryID ORDER BY CASE WHEN own.FItemID=e.FItemID THEN 0 ELSE 1 END,own.FDetailID) ol
 LEFT JOIN dbo.${bill.order} o ON o.FInterID=ol.FInterID`,
	which: `h.FTranType=${bill.movement}`,
	on: 'h.FDate',
	party: 'h.FSupplyID',
	currency: 'o.FCurrencyID',
	order: 'e.FOrderInterID',
	entry: 'e.FOrderEntryID',
	lot: 'e.FBatchNo',
	// the delivery an invoice's line bills is another document's
	goods: null,
	// goods are worth what their order line sells them at
	net: 'ol.FAmount*e.FQty/NULLIF(ol.FQty,0)',
	tax: `ol.${bill.price.tax}*e.FQty/NULLIF(ol.FQty,0)`,
	rate: 'o.FExchangeRate',
	cost: 'e.FAmount',
	moves: 'e.FAmount',
	prices: 'ol.FAmount',
	creditNote: '0=1',
	debitNote: '0=1',
	originalInvoice: 'NULL'
});
/** A credit/debit note's goods and order are those of the invoice or delivery it adjusts, and a hand-entered line's those its note names. */
const invoices = (bill: Bill) => {
	const sales = bill.direction === 'sales';
	const invoiceTypes = bill.invoiceTypes.join(',');
	const goods = (column: 'FSourceInterId' | 'FSourceEntryID', noted: string) =>
		`CASE WHEN e.FSourceTranType=${bill.movement} THEN e.${column} WHEN c.FSourceTranType=${bill.movement} THEN c.${column}${
			sales
				? ` WHEN n.source_type=${bill.movement} THEN n.${noted} WHEN cn.source_type=${bill.movement} THEN cn.${noted}`
				: ''
		} END`;
	return {
		from: `dbo.${bill.invoice} h JOIN dbo.${bill.invoice}Entry e ON e.FInterID=h.FInterID
 LEFT JOIN dbo.${bill.invoice}Entry c ON e.FSourceTranType IN (${invoiceTypes}) AND c.FInterID=e.FSourceInterId AND c.FEntryID=e.FSourceEntryID
 LEFT JOIN dbo.${bill.invoice} ch ON ch.FInterID=c.FInterID
 ${
		sales
			? `LEFT JOIN (${notedLines}) n ON n.fid=e.FInterID AND n.entry=e.FEntryID
 LEFT JOIN (${notedLines}) cn ON c.FInterID IS NOT NULL AND cn.fid=c.FInterID AND cn.entry=c.FEntryID`
			: ''
 }
 LEFT JOIN dbo.ICStockBillEntry g ON g.FInterID=${goods('FSourceInterId', 'source_fid')} AND g.FEntryID=${goods('FSourceEntryID', 'source_entry')}`,
		which: '1=1',
		// the accounting date, which Kingdee's balances go by: the typed one may be a slip of years
		on: 'COALESCE(h.FFincDate,h.FDate)',
		party: `h.${bill.party}`,
		currency: 'h.FCurrencyID',
		order: sales
			? 'COALESCE(NULLIF(e.FOrderInterID,0),NULLIF(c.FOrderInterID,0),NULLIF(g.FOrderInterID,0),n.order_fid,cn.order_fid)'
			: 'COALESCE(NULLIF(e.FOrderInterID,0),NULLIF(c.FOrderInterID,0),NULLIF(g.FOrderInterID,0))',
		entry: sales
			? `COALESCE(NULLIF(e.FOrderEntryID,0),NULLIF(c.FOrderEntryID,0),NULLIF(g.FOrderEntryID,0),CASE n.source_type WHEN ${bill.type} THEN n.source_entry END,CASE cn.source_type WHEN ${bill.type} THEN cn.source_entry END)`
			: 'COALESCE(NULLIF(e.FOrderEntryID,0),NULLIF(c.FOrderEntryID,0),NULLIF(g.FOrderEntryID,0))',
		lot: 'g.FBatchNo',
		goods: 'g',
		net: 'e.FAmount',
		tax: sales
			? `CASE WHEN h.FTranType IN (${bill.ordinaryInvoiceTypes.join(',')}) THEN e.FTaxAmount ELSE e.FAllAmount-e.FAmount END`
			: 'e.FTaxAmount',
		rate: 'h.FExchangeRate',
		cost: 'g.FAmount*e.FQty/NULLIF(g.FQty,0)',
		moves: 'g.FAmount',
		prices: 'e.FAmount',
		creditNote: 'h.FROB=-1',
		debitNote: `h.FROB<>-1 AND e.FSourceTranType IN (${invoiceTypes})`,
		originalInvoice: 'ch.FBillNo'
	};
};
const kinds = { delivery: deliveries, invoice: invoices } as const;
export type Kind = keyof typeof kinds;
export type Book = { readonly direction: Direction; readonly kind: Kind };
export const books: readonly Book[] = (['sales', 'purchasing'] as const).flatMap((direction) =>
	(['delivery', 'invoice'] as const).map((kind) => ({ direction, kind }))
);
export const linesOf = ({ direction, kind }: Book) => kinds[kind](bills[direction]);

/** What each month of each kind adds up to: a line changed, costed anew, taken off or un-audited moves its month. */
const checkpoint = (read: readonly Book[]) => ({
	sql: `/* kingdee-trade-lines-checkpoint */
SELECT 'lines' AS __key,
 COALESCE((SELECT * FROM (${read
		.map((book) => {
			const of = linesOf(book);
			return `SELECT '${book.direction}' AS direction,'${book.kind}' AS kind,CONVERT(varchar(7),${of.on},23) AS [month],COUNT_BIG(*) AS n,
   SUM(CAST(h.FInterID AS bigint)*1000+e.FEntryID) AS ids,MAX(h.FOperDate) AS rv,SUM(e.FQty) AS q,SUM(${of.prices}) AS p,SUM(${of.moves}) AS c
  FROM ${of.from} WHERE ${of.which} AND ${live} GROUP BY CONVERT(varchar(7),${of.on},23)`;
		})
		.join('\n UNION ALL ')}) months FOR JSON PATH),'[]') AS months`
});
const linesRead = (book: Book, months: readonly string[]) => {
	const of = linesOf(book);
	const id = (column: string) => `CONVERT(varchar(30),${column})`;
	const amount = (value: string) => `CONVERT(varchar(100),${value})`;
	return {
		sql: `/* kingdee-trade-lines */
SELECT RIGHT(REPLICATE('0',20)+${id('h.FInterID')},20)+':'+RIGHT(REPLICATE('0',10)+${id('e.FEntryID')},10) AS __key,
 ${id('h.FInterID')} AS document,${id('e.FDetailID')} AS detail,h.FBillNo AS reference,CONVERT(varchar(10),${of.on},23) AS dated_on,
 ${id(`NULLIF(${of.order},0)`)} AS [order],${id(of.entry)} AS order_entry,${id(of.party)} AS party,${id('e.FItemID')} AS product,${of.lot} AS lot,unit.FName AS unit,
 money.FNumber AS currency,${amount('e.FQty')} AS quantity,${amount(of.net)} AS net,${amount(of.tax)} AS tax,
 ${amount(of.rate)} AS rate,${amount(`NULLIF(${of.cost},0)`)} AS cost
FROM ${of.from}
 LEFT JOIN dbo.t_Item unit ON unit.FItemID=e.FUnitID AND unit.FItemClassID=7
 LEFT JOIN dbo.t_Currency money ON money.FCurrencyID=${of.currency}
WHERE ${of.which} AND ${live} AND CONVERT(varchar(7),${of.on},23) IN (${monthsIn(months)})`
	};
};

const Months = Schema.fromJsonString(
	Schema.Array(
		Schema.StructWithRest(
			Schema.Struct({
				direction: Schema.Literals(['sales', 'purchasing']),
				kind: Schema.Literals(['delivery', 'invoice']),
				month: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}$/)),
				n: Schema.Number
			}),
			[Schema.Record(Schema.String, Schema.Unknown)]
		)
	)
);
/** What each month of each book adds up to, as a checkpoint's `months` say, by `<month>:<direction>:<kind>`. */
export const bookMonths = (state: SqlRow) =>
	new Map(
		Schema.decodeUnknownSync(Months)(text(state, 'months')).map(
			({ direction, kind, month, n, ...sums }) => [
				`${month}:${direction}:${kind}`,
				{ n, digest: JSON.stringify([n, sums]) }
			]
		)
	);
export const bookOf = (key: string) => {
	const [month = '', direction, kind] = key.split(':');
	const book = books.find((one) => one.direction === direction && one.kind === kind);
	return book && { ...book, month };
};
/** The rows of the months `page` names, each book's read once for all of its months. */
export const readBooks = (
	ctx: DatabaseContext,
	page: readonly string[],
	read: (book: Book, months: readonly string[]) => NativeProjection,
	values: { readonly account?: string }
) =>
	Effect.map(
		Effect.forEach(
			[
				...Map.groupBy(
					page.flatMap((key) => bookOf(key) ?? []),
					({ direction, kind }) => `${direction}:${kind}`
				).values()
			],
			(months) => {
				const [book] = months;
				return book
					? Effect.map(
							readNativeRows(
								ctx,
								read(
									book,
									months.map(({ month }) => month)
								),
								values
							),
							(rows) => rows.map((row) => ({ book, row }))
						)
					: Effect.succeed([]);
			},
			{ concurrency: 1 }
		),
		(found) => found.flat()
	);

export const testTradeLines = Effect.fnUntraced(function* (ctx: DatabaseContext, account: string) {
	// SQL Server checks every table, column and SELECT permission even where no row is returned
	yield* probeNative(
		ctx,
		books.map((book) => linesRead(book, ['1900-01'])),
		{ account }
	);
});

export const readTradeLines = Effect.fnUntraced(function* (
	instance: InstanceId<'kingdee'>,
	cursor: Json | null,
	ctx: SyncCtx<'kingdee'>,
	unchanged: boolean
) {
	if (!ctx.configuration.invoiceAnalysisAccount?.trim()) return { rows: [], cursor, more: false };
	const account = kingdeeInvoiceAnalysisAccount(ctx.configuration);
	if (account === null)
		return yield* new SourceUnavailable({
			reason: 'Delivery and invoice lines require a verified database and recovery fork identity'
		});
	// one ledger per account set: what the last read proved stands while nothing changed here
	if (!unchanged || cursor === null)
		yield* oneLedgerPerAccount(
			ctx,
			instance,
			(configuration) => kingdeeInvoiceAnalysisAccount(configuration) === account,
			'Read delivery and invoice lines on just one Kingdee ledger per account set'
		);
	const costed = kingdeeDeliveryCostAccount(ctx.configuration) === account;
	const base = yield* checked(() => currency(ctx.configuration.baseCurrency));
	const directions = directionsOf(ctx.configuration);
	const read = books.filter(({ direction }) => directions.includes(direction));
	const scope = sha256_hex(
		JSON.stringify([costed, base, read.map((book) => linesRead(book, []).sql)])
	);
	const [state] = yield* readNativeRows(ctx, checkpoint(read), { account });
	if (!state)
		return yield* new SourceRowInvalid({
			column: '$result',
			reason: 'The delivery and invoice checkpoint returned no row'
		});
	const now = yield* checked(() => bookMonths(state));
	return yield* readMonths({
		cursor,
		protocol: 'kingdee-trade-lines-v1',
		account,
		scope,
		now,
		page: 400,
		gone: deleted,
		waits: (months) =>
			`Lines of ${months.join(', ')} name an order, party or product that is not here yet. They are read again.`,
		read: Effect.fnUntraced(function* (page) {
			const native = yield* readBooks(ctx, page, linesRead, { account });
			const floors = yield* orderFloors(ctx, instance, directions);
			const refs = yield* namedHere(ctx, instance, native);
			return {
				held: yield* linesHere(ctx, instance, page),
				found: yield* checked(() =>
					native.map(({ book, row }) => tradeLine(book, row, refs, costed ? base : null, floors))
				)
			};
		})
	});
});

type Reader = Pick<SyncCtx<'kingdee'>, 'query'>;
/** The codes of the lines held here of some months. */
const linesHere = Effect.fnUntraced(function* (
	ctx: Reader,
	instance: InstanceId<'kingdee'>,
	months: readonly string[]
) {
	const codes: string[] = [];
	yield* ctx.query.trade_lines(
		{
			name: 'row',
			where: {
				source: { eq: instance },
				or: months.flatMap((key) => {
					const book = bookOf(key);
					if (!book) return [];
					const { from, until } = stepRange('month', PlainDate.unsafe(`${book.month}-01`));
					return [
						{
							direction: { eq: book.direction },
							kind: { eq: book.kind },
							dated_on: { gte: from, lt: until }
						}
					];
				})
			},
			limit: 1000
		},
		function* (batch) {
			codes.push(...batch.map(({ external_code }) => external_code));
		}
	);
	return codes;
});
type Named = {
	readonly orders: ReadonlyMap<string, Id<'orders'>>;
	/** An order's lines, by `<order>:<Kingdee entry>`. */
	readonly lines: ReadonlyMap<string, Id<'order_lines'>>;
	readonly parties: ReadonlyMap<string, Id<'parties'>>;
	readonly products: ReadonlyMap<string, Id<'products'>>;
};
/** The orders, parties and products some lines name, by their Kingdee ids. */
const namedHere = Effect.fnUntraced(function* (
	ctx: Reader,
	instance: InstanceId<'kingdee'>,
	lines: readonly { readonly book: Book; readonly row: SqlRow }[]
): Effect.fn.Return<Named, Effect.Error<ReturnType<Reader['query']['orders']>>> {
	const ids = (name: string) => [
		...new Set(lines.flatMap(({ row }) => nullableText(row, name) ?? []))
	];
	const orders = yield* ordersHere(ctx, instance, ids('order'));
	const order_lines = (yield* Effect.forEach(inChunks([...orders.values()]), (held) =>
		ctx.query.order_lines({
			name: 'row',
			where: { order: { in: held }, source_entry_id: { is_null: false } },
			limit: 10_000
		})
	)).flatMap(({ rows }) => rows);
	const products = (yield* Effect.forEach(inChunks(ids('product')), (codes) =>
		ctx.query.products({
			name: 'row',
			where: { source: { eq: instance }, external_code: { in: codes } },
			limit: codes.length
		})
	)).flatMap(({ rows }) => rows);
	return {
		orders,
		lines: new Map(
			order_lines.map(({ id, order, source_entry_id }) => [`${order}:${source_entry_id}`, id])
		),
		parties: yield* partiesHere(ctx, instance, ids('party')),
		products: new Map(products.map(({ id, external_code }) => [external_code, id]))
	};
});
function tradeLine(
	{ direction, kind }: Book,
	row: SqlRow,
	here: Named,
	base: ReturnType<typeof currency> | null,
	floors: OrderFloors
) {
	const dated_on = sourceDate(row, 'dated_on');
	if (!dated_on)
		throw new SourceRowInvalid({ column: 'FDate', reason: 'Expected a dated delivery or invoice' });
	const r = columns(row);
	// goods no order stands behind have no price, and none of their currency is said
	const own = nullableText(row, 'currency') === null ? null : isoCurrency(row);
	const inOwn = (value: BigDecimal.BigDecimal | null) =>
		value === null || own === null ? null : Decimal.text(value, currencyDigits(own));
	const net = r.decimal('net', null);
	const cost = direction === 'sales' && base !== null ? r.decimal('cost', null) : null;
	const rate = r.decimal('rate', null);
	const named = {
		order: nullableText(row, 'order'),
		party: nullableText(row, 'party'),
		product: nullableText(row, 'product')
	};
	const refs = {
		order: named.order === null ? null : (here.orders.get(`${direction}:${named.order}`) ?? null),
		party: named.party === null ? null : (here.parties.get(named.party) ?? null),
		product: named.product === null ? null : (here.products.get(named.product) ?? null)
	};
	// the second line of one number is held as `<number>:<goods>`; order-level adjustments carry no entry id
	const rawOrderEntry = nullableText(row, 'order_entry');
	const hasOrderEntry = rawOrderEntry !== null && rawOrderEntry !== '' && rawOrderEntry !== '0';
	const entry = `${refs.order}:${rawOrderEntry}`;
	const order_line =
		refs.order === null || !hasOrderEntry
			? null
			: (here.lines.get(`${entry}:${named.product}`) ?? here.lines.get(entry) ?? null);
	const external_code = `${bills[direction].ids[kind]}:${exactId(row, 'document')}:${exactId(row, 'detail')}`;
	return {
		month: `${dated_on.slice(0, 7)}:${direction}:${kind}`,
		whole:
			(named.order === null || refs.order !== null || floors.before(direction, named.order)) &&
			(['party', 'product'] as const).every(
				(name) => named[name] === null || refs[name] !== null
			) &&
			(refs.order === null || !hasOrderEntry || order_line !== null),
		row: {
			$id: external_code,
			external_code,
			direction,
			kind,
			reference: text(row, 'reference'),
			dated_on,
			...refs,
			order_line,
			lot_number: nullableText(row, 'lot'),
			unit: nullableText(row, 'unit') ?? '',
			quantity: Decimal.text(r.decimal('quantity'), 3),
			currency: own ?? base ?? currency('CNY'),
			net: inOwn(net),
			tax: inOwn(r.decimal('tax', null)),
			cost_currency: cost === null ? null : base,
			cost: cost === null || base === null ? null : Decimal.text(cost, currencyDigits(base)),
			margin:
				cost === null || base === null || net === null || rate === null
					? null
					: Decimal.text(
							BigDecimal.subtract(BigDecimal.multiply(net, rate), cost),
							currencyDigits(base)
						)
		}
	};
}
