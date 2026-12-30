// The deliveries, receipts, returns, invoices and credit notes of each order, audited or not, as its own page lists them.
import { BigDecimal, Effect } from 'effect';
import {
	Decimal,
	sha256_hex,
	type Id,
	type InstanceId,
	type Json,
	type PlainDate,
	type StoredRow,
	type SyncCtx
} from '@norbital-ai/fuselage';
import { floorFilterSql } from '../../service/kingdee_floors/+service.js';
import { stepRange } from '../../service/period/+service.js';
import { currencyDigits } from '../../service/quantities/+service.js';
import { bills, directionsOf, type Direction } from './bills.js';
import {
	kingdeeSettlementRules,
	kingdeeWriteAccount,
	type SettlementRules
} from './configuration.js';
import { monthsIn, noOrderFloors, orderFloors, readMonths, type OrderFloors } from './monthly.js';
import { termDueOn } from './order-batch.js';
import {
	checked,
	exactId,
	inChunks,
	isoCurrency,
	nullableText,
	probeNative,
	readNativeRows,
	sourceDate,
	text
} from './order-source.js';
import { paymentPlans, validDate } from './payment-plans.js';
import {
	columns,
	PlainDate as plainDate,
	SourceRowInvalid,
	type DatabaseContext,
	type SqlRow
} from './polling.js';
import { bookMonths, bookOf, books, linesOf, readBooks, type Book } from './trade-lines.js';

