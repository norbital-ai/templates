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
import { classifyInvoiceDocument } from '../../service/order_history/+service.js';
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
/**
 * Fallback for standalone credit/debit notes (`FOrderInterID = 0`, no source link, no FNote)
 * that Finance matched in Kingdee AR/AP (`t_rp_CheckEntry`) exclusively against one order's invoice(s).
 */
const offsetLink = ({ direction, kind }: Book, directOrder: string) => {
	if (kind === 'delivery') {
		return { from: '', order: directOrder, originalInvoice: 'NULL' };
	}
	const bill = bills[direction];
	const { rp, type } = bill.settlement;
	return {
		from: `OUTER APPLY (
 SELECT CASE WHEN COUNT(DISTINCT matched.order_fid)=1 THEN MIN(matched.order_fid) END AS order_fid,
  CASE WHEN COUNT(DISTINCT matched.inv_no)=1 THEN MIN(matched.inv_no) END AS inv_no
 FROM (
  SELECT COALESCE(NULLIF(oe.FOrderInterID,0),NULLIF(og.FOrderInterID,0)) AS order_fid,oh.FBillNo AS inv_no
  FROM dbo.t_RP_Contact oc
  JOIN dbo.t_RP_NewCheckInfo ok ON ok.FContactID=oc.FID
  JOIN dbo.t_rp_CheckEntry oce ON oce.FInterID=ok.FInterID AND oce.FBillID=h.FInterID AND oce.FType=${type} AND oce.FType_SRC=${type} AND oce.FIsinit_SRC=0 AND oce.FBillID_SRC<>h.FInterID
  JOIN dbo.${bill.invoice} oh ON oh.FInterID=oce.FBillID_SRC AND oh.FCancellation=0
  JOIN dbo.${bill.invoice}Entry oe ON oe.FInterID=oh.FInterID
  LEFT JOIN dbo.ICStockBillEntry og ON oe.FSourceTranType=${bill.movement} AND og.FInterID=oe.FSourceInterId AND og.FEntryID=oe.FSourceEntryID
  WHERE oc.FRP=${rp} AND oc.FType=${type} AND oc.FInvoiceID=h.FInterID
   AND COALESCE(NULLIF(oe.FOrderInterID,0),NULLIF(og.FOrderInterID,0)) IS NOT NULL
 ) matched
 WHERE ${directOrder} IS NULL
) off_link`,
		order: `COALESCE(${directOrder},off_link.order_fid)`,
		originalInvoice: 'off_link.inv_no'
	};
};
/** What each month of each kind adds up to: a document added, audited, voided, offset-linked, changed or dated due anew moves its month. */
const checkpoint = (read: readonly Book[], floors: OrderFloors = noOrderFloors) => ({
	sql: `/* kingdee-documents-checkpoint */
SELECT 'documents' AS __key,COALESCE((SELECT * FROM (${read
		.map((book) => {
			const of = linesOf(book);
			const terms = termsOf(book);
			const link = offsetLink(book, of.order);
			return `SELECT '${book.direction}' AS direction,'${book.kind}' AS kind,CONVERT(varchar(7),${of.on},23) AS [month],COUNT_BIG(*) AS n,
   SUM(CAST(h.FInterID AS bigint)*1000+e.FEntryID) AS ids,SUM(CAST(COALESCE(${link.order},0) AS bigint)) AS ord_ids,MAX(h.FOperDate) AS rv,SUM(e.FQty) AS q,SUM(CAST(DATEDIFF(day,'20000101',${terms.due}) AS bigint)) AS due,
   SUM(CASE WHEN h.FCheckDate IS NOT NULL THEN 1 ELSE 0 END) AS audited_n,
   SUM(CASE WHEN h.FCancellation=1 THEN 1 ELSE 0 END) AS void_n
  FROM ${of.from} ${terms.from} ${link.from} WHERE ${of.which}${floorFilterSql(link.order, floors.min(book.direction))} GROUP BY CONVERT(varchar(7),${of.on},23)`;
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
	const link = offsetLink(book, of.order);
	const bill = bills[book.direction];
	const id = (column: string) => `CONVERT(varchar(30),${column})`;
	const amount = (value: string) => `CONVERT(varchar(100),${value})`;
	const day = (column: string) => `CONVERT(varchar(10),${column},23)`;
	return {
		sql: `/* kingdee-documents */
SELECT RIGHT(REPLICATE('0',20)+${id('h.FInterID')},20)+':'+RIGHT(REPLICATE('0',10)+${id('e.FEntryID')},10) AS __key,
 ${id('h.FInterID')} AS document,h.FBillNo AS reference,${day(of.on)} AS dated_on,
 CASE WHEN h.FCancellation=1 THEN 'void' WHEN h.FCheckDate IS NULL THEN 'draft' ELSE 'issued' END AS status,
 CONVERT(bit,CASE WHEN ${of.creditNote} THEN 1 ELSE 0 END) AS credit_note,
 CONVERT(bit,CASE WHEN ${of.debitNote} THEN 1 ELSE 0 END) AS debit_note,
 ${of.originalInvoice} AS original_invoice,${link.originalInvoice} AS offset_invoice,
 ${id(`NULLIF(${link.order},0)`)} AS [order],${id(of.entry)} AS order_entry,${id('e.FItemID')} AS product,
 item.FName AS product_name,unit.FName AS unit_name,${of.lot} AS lot,
 money.FNumber AS currency,${amount('e.FQty')} AS quantity,${day(terms.due)} AS due_on,${
		of.goods === null
			? 'NULL AS employee,NULL AS net,NULL AS gross,NULL AS delivery,NULL AS delivered_on'
			: `${book.direction === 'sales' ? id('NULLIF(h.FEmpID,0)') : 'NULL'} AS employee,${amount('e.FAmount')} AS net,${amount(`CASE WHEN h.FTranType IN (${bill.ordinaryInvoiceTypes.join(',')}) THEN e.FAmount ELSE ${bill.invoiceGross.replaceAll('line.', 'e.')} END`)} AS gross,
 moved.FBillNo+'/'+${id(`${of.goods}.FEntryID`)} AS delivery,${day('moved.FDate')} AS delivered_on`
 },${terms.method === null ? 'NULL AS settlement,NULL AS settlement_code' : 'method.FName AS settlement,method.FNumber AS settlement_code'}
FROM ${of.from} ${terms.from} ${link.from}
 ${of.goods === null ? '' : `LEFT JOIN dbo.ICStockBill moved ON moved.FInterID=${of.goods}.FInterID`}
 ${terms.method === null ? '' : `LEFT JOIN dbo.t_Settle method ON method.FItemID=${terms.method}`}
 LEFT JOIN dbo.t_ICItem item ON item.FItemID=e.FItemID
 LEFT JOIN dbo.t_Item unit ON unit.FItemID=e.FUnitID AND unit.FItemClassID=7
 LEFT JOIN dbo.t_Currency money ON money.FCurrencyID=${of.currency}
WHERE ${of.which}${floorFilterSql(link.order, floors.min(book.direction))} AND CONVERT(varchar(7),${of.on},23) IN (${monthsIn(months)})`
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

type HeldOrderLine = Pick<StoredRow<'order_lines'>, 'id' | 'product_name' | 'unit'>;
type HeldOrder = {
	readonly id: Id<'orders'>;
	/** By Kingdee's line number; the second line of one number is `<number>:<goods>`. */
	readonly lines: ReadonlyMap<string, HeldOrderLine>;
	/** Unique line per Kingdee product `FItemID`, used when an adjustment carries no `FOrderEntryID`. */
	readonly linesByProduct: ReadonlyMap<string, HeldOrderLine>;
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
			rows.map((order): [string, HeldOrder] => {
				const byProduct = new Map<string, HeldOrderLine | null>();
				for (const line of order.lines) {
					const code = line.product?.external_code;
					if (!code) continue;
					byProduct.set(code, byProduct.has(code) ? null : line);
				}
				const linesByProduct = new Map<string, HeldOrderLine>();
				for (const [code, line] of byProduct) {
					if (line !== null) linesByProduct.set(code, line);
				}
				return [
					`${order.direction}:${order.kingdee_fid}`,
					{
						id: order.id,
						lines: new Map(order.lines.map((line) => [line.source_entry_id ?? '', line])),
						linesByProduct
					}
				];
			})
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
				| 'debit_note'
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
			const productCode = nullableText(row, 'product') ?? '';
			const hasEntry = entry !== '' && entry !== '0';
			const line = hasEntry
				? (order?.lines.get(`${entry}:${productCode}`) ?? order?.lines.get(entry))
				: order?.linesByProduct.get(productCode);
			if (!line && (kind === 'delivery' || hasEntry || !order)) {
				whole = false;
				continue;
			}
			const r = columns(row);
			const lot_number = nullableText(row, 'lot');
			const delivery = nullableText(row, 'delivery');
			const orderLineId = line ? line.id : '';
			const productName = line ? line.product_name : (nullableText(row, 'product_name') ?? '');
			const unit = line ? line.unit : (nullableText(row, 'unit_name') ?? '');
			const key = `${orderLineId || productCode}/${lot_number ?? ''}/${delivery ?? ''}`;
			const before = items.get(key);
			const sum = (value: BigDecimal.BigDecimal, prior: string | null | undefined) =>
				BigDecimal.sum(value, BigDecimal.fromStringUnsafe(prior ?? '0'));
			const net = r.decimal('net', null);
			total = BigDecimal.sum(total, r.decimal('gross', null) ?? BigDecimal.fromBigInt(0n));
			items.set(key, {
				order_line_id: orderLineId,
				product_name: productName,
				unit,
				lot_number,
				delivery,
				quantity: Decimal.text(sum(r.decimal('quantity'), before?.quantity), 3),
				net_amount: net === null ? null : BigDecimal.format(sum(net, before?.net_amount))
			});
		}
		const { row } = own[0] ?? first;
		const currency = isoCurrency(row);
		const erp_id = named.size > 1 && order ? `${code}:${order.id}` : code;
		const docItems = [...items.values()];
		const totalText = kind === 'invoice' ? Decimal.text(total, currencyDigits(currency)) : null;
		const rawCreditNote =
			kind === 'invoice' &&
			own.some(({ row: lineRow }) => columns(lineRow).bool('credit_note'));
		const rawDebitNote =
			kind === 'invoice' &&
			own.some(({ row: lineRow }) => columns(lineRow).bool('debit_note'));
		const directOriginalInvoice =
			kind === 'invoice'
				? (own
						.map(({ row: lineRow }) => nullableText(lineRow, 'original_invoice'))
						.find((val) => val !== null) ?? null)
				: null;
		const offsetOriginalInvoice =
			kind === 'invoice'
				? (own
						.map(({ row: lineRow }) => nullableText(lineRow, 'offset_invoice'))
						.find((val) => val !== null) ?? null)
				: null;
		const docKind =
			kind === 'invoice'
				? classifyInvoiceDocument({
						credit_note: rawCreditNote,
						debit_note: rawDebitNote,
						original_invoice: directOriginalInvoice,
						total: totalText,
						items: docItems
					})
				: null;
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
							total: totalText,
							credit_note: docKind === 'credit_note',
							debit_note: docKind === 'debit_note',
							original_invoice:
								docKind === 'credit_note' || docKind === 'debit_note'
									? (directOriginalInvoice ?? offsetOriginalInvoice)
									: null,
							employee: nullableText(head, 'employee'),
							items: docItems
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
