import { validDate, paymentPlans, safeDueDate } from './payment-plans.js';
import { BigDecimal, Effect, Option, Schema } from 'effect';
import {
	sha256_hex,
	type InstanceId,
	type Json,
	type Row,
	type SyncCtx
} from '@norbital-ai/fuselage';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import { historyFromSql } from '../../lib/history.js';
import {
	currencyDigits,
	fixedDecimal,
	purchasePaymentStatus,
	summarizeExpenses,
	type ExpenseLine,
	type HookWeight
} from '../../lib/purchase-listing.js';
import {
	kingdeePurchaseListingAccount,
	kingdeeSettlementRules,
	type SettlementRules
} from './configuration.js';
import { settlementDate } from './order-batch.js';
import {
	checked,
	exactId,
	flag,
	nullableText,
	readNativeRows,
	sourceDate,
	text,
	type NativeProjection
} from './order-source.js';
import {
	columns,
	currency,
	Instant,
	SourceRowInvalid,
	SourceUnavailable,
	type DatabaseContext,
	type SqlRow
} from './polling.js';

// Kingdee stamps the order line on every receipt, return, invoice and credit note made from it, however many steps on.
/** What each order line received: audited receipts, less what went back. */
export const received = `(SELECT pe.FOrderInterID AS oid,pe.FOrderEntryID AS oentry,ph.FDate AS received_on,ph.FOperDate AS rv,pe.FQty AS qty,pe.FAmount AS amount
 FROM dbo.ICStockBillEntry pe JOIN dbo.ICStockBill ph ON ph.FInterID=pe.FInterID
 WHERE pe.FOrderInterID>0 AND ph.FTranType=1 AND ph.FCancellation=0 AND ph.FCheckDate IS NOT NULL)`;
/** What each order line was billed: audited invoices, less the credit notes against them. */
const billed = `(SELECT ve.FOrderInterID AS oid,ve.FOrderEntryID AS oentry,vh.FInterID AS inv,vh.FBillNo AS inv_no,
  COALESCE(vh.FFincDate,vh.FDate) AS inv_date,vh.FOperDate AS rv,ve.FQty AS qty,ve.FStdAmount AS net,ve.FStdTaxAmount AS tax
 FROM dbo.ICPurchaseEntry ve JOIN dbo.ICPurchase vh ON vh.FInterID=ve.FInterID
 WHERE ve.FOrderInterID>0 AND vh.FCancellation=0 AND vh.FCheckDate IS NOT NULL)`;
const settledShare =
	'CASE WHEN ct.a IS NULL OR ct.a=0 THEN 0 ELSE (il.net+il.tax)*(ct.a-ct.r)/ct.a END';
const inReport = `o.FCancellation=0 AND o.FDate>=CONVERT(datetime,'${historyFromSql}',112)`;
const month = 'CONVERT(varchar(7),o.FDate,23)';

/**
 * Where every table the listing reads stands, in one request: for each month of orders, what its lines, receipts,
 * invoices, payments and due dates add up to, and the names and the duty and VAT that every month shares. A month whose
 * sums moved is read again, and no other.
 */