/** When an invoice falls due and by which terms: its posted plan first. A delivery has neither. */
const termsOf = ({ direction, kind }: Book) => {
	const bill = bills[direction];
	if (kind === 'delivery') return { from: '', due: 'NULL', method: null };
	return direction === 'sales'
		? {
				from: `LEFT JOIN ${paymentPlans(bill.settlement.rp)} plans ON plans.FInterID=h.FInterID
 LEFT JOIN (SELECT FInvoiceID,MIN(${validDate('FRPDate')}) AS due_on FROM dbo.t_RP_Contact WHERE FRP=1 AND FType=3 GROUP BY FInvoiceID) owed ON owed.FInvoiceID=h.FInterID`,
				due: 'COALESCE(plans.open_due,plans.last_due,owed.due_on)',
				method: 'h.FSettleID'
			}
		: {
				from: `LEFT JOIN ${paymentPlans(bill.settlement.rp)} plans ON plans.FInterID=h.FInterID
 LEFT JOIN dbo.${bill.order} bought ON bought.FInterID=e.FOrderInterID`,
				due: 'COALESCE(plans.open_due,plans.last_due)',
				method: 'bought.FSettleID'
			};
};
/** What each month of each kind adds up to: a document added, audited, voided, changed or dated due anew moves its month. */
const checkpoint = (read: readonly Book[], floors: OrderFloors = noOrderFloors) => ({
	sql: `/* kingdee-documents-checkpoint */
SELECT 'documents' AS __key,COALESCE((SELECT * FROM (${read
		.map((book) => {
			const of = linesOf(book);
			const terms = termsOf(book);
			return `SELECT '${book.direction}' AS direction,'${book.kind}' AS kind,CONVERT(varchar(7),${of.on},23) AS [month],COUNT_BIG(*) AS n,
   SUM(CAST(h.FInterID AS bigint)*1000+e.FEntryID) AS ids,MAX(h.FOperDate) AS rv,SUM(e.FQty) AS q,SUM(CAST(DATEDIFF(day,'20000101',${terms.due}) AS bigint)) AS due,
   SUM(CASE WHEN h.FCheckDate IS NOT NULL THEN 1 ELSE 0 END) AS audited_n,
   SUM(CASE WHEN h.FCancellation=1 THEN 1 ELSE 0 END) AS void_n
  FROM ${of.from} ${terms.from} WHERE ${of.which}${floorFilterSql(of.order, floors.min(book.direction))} GROUP BY CONVERT(varchar(7),${of.on},23)`;
		})
		.join('\n UNION ALL ')}) months FOR JSON PATH),'[]') AS months`
});
const documentsRead = (
	book: Book,
	months: readonly string[],
	floors: OrderFloors = noOrderFloors
) => {
	const of = linesOf(book);
	const terms = termsOf(book);
	const bill = bills[book.direction];
	const id = (column: string) => `CONVERT(varchar(30),${column})`;
	const amount = (value: string) => `CONVERT(varchar(100),${value})`;
	const day = (column: string) => `CONVERT(varchar(10),${column},23)`;
	return {
		sql: `/* kingdee-documents */
SELECT RIGHT(REPLICATE('0',20)+${id('h.FInterID')},20)+':'+RIGHT(REPLICATE('0',10)+${id('e.FEntryID')},10) AS __key,
 ${id('h.FInterID')} AS document,h.FBillNo AS reference,${day(of.on)} AS dated_on,
 CASE WHEN h.FCancellation=1 THEN 'void' WHEN h.FCheckDate IS NULL THEN 'draft' ELSE 'issued' END AS status,
 CONVERT(bit,CASE WHEN ${of.creditNote} THEN 1 ELSE 0 END) AS credit_note,${of.originalInvoice} AS original_invoice,
 ${id(`NULLIF(${of.order},0)`)} AS [order],${id(of.entry)} AS order_entry,${id('e.FItemID')} AS product,${of.lot} AS lot,
 money.FNumber AS currency,${amount('e.FQty')} AS quantity,${day(terms.due)} AS due_on,${
		of.goods === null
			? 'NULL AS employee,NULL AS net,NULL AS gross,NULL AS delivery,NULL AS delivered_on'
			: `${book.direction === 'sales' ? id('NULLIF(h.FEmpID,0)') : 'NULL'} AS employee,${amount('e.FAmount')} AS net,${amount(`CASE WHEN h.FTranType=${bill.ordinaryInvoice} THEN e.FAmount ELSE ${bill.invoiceGross.replaceAll('line.', 'e.')} END`)} AS gross,
 moved.FBillNo+'/'+${id(`${of.goods}.FEntryID`)} AS delivery,${day('moved.FDate')} AS delivered_on`
 },${terms.method === null ? 'NULL AS settlement,NULL AS settlement_code' : 'method.FName AS settlement,method.FNumber AS settlement_code'}
FROM ${of.from} ${terms.from}
 ${of.goods === null ? '' : `LEFT JOIN dbo.ICStockBill moved ON moved.FInterID=${of.goods}.FInterID`}
 ${terms.method === null ? '' : `LEFT JOIN dbo.t_Settle method ON method.FItemID=${terms.method}`}
 LEFT JOIN dbo.t_Currency money ON money.FCurrencyID=${of.currency}
WHERE ${of.which}${floorFilterSql(of.order, floors.min(book.direction))} AND CONVERT(varchar(7),${of.on},23) IN (${monthsIn(months)})`
	};
};
export const testDocuments = Effect.fnUntraced(function* (
	ctx: DatabaseContext,
	directions: readonly Direction[]
) {
	// SQL Server checks every table, column and SELECT permission even where no row is returned
	yield* probeNative(
		ctx,
		books
			.filter((book) => directions.includes(book.direction))
			.map((book) => documentsRead(book, ['1900-01']))
	);
});

