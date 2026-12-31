// What settled each order's invoices: the receipts and payments Kingdee matched to them, and the credit notes set off
// against them, a row for each of them on each order.
import { BigDecimal, Effect, Schema } from 'effect';
import {
	Decimal,
	sha256_hex,
	type Id,
	type InstanceId,
	type Json,
	type StoredRow,
	type SyncCtx
} from '@norbital-ai/fuselage';
import { stepRange } from '../../service/period/+service.js';
import { currencyDigits } from '../../service/quantities/+service.js';
import { bills, directionsOf, type Direction } from './bills.js';
import { kingdeeWriteAccount } from './configuration.js';
import {
	monthsIn,
	noOrderFloors,
	orderFloors,
	ordersHere,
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
	text
} from './order-source.js';
import {
	columns,
	PlainDate,
	SourceRowInvalid,
	type DatabaseContext,
	type SqlRow
} from './polling.js';

/** Kingdee stores each match twice, from the invoice and from the receipt: only the invoice's side is read. */
const matchesOf = (direction: Direction) => {
	const bill = bills[direction];
	const { settlement, invoice, movement, invoiceTypes } = bill;
	const noted = direction === 'sales';
	return {
		from: `dbo.t_rp_CheckEntry ce JOIN dbo.t_RP_NewCheckInfo k ON k.FInterID=ce.FInterID
 JOIN dbo.t_RP_Contact c ON c.FID=k.FContactID AND c.FType=ce.FType AND c.FInvoiceID=ce.FBillID
 JOIN dbo.${invoice} h ON h.FInterID=ce.FBillID JOIN dbo.${invoice}Entry e ON e.FInterID=ce.FBillID AND e.FEntryID=ce.FEntryID
 LEFT JOIN dbo.${invoice}Entry orig ON e.FSourceTranType IN (${invoiceTypes.join(',')}) AND orig.FInterID=e.FSourceInterId AND orig.FEntryID=e.FSourceEntryID
 LEFT JOIN dbo.ICStockBillEntry moved ON moved.FInterID=CASE WHEN e.FSourceTranType=${movement} THEN e.FSourceInterId WHEN orig.FSourceTranType=${movement} THEN orig.FSourceInterId END AND moved.FEntryID=CASE WHEN e.FSourceTranType=${movement} THEN e.FSourceEntryID WHEN orig.FSourceTranType=${movement} THEN orig.FSourceEntryID END
 LEFT JOIN dbo.t_RP_NewReceiveBill receipt ON ce.FType_SRC=${settlement.source} AND receipt.FBillID=ce.FBillID_SRC`,
		noted: noted
			? `LEFT JOIN (${notedLines}) n ON n.fid=e.FInterID AND n.entry=e.FEntryID
 LEFT JOIN (${notedLines}) cn ON orig.FInterID IS NOT NULL AND cn.fid=orig.FInterID AND cn.entry=orig.FEntryID`
			: '',
		order: noted
			? 'COALESCE(NULLIF(e.FOrderInterID,0),NULLIF(orig.FOrderInterID,0),NULLIF(moved.FOrderInterID,0),n.order_fid,cn.order_fid)'
			: 'COALESCE(NULLIF(e.FOrderInterID,0),NULLIF(orig.FOrderInterID,0),NULLIF(moved.FOrderInterID,0))',
		where: `c.FRP=${settlement.rp} AND c.FType=${settlement.type} AND k.FCheckDate IS NOT NULL`
	};
};
const checkpoint = (directions: readonly Direction[]) => ({
	sql: `/* kingdee-payments-checkpoint */
SELECT 'payments' AS __key,COALESCE((SELECT * FROM (${directions
		.map((direction) => {
			const of = matchesOf(direction);
			return `SELECT '${direction}' AS direction,CONVERT(varchar(7),k.FCheckDate,23) AS [month],COUNT_BIG(*) AS n,SUM(CAST(ce.FDetailID AS bigint)) AS ids,
   SUM(ce.FCheckAmountFor) AS a,SUM(CAST(ce.FDetailID AS bigint)*DATEDIFF(day,'20000101',k.FCheckDate)) AS days,MAX(receipt.FModifyTime) AS rv,MAX(h.FOperDate) AS iv
  FROM ${of.from} WHERE ${of.where} GROUP BY CONVERT(varchar(7),k.FCheckDate,23)`;
		})
		.join('\n UNION ALL ')}) months FOR JSON PATH),'[]') AS months`
});
const matchesRead = (direction: Direction, months: readonly string[]) => {
	const of = matchesOf(direction);
	const bill = bills[direction];
	const id = (column: string) => `CONVERT(varchar(30),${column})`;
	const amount = (value: string) => `CONVERT(varchar(100),${value})`;
	const day = (column: string) => `CONVERT(varchar(10),${column},23)`;
	return {
		sql: `/* kingdee-payments */
SELECT RIGHT(REPLICATE('0',20)+${id('ce.FDetailID')},20) AS __key,${id('ce.FInterID')} AS [check],
 CASE WHEN ce.FType_SRC=${bill.settlement.source} THEN ${id('ce.FBillID_SRC')} END AS receipt,receipt.FNumber AS receipt_reference,
 other.FBillNo AS against,${id('ce.FBillID')} AS invoice,h.FBillNo AS invoice_reference,${id('e.FDetailID')} AS invoice_line,
 ${id(of.order)} AS [order],${day('k.FCheckDate')} AS settled_on,${day('receipt.FDate')} AS received_on,
 ${amount('ce.FCheckAmountFor')} AS amount,${amount(`CASE WHEN h.FTranType IN (${bill.ordinaryInvoiceTypes.join(',')}) THEN e.FAmount ELSE ${bill.invoiceGross.replaceAll('line.', 'e.')} END`)} AS gross,
 money.FNumber AS currency
FROM ${of.from} ${of.noted}
 LEFT JOIN dbo.${bill.invoice} other ON ce.FType_SRC=${bill.settlement.type} AND ce.FIsinit_SRC=0 AND other.FInterID=ce.FBillID_SRC
 LEFT JOIN dbo.t_Currency money ON money.FCurrencyID=c.FCurrencyID
WHERE ${of.where} AND CONVERT(varchar(7),k.FCheckDate,23) IN (${monthsIn(months)})`
	};
};
const Months = Schema.fromJsonString(
	Schema.Array(
		Schema.StructWithRest(
			Schema.Struct({
				direction: Schema.Literals(['sales', 'purchasing']),
				month: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}$/)),
				n: Schema.Number
			}),
			[Schema.Record(Schema.String, Schema.Unknown)]
		)
	)
);