const checkpoint: NativeProjection = {
	sql: `/* kingdee-purchase-listing-checkpoint */
SELECT 'pl' AS __key,CONVERT(varchar(33),SYSUTCDATETIME(),126)+'Z' AS observed_at,
 COALESCE((SELECT sold.*,rc.rv AS rc_rv,rc.q AS rc_q,rc.a AS rc_a,iv.rv AS iv_rv,iv.n AS iv_n,iv.t AS iv_t,iv.ct_rv,iv.ct_r,iv.pl_d,iv.ck_m
  FROM (SELECT ${month} AS p,COUNT_BIG(*) AS n,MAX(o.FOperDate) AS rv,SUM(e.FQty) AS q,SUM(e.FAllAmount) AS a
   FROM dbo.POOrder o JOIN dbo.POOrderEntry e ON e.FInterID=o.FInterID WHERE ${inReport} GROUP BY ${month}) sold
  LEFT JOIN (SELECT ${month} AS p,MAX(r.rv) AS rv,SUM(r.qty) AS q,SUM(r.amount) AS a
   FROM ${received} r JOIN dbo.POOrder o ON o.FInterID=r.oid WHERE ${inReport} GROUP BY ${month}) rc ON rc.p=sold.p
  LEFT JOIN (SELECT ${month} AS p,MAX(b.rv) AS rv,SUM(b.net) AS n,SUM(b.tax) AS t,MAX(ct.rv) AS ct_rv,SUM(ct.r) AS ct_r,SUM(pl.d) AS pl_d,MAX(ck.m) AS ck_m
   FROM ${billed} b JOIN dbo.POOrder o ON o.FInterID=b.oid
   LEFT JOIN (SELECT FInvoiceID,MAX(FModifyTime) AS rv,SUM(FRemainAmount) AS r FROM dbo.t_RP_Contact
    WHERE FRP=0 AND FType=4 GROUP BY FInvoiceID) ct ON ct.FInvoiceID=b.inv
   LEFT JOIN (SELECT FInterID,SUM(CAST(FInterID AS bigint)*COALESCE(DATEDIFF(day,'20000101',${validDate('FDate')}),0)) AS d
    FROM dbo.t_RP_Plan_Ap WHERE FRP=0 GROUP BY FInterID) pl ON pl.FInterID=b.inv
   LEFT JOIN (SELECT payable.FInvoiceID,MAX(ce.FInterID) AS m FROM dbo.t_RP_Contact payable
    JOIN dbo.t_RP_NewCheckInfo ch ON ch.FContactID=payable.FID
    JOIN dbo.t_rp_CheckEntry ce ON ce.FInterID=ch.FInterID AND ce.FType=4 AND ce.FType_SRC=6
    WHERE payable.FRP=0 AND payable.FType=4 AND payable.FInvoiceID>0 GROUP BY payable.FInvoiceID) ck ON ck.FInvoiceID=b.inv
   WHERE ${inReport} GROUP BY ${month}) iv ON iv.p=sold.p
  ORDER BY sold.p FOR JSON PATH),'[]') AS months,
 (SELECT (SELECT MAX(FModifyTime) FROM dbo.t_Supplier) AS suppliers,(SELECT MAX(FModifyTime) FROM dbo.t_ICItem) AS items,
   (SELECT MAX(FModifyTime) FROM dbo.t_Item WHERE FItemClassID=2037 OR FItemID IN (SELECT FUnitID FROM dbo.t_ICItem)) AS categories,
   (SELECT COUNT_BIG(*) FROM dbo.t_Settle) AS terms,
   (SELECT COUNT_BIG(*) FROM dbo.ICExpenses WHERE FCancellation=0) AS expenses,
   (SELECT SUM(CAST(FHookInterID AS bigint)) FROM dbo.ICExpenses WHERE FCancellation=0) AS attached,
   (SELECT SUM(FStdAmount) FROM dbo.ICExpensesEntry) AS charged,
   (SELECT COUNT_BIG(*) FROM dbo.ICHookRelations WHERE FHookType=0 AND FTranType=1) AS hooks
  FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) AS shared`
};

/**
 * One row per non-cancelled PO line from 2025-01-01 onward, with receipts (`rc`) and invoices (`iv`) added up before
 * joining so the PO-line grain cannot multiply. Invoice numbers ride a flat companion query (`listingInvoiceNumbers`)
 * to avoid a correlated subquery for each line.
 */