export const readDocuments = Effect.fnUntraced(function* (
	instance: InstanceId<'kingdee'>,
	cursor: Json | null,
	ctx: SyncCtx<'kingdee'>
) {
	const directions = directionsOf(ctx.configuration);
	const read = books.filter(({ direction }) => directions.includes(direction));
	// the terms date what has no plan: a change to them reads every month again
	const rules = yield* kingdeeSettlementRules(ctx.configuration);
	// orders are written to one account set alone: their documents are read from no other
	const pin = kingdeeWriteAccount(ctx.configuration);
	const account = pin === null ? {} : { account: pin };
	const floors = yield* orderFloors(ctx, instance, directions);
	const [state] = yield* readNativeRows(ctx, checkpoint(read, floors), account);
	if (!state)
		return yield* new SourceRowInvalid({
			column: '$result',
			reason: 'The documents checkpoint returned no row'
		});
	const now = yield* checked(() => bookMonths(state));
	return yield* readMonths({
		cursor,
		protocol: 'kingdee-documents-v1',
		account: pin ?? '',
		scope: sha256_hex(
			JSON.stringify([rules, read.map((book) => documentsRead(book, [], floors).sql)])
		),
		now,
		page: 800,
		// Kingdee voids a document, it never takes one away: one told no longer names this order
		gone: (code) => ({ $id: code, erp_id: code, status: 'void' as const }),
		waits: (months) =>
			`Documents of ${months.join(', ')} name an order that is not here yet. They are read again.`,
		read: Effect.fnUntraced(function* (page) {
			const native = yield* readBooks(
				ctx,
				page,
				(book, months) => documentsRead(book, months, floors),
				account
			);
			const orders = yield* linesByOrder(
				ctx,
				instance,
				native.flatMap(({ row }) => nullableText(row, 'order') ?? [])
			);
			const held: string[] = [];
			yield* ctx.query.transactions(
				{
					name: 'row',
					where: {
						source: { eq: instance },
						status: { ne: 'void' },
						or: page.flatMap((key) => {
							const book = bookOf(key);
							if (!book) return [];
							const { from, until } = stepRange('month', plainDate(`${book.month}-01`));
							return [
								{
									erp_id: { like: `${bills[book.direction].ids[book.kind]}:%` },
									issued_on: { gte: from, lt: until }
								}
							];
						})
					},
					limit: 1000
				},
				function* (batch) {
					held.push(...batch.map(({ erp_id }) => erp_id));
				}
			);
			return {
				held,
				found: yield* checked(() =>
					[
						...Map.groupBy(
							native,
							({ book, row }) =>
								`${bills[book.direction].ids[book.kind]}:${exactId(row, 'document')}`
						)
					].flatMap(([code, lines]) => documentRows(code, lines, orders, rules, floors))
				)
			};
		})
	});
});

type HeldOrder = {
	readonly id: Id<'orders'>;
	/** By Kingdee's line number; the second line of one number is `<number>:<goods>`. */
	readonly lines: ReadonlyMap<
		string,
		Pick<StoredRow<'order_lines'>, 'id' | 'product_name' | 'unit'>
	>;
};
/** The orders held here by `<direction>:<Kingdee id>`, with their lines. */
const linesByOrder = Effect.fnUntraced(function* (
	ctx: Pick<SyncCtx<'kingdee'>, 'query'>,
	instance: InstanceId<'kingdee'>,
	ids: readonly string[]
) {
	const answers = yield* Effect.forEach(inChunks([...new Set(ids)]), (fids) =>
		ctx.query.orders({
			name: 'kingdee_lines',
			where: { ledger: { eq: instance }, kingdee_fid: { in: fids } },
			limit: 2 * fids.length
		})
	);
	return new Map(
		answers.flatMap(({ rows }) =>
			rows.map((order): [string, HeldOrder] => [
				`${order.direction}:${order.kingdee_fid}`,
				{
					id: order.id,
					lines: new Map(order.lines.map((line) => [line.source_entry_id ?? '', line]))
				}
			])
		)
	);
});