export const testPayments = Effect.fnUntraced(function* (
	ctx: DatabaseContext,
	directions: readonly Direction[]
) {
	yield* probeNative(
		ctx,
		directions.map((direction) => matchesRead(direction, ['1900-01']))
	);
});

export const readPayments = Effect.fnUntraced(function* (
	instance: InstanceId<'kingdee'>,
	cursor: Json | null,
	ctx: SyncCtx<'kingdee'>
) {
	const directions = directionsOf(ctx.configuration);
	// orders are written to one account set alone: their documents are read from no other
	const pin = kingdeeWriteAccount(ctx.configuration);
	const account = pin === null ? {} : { account: pin };
	const [state] = yield* readNativeRows(ctx, checkpoint(directions), account);
	if (!state)
		return yield* new SourceRowInvalid({
			column: '$result',
			reason: 'The payments checkpoint returned no row'
		});
	const now = yield* checked(
		() =>
			new Map(
				Schema.decodeUnknownSync(Months)(text(state, 'months')).map(
					({ direction, month, n, ...sums }) => [
						`${month}:${direction}`,
						{ n, digest: JSON.stringify([n, sums]) }
					]
				)
			)
	);
	return yield* readMonths({
		cursor,
		protocol: 'kingdee-payments-v1',
		account: pin ?? '',
		scope: sha256_hex(JSON.stringify(directions.map((one) => matchesRead(one, []).sql))),
		now,
		page: 1500,
		gone: (code) => ({ $id: code, external_code: code, active: false }),
		waits: (months) =>
			`Payments of ${months.join(', ')} settle an invoice that is not here yet. They are read again.`,
		read: Effect.fnUntraced(function* (page) {
			const native = (yield* Effect.forEach(directions, (direction) => {
				const months = page.flatMap((key) =>
					key.endsWith(`:${direction}`) ? [key.slice(0, 7)] : []
				);
				return months.length === 0
					? Effect.succeed([])
					: Effect.map(readNativeRows(ctx, matchesRead(direction, months), account), (rows) =>
							rows.map((row) => ({ direction, row }))
						);
			})).flat();
			const floors = yield* orderFloors(ctx, instance, directions);
			const orders = yield* ordersHere(
				ctx,
				instance,
				native.flatMap(({ row }) => nullableText(row, 'order') ?? [])
			);
			// an invoice of several orders is here once for each of them
			const invoices = new Map<string, Id<'transactions'>>();
			yield* Effect.forEach(inChunks([...new Set(orders.values())]), (ids) =>
				ctx.query.transactions(
					{
						name: 'row',
						where: { source: { eq: instance }, kind: { eq: 'invoice' }, order: { in: ids } },
						limit: 1000
					},
					function* (batch) {
						for (const { id, erp_id, order } of batch) invoices.set(`${erp_id}/${order}`, id);
					}
				)
			);
			const held: string[] = [];
			yield* ctx.query.source_payments(
				{
					name: 'row',
					where: {
						source: { eq: instance },
						active: { eq: true },
						or: page.map((key) => {
							const { from, until } = stepRange('month', PlainDate(`${key.slice(0, 7)}-01`));
							const direction = key.endsWith(':sales') ? 'sales' : 'purchasing';
							return {
								external_code: { like: `${bills[direction].ids.settlement}:%` },
								settled_on: { gte: from, lt: until }
							};
						})
					},
					limit: 1000
				},
				function* (batch) {
					held.push(...batch.map(({ external_code }) => external_code));
				}
			);
			return {
				held,
				found: yield* checked(() =>
					[
						...Map.groupBy(
							native,
							({ direction, row }) => `${direction}:${exactId(row, 'check')}`
						).values()
					].flatMap((matches) => paymentRows(matches, orders, invoices, floors))
				)
			};
		})
	});
});