const listingLines = (whereExtra = ''): NativeProjection => ({
	sql: `/* kingdee-purchase-listing-lines */
SELECT
 RIGHT(REPLICATE('0',20)+CONVERT(varchar(20),e.FInterID),20)+':'+RIGHT(REPLICATE('0',10)+CONVERT(varchar(10),e.FEntryID),10) AS __key,
 e.FInterID AS order_id, e.FEntryID AS entry_id,
 o.FBillNo AS order_number, CONVERT(varchar(10),o.FDate,23) AS ordered_on,
 o.FSupplyID AS supplier_id, sp.FName AS supplier_name,
 pc.FName AS product_category, it.FModel AS product_spec, mu.FName AS unit,
 CONVERT(varchar(40),e.FQty) AS quantity,
 cur.FNumber AS currency,
 CONVERT(varchar(40),e.FTaxPrice) AS unit_price,
 CONVERT(varchar(40),CONVERT(decimal(18,8),o.FExchangeRate)) AS exchange_rate,
 CONVERT(varchar(40),e.FAllAmount) AS amount,
 CONVERT(varchar(40),e.FAllAmount*CONVERT(decimal(18,8),o.FExchangeRate)) AS amount_base,
 CONVERT(varchar(40),ISNULL(rc.qty,0)) AS received_qty,
 CONVERT(varchar(10),rc.last_date,23) AS last_received_on,
 CONVERT(varchar(10),iv.invoice_date,23) AS invoiced_on,
 ISNULL(iv.lines,0) AS invoice_lines,
 CONVERT(varchar(40),iv.qty) AS invoiced_qty,
 CONVERT(varchar(40),iv.net) AS net_amount,
 CONVERT(varchar(40),iv.tax) AS invoice_tax,
 CONVERT(varchar(40),iv.paid) AS paid_amount,
 iv.status_min, iv.status_max,
 CONVERT(varchar(10),iv.due_date,23) AS due_on,
 CONVERT(varchar(10),iv.pay_date,23) AS paid_on,
 st.FNumber AS settlement_code, st.FName AS settlement,
 COALESCE(NULLIF(LTRIM(RTRIM(e.FNote)),''),o.FExplanation) AS note
FROM dbo.POOrderEntry e
JOIN dbo.POOrder o ON o.FInterID=e.FInterID
LEFT JOIN dbo.t_Supplier sp ON sp.FItemID=o.FSupplyID
LEFT JOIN dbo.t_ICItem it ON it.FItemID=e.FItemID
LEFT JOIN dbo.t_Item mu ON mu.FItemID=it.FUnitID
LEFT JOIN dbo.t_Item pc ON pc.FItemID=it.FComCategoryID AND pc.FItemClassID=2037
LEFT JOIN dbo.t_Currency cur ON cur.FCurrencyID=o.FCurrencyID
LEFT JOIN dbo.t_Settle st ON st.FItemID=o.FSettleID
LEFT JOIN (
 SELECT oid, oentry, SUM(qty) AS qty, MAX(received_on) AS last_date FROM ${received} r GROUP BY oid, oentry
) rc ON rc.oid=e.FInterID AND rc.oentry=e.FEntryID
LEFT JOIN (
 SELECT il.oid, il.oentry, COUNT(*) AS lines,
  COALESCE(MAX(CASE WHEN il.net+il.tax>0 THEN il.inv_date END),MAX(il.inv_date)) AS invoice_date,
  SUM(il.qty) AS qty,
  SUM(il.net) AS net, SUM(il.tax) AS tax, SUM(${settledShare}) AS paid,
  MIN(ct.status) AS status_min, MAX(ct.status) AS status_max,
  COALESCE(MAX(CASE WHEN il.net+il.tax>0 THEN COALESCE(pl.open_due,pl.last_due) END),MAX(COALESCE(pl.open_due,pl.last_due))) AS due_date,
  MAX(pd.d) AS pay_date
 FROM ${billed} il
 LEFT JOIN (
  SELECT c.FInvoiceID, SUM(c.FAmount) AS a, SUM(c.FRemainAmount) AS r,
   CASE WHEN SUM(c.FRemainAmount)=0 THEN 2 WHEN SUM(c.FRemainAmount)=SUM(c.FAmount) THEN 0 ELSE 1 END AS status
  FROM dbo.t_RP_Contact c WHERE c.FRP=0 AND c.FType=4 GROUP BY c.FInvoiceID
 ) ct ON ct.FInvoiceID=il.inv
 LEFT JOIN ${paymentPlans(0)} pl ON pl.FInterID=il.inv
 LEFT JOIN (
  SELECT payable.FInvoiceID, MAX(rb.FDate) AS d
  FROM dbo.t_RP_Contact payable JOIN dbo.t_RP_NewCheckInfo ch ON ch.FContactID=payable.FID
  JOIN dbo.t_rp_CheckEntry ce ON ce.FInterID=ch.FInterID AND ce.FType=4 AND ce.FType_SRC=6
  JOIN dbo.t_RP_NewReceiveBill rb ON rb.FBillID=ce.FBillID_SRC
  WHERE payable.FRP=0 AND payable.FType=4 AND payable.FInvoiceID>0 GROUP BY payable.FInvoiceID
 ) pd ON pd.FInvoiceID=il.inv
 GROUP BY il.oid, il.oentry
) iv ON iv.oid=e.FInterID AND iv.oentry=e.FEntryID
WHERE ${inReport}${whereExtra}`
});