type Item = NonNullable<StoredRow<'transactions'>['items']>[number];
type Found = {
	readonly month: string;
	readonly whole: boolean;
	readonly row:
		| (Pick<
				StoredRow<'transactions'>,
				| 'erp_id'
				| 'kind'
				| 'order'
				| 'reference'
				| 'currency'
				| 'status'
				| 'issued_on'
				| 'due_on'
				| 'total'
				| 'credit_note'
				| 'original_invoice'
				| 'employee'
				| 'items'
		  > & { readonly $id: string })
		| null;
};
/** One document as each order it names has it: with that order's lines alone. One that names no order is no order's. */
export function documentRows(
	code: string,
	lines: readonly { readonly book: Book; readonly row: SqlRow }[],
	orders: ReadonlyMap<string, HeldOrder>,
	rules: typeof SettlementRules.Type,
	floors: OrderFloors = noOrderFloors
): readonly Found[] {
	const [first] = lines;
	if (!first) return [];
	const {
		book: { direction, kind },
		row: head
	} = first;
	const issued_on = sourceDate(head, 'dated_on');
	if (!issued_on)
		throw new SourceRowInvalid({ column: 'FDate', reason: 'Expected a dated document' });
	const month = `${issued_on.slice(0, 7)}:${direction}:${kind}`;
	const named = Map.groupBy(lines, ({ row }) => nullableText(row, 'order'));
	return [...named].flatMap(([fid, own]): Found[] => {
		if (fid === null) return [];
		const order = orders.get(`${direction}:${fid}`);
		const items = new Map<string, Item>();
		let total = BigDecimal.fromBigInt(0n);
		let whole = order !== undefined;
		for (const { row } of own) {
			const entry = nullableText(row, 'order_entry') ?? '';
			const line = order?.lines.get(`${entry}:${text(row, 'product')}`) ?? order?.lines.get(entry);
			if (!line) {
				whole = false;
				continue;
			}
			const r = columns(row);
			const lot_number = nullableText(row, 'lot');
			const delivery = nullableText(row, 'delivery');
			const key = `${line.id}/${lot_number ?? ''}/${delivery ?? ''}`;
			const before = items.get(key);
			const sum = (value: BigDecimal.BigDecimal, prior: string | null | undefined) =>
				BigDecimal.sum(value, BigDecimal.fromStringUnsafe(prior ?? '0'));
			const net = r.decimal('net', null);
			total = BigDecimal.sum(total, r.decimal('gross', null) ?? BigDecimal.fromBigInt(0n));
			items.set(key, {
				order_line_id: line.id,
				product_name: line.product_name,
				unit: line.unit,
				lot_number,
				delivery,
				quantity: Decimal.text(sum(r.decimal('quantity'), before?.quantity), 3),
				net_amount: net === null ? null : BigDecimal.format(sum(net, before?.net_amount))
			});
		}
		const { row } = own[0] ?? first;
		const currency = isoCurrency(row);
		const erp_id = named.size > 1 && order ? `${code}:${order.id}` : code;
		return !order || items.size === 0
			? [{ month, whole: !order && floors.before(direction, fid), row: null }]
			: [
					{
						month,
						whole,
						row: {
							$id: erp_id,
							erp_id,
							kind,
							order: order.id,
							reference: text(head, 'reference'),
							currency,
							status: statusOf(head),
							issued_on,
							due_on: dueOn(direction, kind, issued_on, own, rules),
							total: kind === 'invoice' ? Decimal.text(total, currencyDigits(currency)) : null,
							credit_note:
								kind === 'invoice' &&
								own.some(({ row: lineRow }) => columns(lineRow).bool('credit_note')),
							original_invoice:
								kind === 'invoice'
									? (own
											.map(({ row: lineRow }) => nullableText(lineRow, 'original_invoice'))
											.find((val) => val !== null) ?? null)
									: null,
							employee: nullableText(head, 'employee'),
							items: [...items.values()]
						}
					}
				];
	});
}
const statusOf = (row: SqlRow) => {
	const status = text(row, 'status');
	return status === 'void' || status === 'draft' ? status : ('issued' as const);
};
/** The posted schedule wins; the terms date what has none, a sale's from its first delivery. */
function dueOn(
	direction: Direction,
	kind: Book['kind'],
	issued_on: PlainDate,
	lines: readonly { readonly row: SqlRow }[],
	rules: typeof SettlementRules.Type
) {
	if (kind === 'delivery') return null;
	const posted = lines.flatMap(({ row }) => sourceDate(row, 'due_on') ?? [])[0];
	if (posted) return posted;
	const terms = lines.find(({ row }) => nullableText(row, 'settlement_code') !== null)?.row;
	const rule = terms && rules[nullableText(terms, 'settlement_code') ?? ''];
	const delivered =
		direction === 'sales'
			? (lines.flatMap(({ row }) => sourceDate(row, 'delivered_on') ?? []).sort()[0] ?? null)
			: null;
	return rule && terms
		? termDueOn(rule, nullableText(terms, 'settlement'), issued_on, delivered)
		: null;
}