type Found = {
	readonly month: string;
	readonly whole: boolean;
	readonly row:
		| (Pick<
				StoredRow<'source_payments'>,
				| 'external_code'
				| 'order'
				| 'invoice'
				| 'kind'
				| 'reference'
				| 'offset_against'
				| 'settled_on'
				| 'received_on'
				| 'currency'
				| 'amount'
				| 'allocations'
				| 'active'
		  > & { readonly $id: string })
		| null;
};
const sum = (rows: readonly { readonly row: SqlRow }[]) =>
	BigDecimal.sumAll(rows.map(({ row }) => columns(row).decimal('amount')));
/** One match of an invoice: what each receipt, or the credit notes set off against it, settled of each order. */
export function paymentRows(
	matches: readonly { readonly direction: Direction; readonly row: SqlRow }[],
	orders: ReadonlyMap<string, Id<'orders'>>,
	invoices: ReadonlyMap<string, Id<'transactions'>>,
	floors: OrderFloors = noOrderFloors
): readonly Found[] {
	const several = new Set(matches.map(({ row }) => nullableText(row, 'receipt'))).size > 1;
	return [
		...Map.groupBy(
			matches,
			({ row }) => `${nullableText(row, 'receipt')}/${nullableText(row, 'order')}`
		).values()
	].flatMap((own): Found[] => {
		const [first] = own;
		const fid = first && nullableText(first.row, 'order');
		const amount = sum(own);
		// what names no order is no order's, and a match that comes to nothing settled nothing
		if (!first || !fid || BigDecimal.isZero(amount)) return [];
		const { direction, row } = first;
		const { ids } = bills[direction];
		const settled_on = sourceDate(row, 'settled_on');
		if (!settled_on)
			throw new SourceRowInvalid({ column: 'FCheckDate', reason: 'Expected a dated settlement' });
		const month = `${settled_on.slice(0, 7)}:${direction}`;
		const order = orders.get(`${direction}:${fid}`);
		const bill = `${ids.invoice}:${exactId(row, 'invoice')}`;
		const alone = order && invoices.get(`${bill}/${order}`);
		const invoice = alone ?? (order && invoices.get(`${bill}:${order}/${order}`));
		if (!order || !invoice)
			return [{ month, whole: !order && floors.before(direction, fid), row: null }];
		const receipt = nullableText(row, 'receipt');
		const check = exactId(row, 'check');
		const external_code = [
			ids.settlement,
			check,
			...(several || receipt === null ? [receipt ?? 'offset'] : []),
			...(alone ? [] : [order])
		].join(':');
		const currency = isoCurrency(row);
		const against = [...new Set(own.flatMap(({ row }) => nullableText(row, 'against') ?? []))];
		return [
			{
				month,
				whole: true,
				row: {
					$id: external_code,
					external_code,
					order,
					invoice,
					kind:
						receipt === null ? 'offset' : BigDecimal.isNegative(amount) ? 'refund' : ids.settlement,
					// a few matches of 2019 name a receipt Kingdee holds no more
					reference: `${(receipt && nullableText(row, 'receipt_reference')) ?? text(row, 'invoice_reference')}/${check}`,
					offset_against: against.length > 0 ? against.sort().join(', ') : null,
					settled_on,
					received_on: sourceDate(row, 'received_on'),
					currency,
					amount: Decimal.text(amount, currencyDigits(currency)),
					// commission is worked out from what came in for each line of a sale
					allocations:
						direction === 'sales' && receipt !== null
							? own.map(({ row }) => ({
									line: `${bill}:${exactId(row, 'invoice_line')}`,
									gross: BigDecimal.format(columns(row).decimal('gross')),
									amount: BigDecimal.format(columns(row).decimal('amount'))
								}))
							: null,
					active: true
				}
			}
		];
	});
}