/** Each order line's invoice numbers. */
const listingInvoiceNumbers = (whereExtra = ''): NativeProjection => ({
	sql: `/* kingdee-purchase-listing-invoice-numbers */
SELECT
 RIGHT(REPLICATE('0',20)+CONVERT(varchar(20),x.oid),20)+':'+RIGHT(REPLICATE('0',10)+CONVERT(varchar(10),x.oentry),10)+':'+RIGHT(REPLICATE('0',20)+CONVERT(varchar(20),x.inv),20) AS __key,
 x.oid AS order_id, x.oentry AS entry_id, x.inv_no AS invoice_number
FROM (SELECT DISTINCT b.oid, b.oentry, b.inv, b.inv_no FROM ${billed} b JOIN dbo.POOrder o ON o.FInterID=b.oid
 WHERE ${inReport}${whereExtra} AND LTRIM(RTRIM(b.inv_no))<>'') x`
});

/** Customs-duty (`005`) and import-VAT (`002`) expense-invoice lines, with the receipts they are attached to, if any yet. */
const expenseLines = (whereExtra = ''): NativeProjection => ({
	sql: `/* kingdee-purchase-listing-expense-lines */
SELECT
 RIGHT(REPLICATE('0',20)+CONVERT(varchar(20),e.FInterID),20)+':'+RIGHT(REPLICATE('0',10)+CONVERT(varchar(10),e.FEntryID),10) AS __key,
 e.FInterID AS expense_id, e.FEntryID AS expense_entry_id,
 ISNULL(x.FHookInterID,0) AS group_id,
 CONVERT(varchar(10),x.FDate,23) AS dated_on,
 CASE WHEN xi.FNumber='005' THEN 'duty' ELSE 'import_vat' END AS kind,
 CONVERT(varchar(40),e.FStdAmount) AS amount
FROM dbo.ICExpenses x
JOIN dbo.ICExpensesEntry e ON e.FInterID=x.FInterID
JOIN dbo.t_Item xi ON xi.FItemID=e.FItemID
WHERE xi.FNumber IN ('002','005') AND x.FCancellation=0${whereExtra}`
});

/** Single-pass receipt weights per hook group referenced by hooked duty/import-VAT expenses. */
const hookWeights = (whereExtra = ''): NativeProjection => ({
	sql: `/* kingdee-purchase-listing-hook-weights */
SELECT
 RIGHT(REPLICATE('0',20)+CONVERT(varchar(20),gl.grp),20)+':'+RIGHT(REPLICATE('0',20)+CONVERT(varchar(20),gl.oid),20)+':'+RIGHT(REPLICATE('0',10)+CONVERT(varchar(10),gl.oentry),10) AS __key,
 gl.grp AS group_id, gl.oid AS order_id, gl.oentry AS entry_id,
 CONVERT(varchar(40),gl.w) AS weight,
 CONVERT(bit,CASE WHEN ${inReport} THEN 1 ELSE 0 END) AS in_report
FROM (
 SELECT h.FGroupNo AS grp, pe.FOrderInterID AS oid, pe.FOrderEntryID AS oentry, SUM(pe.FAmount) AS w
 FROM (SELECT DISTINCT FGroupNo, FIBInterID, FEntryID FROM dbo.ICHookRelations
  WHERE FHookType=0 AND FTranType=1) h
 JOIN dbo.ICStockBillEntry pe ON pe.FInterID=h.FIBInterID AND pe.FEntryID=h.FEntryID
  AND pe.FOrderInterID>0
 WHERE h.FGroupNo IN (
  SELECT DISTINCT x.FHookInterID
  FROM dbo.ICExpenses x
  JOIN dbo.ICExpensesEntry e ON e.FInterID=x.FInterID
  JOIN dbo.t_Item xi ON xi.FItemID=e.FItemID
  WHERE xi.FNumber IN ('002','005') AND x.FCancellation=0 AND x.FHookInterID>0
 )
 GROUP BY h.FGroupNo, pe.FOrderInterID, pe.FOrderEntryID
) gl
LEFT JOIN dbo.POOrder o ON o.FInterID=gl.oid
WHERE 1=1${whereExtra}`
});

const invalid = (column: string, reason: string) => new SourceRowInvalid({ column, reason });
const clean = (value: string) => value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
const cleanOrNull = (value: string | null) => {
	if (value === null) return null;
	const trimmed = clean(value);
	return trimmed || null;
};
const optionalInt = (row: SqlRow, name: string): number | null => {
	const value = row[name];
	if (value === null || value === undefined) return null;
	const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
	if (typeof n !== 'number' || !Number.isInteger(n))
		throw invalid(name, 'Expected an integer value');
	return n;
};
const decimalOrNull = (row: SqlRow, name: string, scale: number): string | null => {
	const value = columns(row).decimal(name, null);
	return value === null ? null : fixedDecimal(value, scale);
};
const sumOptional = (a: string | null, b: string | null, scale: number): string | null =>
	a === null && b === null
		? null
		: fixedDecimal(
				BigDecimal.sum(
					BigDecimal.fromStringUnsafe(a ?? '0'),
					BigDecimal.fromStringUnsafe(b ?? '0')
				),
				scale
			);

type Entry = Row<'source_purchase_orders'>['entries'][number];

function mapExpenseLine(row: SqlRow, moneyScale: number): ExpenseLine {
	const kind = text(row, 'kind');
	if (kind !== 'duty' && kind !== 'import_vat')
		throw invalid('kind', 'Expected duty or import_vat expense kind');
	const dated_on = sourceDate(row, 'dated_on');
	const amount = decimalOrNull(row, 'amount', moneyScale);
	if (!dated_on || amount === null)
		throw invalid('ICExpensesEntry', 'Expense line requires a date and numeric amount');
	return {
		expense_id: exactId(row, 'expense_id'),
		expense_entry_id: exactId(row, 'expense_entry_id'),
		group_id: exactId(row, 'group_id'),
		dated_on,
		kind,
		amount
	};
}

function mapHookWeight(row: SqlRow): HookWeight {
	const weight = decimalOrNull(row, 'weight', 8);
	if (weight === null) throw invalid('ICHookRelations', 'Hook weight requires a numeric amount');
	return {
		group_id: exactId(row, 'group_id'),
		order_id: exactId(row, 'order_id'),
		entry_id: exactId(row, 'entry_id'),
		weight,
		in_report: flag(row, 'in_report')
	};
}

export function mapPurchaseListingEntry(
	row: SqlRow,
	share: { readonly duty: string | null; readonly import_vat: string | null },
	rules: typeof SettlementRules.Type,
	moneyScale: number,
	invoiceNumbers: string | null
): Entry {
	const order_id = exactId(row, 'order_id');
	const entry_id = exactId(row, 'entry_id');
	const ordered_on = sourceDate(row, 'ordered_on');
	if (!ordered_on) throw invalid('FDate', 'Purchase order line requires an order date');
	const quantity = decimalOrNull(row, 'quantity', 3);
	const received_qty = decimalOrNull(row, 'received_qty', 3);
	if (quantity === null || received_qty === null)
		throw invalid('FQty', 'Purchase order line requires valid quantities');
	const rawCategory = cleanOrNull(nullableText(row, 'product_category'));
	const rawSettle = cleanOrNull(nullableText(row, 'settlement'));
	const settlement = rawSettle === '*' ? null : rawSettle;
	const settleCode = cleanOrNull(nullableText(row, 'settlement_code'));
	const rule = settleCode ? rules[settleCode] : undefined;
	const rawCurrency = cleanOrNull(nullableText(row, 'currency'));
	const currencyCode = rawCurrency === 'RMB' ? 'CNY' : rawCurrency;
	const invoiced_on = sourceDate(row, 'invoiced_on');
	const invoiced_qty = decimalOrNull(row, 'invoiced_qty', 3);
	const net_amount = decimalOrNull(row, 'net_amount', moneyScale);
	const invoice_tax = decimalOrNull(row, 'invoice_tax', moneyScale);
	const invoice_amount =
		net_amount === null ? null : sumOptional(net_amount, invoice_tax, moneyScale);
	const vat_amount = sumOptional(invoice_tax, share.import_vat, moneyScale);
	const planDue = safeDueDate(sourceDate(row, 'due_on'));
	const due_on =
		planDue ??
		(invoiced_on !== null && rule !== undefined
			? settlementDate(invoiced_on, rule.creditDays, rule.fromMonthEnd)
			: null);
	const invoiceLines = optionalInt(row, 'invoice_lines') ?? 0;
	const statusMin = optionalInt(row, 'status_min');
	const statusMax = optionalInt(row, 'status_max');
	const origScale = currencyCode ? currencyDigits(currencyCode) : moneyScale;
	const rawPaid = decimalOrNull(row, 'paid_amount', moneyScale);
	// Fully settled invoices can drift by 1-2 cents when net + tax are rounded separately from (net + tax); clamp penny drift.
	const paid_amount =
		statusMin === 2 &&
		statusMax === 2 &&
		rawPaid !== null &&
		invoice_amount !== null &&
		BigDecimal.isLessThanOrEqualTo(
			BigDecimal.abs(
				BigDecimal.subtract(
					BigDecimal.fromStringUnsafe(rawPaid),
					BigDecimal.fromStringUnsafe(invoice_amount)
				)
			),
			BigDecimal.fromStringUnsafe('0.02')
		)
			? invoice_amount
			: rawPaid;
	return {
		order_id,
		entry_id,
		order_number: cleanOrNull(nullableText(row, 'order_number')) ?? '',
		ordered_on,
		supplier_id: row['supplier_id'] == null ? null : exactId(row, 'supplier_id'),
		supplier_name: cleanOrNull(nullableText(row, 'supplier_name')),
		product_category: rawCategory === '*' ? null : rawCategory,
		product_spec: cleanOrNull(nullableText(row, 'product_spec')),
		unit: cleanOrNull(nullableText(row, 'unit')),
		quantity,
		currency: currencyCode,
		unit_price: decimalOrNull(row, 'unit_price', 8),
		exchange_rate: decimalOrNull(row, 'exchange_rate', 8),
		amount: decimalOrNull(row, 'amount', origScale),
		amount_base: decimalOrNull(row, 'amount_base', moneyScale),
		received_qty,
		last_received_on: sourceDate(row, 'last_received_on'),
		invoice_numbers: invoiceNumbers,
		invoiced_on,
		invoiced_qty,
		invoice_amount,
		duty: share.duty,
		vat_amount,
		net_amount,
		settlement,
		due_on,
		paid_amount,
		paid_on: sourceDate(row, 'paid_on'),
		payment_status: purchasePaymentStatus(
			invoiceLines,
			statusMin,
			statusMax,
			invoiced_qty,
			quantity,
			invoice_amount
		),
		note: cleanOrNull(nullableText(row, 'note'))
	};
}

const Months = Schema.fromJsonString(
	Schema.Array(
		Schema.StructWithRest(
			Schema.Struct({ p: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}$/)) }),
			[Schema.Record(Schema.String, Schema.Unknown)]
		)
	)
);
const sourceCheckpoint = Effect.fnUntraced(function* (ctx: DatabaseContext, account: string) {
	const [row] = yield* readNativeRows(ctx, checkpoint, { account });
	if (!row) return yield* invalid('POOrder', 'Purchase listing checkpoint returned no row');
	return yield* checked(() => ({
		observed_at: Instant(columns(row).instant('observed_at')),
		/** What every month's rows rest on besides its own documents. */
		shared: text(row, 'shared'),
		months: Object.fromEntries(
			Schema.decodeUnknownSync(Months)(text(row, 'months')).map(({ p, ...sums }) => [
				p,
				JSON.stringify(sums)
			])
		)
	}));
});

export const testPurchaseListing = Effect.fnUntraced(function* (
	ctx: DatabaseContext,
	account: string
) {
	yield* sourceCheckpoint(ctx, account);
	// SQL Server checks every table, column and SELECT permission even with 0 rows returned.
	yield* readNativeRows(ctx, listingLines(' AND 1=0'), { account });
	yield* readNativeRows(ctx, listingInvoiceNumbers(' AND 1=0'), { account });
	yield* readNativeRows(ctx, expenseLines(' AND 1=0'), { account });
	yield* readNativeRows(ctx, hookWeights(' AND 1=0'), { account });
});

const Cursor = Schema.Struct({
	protocol: Schema.Literal('kingdee-purchase-listing-v2'),
	account: Schema.String,
	scope: Schema.String,
	shared: Schema.String,
	months: Schema.Record(Schema.String, Schema.String)
});

export const readPurchaseListing = Effect.fnUntraced(function* (
	instance: InstanceId<'kingdee'>,
	cursor: Json | null,
	ctx: SyncCtx<'kingdee'>,
	unchanged: boolean
) {
	if (!ctx.configuration.purchaseListingAccount?.trim()) return { rows: [], cursor, more: false };
	const account = kingdeePurchaseListingAccount(ctx.configuration);
	if (account === null)
		return yield* new SourceUnavailable({
			reason: 'Purchase listing requires a verified account identity'
		});
	if (!unchanged) {
		const { sys_integration: ledgers } = yield* ctx.query({
			sys_integration: { where: { integration: { eq: 'kingdee' } }, fields: ['configuration'] }
		});
		if (
			ledgers.rows.some(
				(row) => row.id !== instance && kingdeePurchaseListingAccount(row.configuration) === account
			)
		)
			return yield* new SourceUnavailable({
				reason: 'Enable purchase listing on one ledger per account set'
			});
	}
	// a checkpoint another version of this read left begins it again
	const prior = Option.getOrNull(Schema.decodeUnknownOption(Cursor)(cursor));
	if (prior && prior.account !== account)
		return yield* invalid(
			'$cursor',
			'The verified purchase listing account changed. Review its retained snapshot before resetting.'
		);
	const denomination = yield* checked(() => currency(ctx.configuration.baseCurrency));
	const digits = currencyDigits(denomination);
	const rules = yield* kingdeeSettlementRules(ctx.configuration);
	const scope = sha256_hex(JSON.stringify([account, denomination, rules, listingLines().sql]));
	const before = yield* sourceCheckpoint(ctx, account);
	const same = prior?.scope === scope && prior.shared === before.shared;
	const held = Object.keys(prior?.months ?? {}).sort();
	const months = Object.keys(before.months).sort();
	const moved = months.filter((month) => !same || prior.months[month] !== before.months[month]);
	const emptied = held.filter((month) => !(month in before.months));
	// nothing this listing shows moved: neither its joins nor the workspace is asked
	if (moved.length === 0 && emptied.length === 0) return { rows: [], cursor, more: false };
	// the newest month carries the notice, so it is written with any other, and again by the one it stops being newest in
	const newest = months.at(-1);
	const reading = months.filter(
		(month) => moved.includes(month) || month === newest || month === held.at(-1)
	);
	const ofMonths = same ? ` AND ${month} IN (${reading.map((on) => `'${on}'`).join(',')})` : '';
	const [rawLines, rawInvoices, rawExpenses, rawWeights] =
		reading.length === 0
			? [[], [], [], []]
			: yield* Effect.all(
					[
						readNativeRows(ctx, listingLines(ofMonths), { account }),
						readNativeRows(ctx, listingInvoiceNumbers(ofMonths), { account }),
						readNativeRows(ctx, expenseLines(), { account }),
						readNativeRows(ctx, hookWeights(), { account })
					],
					{ concurrency: 4 }
				);
	const after = yield* sourceCheckpoint(ctx, account);
	if (
		JSON.stringify([after.shared, after.months]) !== JSON.stringify([before.shared, before.months])
	)
		return yield* new FacilityFailure({
			kind: 'upstream',
			message: 'Purchase documents changed during this read. The previous snapshot is retained.'
		});

	const { entries, notice } = yield* checked(() => {
		const invoicesByLine = new Map<string, Set<string>>();
		for (const row of rawInvoices) {
			const no = cleanOrNull(nullableText(row, 'invoice_number'));
			if (!no) continue;
			const key = `${exactId(row, 'order_id')}/${exactId(row, 'entry_id')}`;
			const set = invoicesByLine.get(key);
			if (set) set.add(no);
			else invoicesByLine.set(key, new Set([no]));
		}
		const seen = new Set<string>();
		for (const row of rawLines) {
			const key = `${exactId(row, 'order_id')}/${exactId(row, 'entry_id')}`;
			if (seen.has(key))
				throw invalid('POOrderEntry', `Purchase listing returned duplicate PO line ${key}`);
			seen.add(key);
		}
		const expenses = rawExpenses.map((row) => mapExpenseLine(row, digits));
		const weights = rawWeights.map(mapHookWeight);
		// the months read, and for the others the lines a duty or VAT share names
		const reportKeys = new Set([
			...seen,
			...weights.filter((w) => w.in_report).map((w) => `${w.order_id}/${w.entry_id}`)
		]);
		const { shares, notice } = summarizeExpenses(expenses, weights, reportKeys, digits);
		const mapped = rawLines.map((row) => {
			const key = `${exactId(row, 'order_id')}/${exactId(row, 'entry_id')}`;
			const share = shares.get(key) ?? { duty: null, import_vat: null };
			const nos = invoicesByLine.get(key);
			const invoiceNumbers = nos ? [...nos].sort().join(', ') : null;
			return mapPurchaseListingEntry(row, share, rules, digits, invoiceNumbers);
		});
		return { entries: mapped, notice };
	});

	const byMonth = Map.groupBy(entries, ({ ordered_on }) => ordered_on.slice(0, 7));
	const rows = yield* Effect.forEach([...emptied, ...reading], (period) => {
		const listed = byMonth.get(period) ?? [];
		return new TextEncoder().encode(JSON.stringify(listed)).byteLength > 5 * 1024 * 1024
			? Effect.fail(
					invalid(
						'POOrderEntry',
						`Purchase listing period ${period} exceeds its atomic publish bound`
					)
				)
			: Effect.succeed({
					$id: `purchase-listing:${period}`,
					period,
					currency: denomination,
					observed_at: after.observed_at,
					entries: listed,
					expense_notice: period === newest ? notice : null
				});
	});
	return {
		rows,
		cursor: {
			protocol: 'kingdee-purchase-listing-v2' as const,
			account,
			scope,
			shared: after.shared,
			months: after.months
		},
		more: false
	};
});
