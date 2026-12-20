import { paymentPlans, validDate } from './payment-plans.js';
import { safeDueDate } from '../../lib/payables.js';
import { BigDecimal, Duration, Effect, Option, Schema } from 'effect';
import {
	sha256_hex,
	type Health,
	type Id,
	type PlainDate as FuselagePlainDate,
	type Row,
	type SyncCtx,
	type Json,
	type Where
} from '@norbital-ai/fuselage';
import { FacilityFailure, type ReadFailed } from '@norbital-ai/fuselage/errors';
import { hash, numeric } from '../../lib/commercial.js';
import { fallbackOrderUuid, importedOrderKey, queryIdForOrderUuid } from './order-identity.js';
import { NO_CUSTOMER_PO } from './order-batch.js';
import { sourceOrderUuid } from './submission.js';
import { requireReadAccount } from './sql.js';
import { bills, directionsOf, type Bill, type Direction } from './bills.js';
import {
	kingdeeCreditAccount,
	kingdeeCreditPolicyOf,
	kingdeeSettlementRules,
	kingdeeWriteTarget
} from './configuration.js';
import { evaluateDeliveriesCredit, type DeliveryCreditVerdict } from './credit-check.js';
import { notedLines } from './noted-invoices.js';
import { termDueOn } from './order-batch.js';
import {
	columns,
	currency,
	Instant,
	PlainDate,
	query,
	SourceRowInvalid,
	type DatabaseContext,
	type SourcePage,
	type SqlRow
} from './polling.js';

export type OrderSourceContext = Pick<SyncCtx<'kingdee'>, 'query' | 'configuration' | 'request'>;
type LocalLine = Pick<Row<'order_lines'>, 'id' | 'product_name'>;
type SalesLine = {
	readonly entryId: string;
	readonly detailId: string;
	readonly itemId: string;
	readonly unit: string;
	readonly quantity: BigDecimal.BigDecimal;
	readonly lotNumber: string | null;
	readonly netAmount: BigDecimal.BigDecimal | null;
	readonly grossAmount: BigDecimal.BigDecimal | null;
	readonly costAmount?: BigDecimal.BigDecimal | null;
	readonly localLine: LocalLine;
	readonly upstream: {
		readonly kind?: 'delivery' | 'order';
		readonly fid: string;
		readonly entryId: string;
	} | null;
};
type OwnedSales = {
	readonly direction: Direction;
	readonly fid: string;
	readonly order: Id<'orders'>;
	readonly currency: string;
	readonly status: 'draft' | 'issued' | 'void';
	readonly reference: string;
	readonly lines: readonly SalesLine[];
};
type SalesDocument = {
	readonly fid: string;
	readonly reference: string;
	readonly issuedOn: FuselagePlainDate;
	readonly dueOn: FuselagePlainDate | null;
	/** A sales invoice's settlement method (number and name), which dates it due from delivery. */
	readonly terms: { readonly code: string; readonly name: string | null } | null;
	readonly currency: string;
	readonly status: 'draft' | 'issued' | 'void';
	readonly owner: OwnedSales;
	readonly lines: readonly SalesLine[];
	readonly total: BigDecimal.BigDecimal | null;
	/** True when the physical Kingdee document spans multiple orders (its lines are attributed per order). */
	readonly split?: boolean;
};
type DocumentIssue = { readonly document: string; readonly column: string };
type DocumentReview = {
	readonly held: Set<Id<'orders'>>;
	readonly issues: DocumentIssue[];
};
const invalid = (name: string, reason: string): never => {
	throw new SourceRowInvalid({ column: name, reason });
};
export const exactId = (row: SqlRow, name: string): string => {
	const value = row[name];
	if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
	if (typeof value === 'string' && /^\d+$/.test(value.trim()))
		return BigInt(value.trim()).toString();
	return invalid(name, 'Expected an exact nonnegative Kingdee identifier');
};
export const flag = (row: SqlRow, name: string) =>
	typeof row[name] === 'boolean' ? row[name] : exactId(row, name) !== '0';
export const text = (row: SqlRow, name: string) => {
	const value = columns(row).text(name).trim();
	return value || invalid(name, 'Kingdee text is empty');
};
export const nullableText = (row: SqlRow, name: string) =>
	columns(row).text(name, null)?.trim() || null;
export const checked = <A>(read: () => A) =>
	Effect.try({
		try: read,
		catch: (cause) =>
			cause instanceof SourceRowInvalid
				? cause
				: new SourceRowInvalid({ column: '$row', reason: String(cause) })
	});
export const isoCurrency = (row: SqlRow) =>
	currency(text(row, 'currency') === 'RMB' ? 'CNY' : text(row, 'currency'));
export const sourceDate = (row: SqlRow, name: string) => {
	const value = nullableText(row, name);
	return value === null || value.slice(0, 10) <= '1901-01-01'
		? null
		: PlainDate(value.slice(0, 10));
};
/** KIS leaves both approval columns NULL on an ordinary unapproved SO. */
const sourceChecker = (row: SqlRow) =>
	row['checker'] === null && sourceDate(row, 'checked_on') === null ? '0' : exactId(row, 'checker');

type OrderKey = {
	readonly type: 'int' | 'uniqueidentifier' | 'nvarchar(50)';
	readonly value: string;
};
/** Only the template supplies SQL and parameter types. Every data value travels separately. */
export type NativeProjection = { readonly sql: string; readonly keys?: readonly OrderKey[] };
const textId = (column: string) => `CONVERT(varchar(30),${column})`;
const padded = (column: string) => `RIGHT(REPLICATE('0',20)+CONVERT(varchar(20),${column}),20)`;
const ids = "(SELECT n.value('.', 'nvarchar(100)') FROM @ids.nodes('/ids/id') AS key_list(n))";
const nativeSql = Effect.fnUntraced(function* (
	ctx: DatabaseContext,
	statement: string,
	values: {
		readonly ids?: string;
		readonly branch?: string;
		readonly after?: string;
		readonly account?: string;
		readonly from?: string;
		readonly to?: string;
	} = {},
	keys: readonly OrderKey[] = []
) {
	return yield* query(ctx, {
		op: 'call',
		procedure: { schema: 'sys', name: 'sp_executesql' },
		arguments: {
			stmt: values.account ? requireReadAccount + '\n' + statement : statement,
			params:
				'@ids xml,@branch nvarchar(10),@after nvarchar(512),@from varchar(18),@to varchar(18)' +
				(values.account ? ',@read_account nvarchar(73)' : '') +
				keys.map((key, i) => `,@k${i} ${key.type}`).join(''),
			from: values.from ?? '0x0000000000000000',
			to: values.to ?? '0x0000000000000000',
			ids: values.ids ?? '<ids/>',
			branch: values.branch ?? '',
			after: values.after ?? '',
			...(values.account ? { read_account: values.account } : {}),
			...Object.fromEntries(keys.map((key, i) => [`k${i}`, key.value]))
		}
	});
});
/** Native SQL statements return at most one bounded key page, including the re-read lookahead. */
export const readNativeRows = Effect.fnUntraced(function* (
	ctx: DatabaseContext,
	source: NativeProjection,
	values: {
		readonly ids?: string;
		readonly branch?: string;
		readonly account?: string;
		readonly from?: string;
		readonly to?: string;
	} = {}
) {
	const rows: SqlRow[] = [];
	let after = '';
	for (;;) {
		const page = yield* nativeSql(
			ctx,
			`SELECT TOP 1000 * FROM (${source.sql}) AS source WHERE __key COLLATE Latin1_General_BIN2 > @after COLLATE Latin1_General_BIN2 ORDER BY __key COLLATE Latin1_General_BIN2`,
			{ ...values, after },
			source.keys
		);
		if (page.length > 1000)
			return yield* new SourceRowInvalid({
				column: '$result',
				reason: 'Kingdee exceeded the native page bound'
			});
		yield* checked(() => {
			let previous = after;
			for (const row of page) {
				const key = text(row, '__key');
				if (!/^[\x21-\x7e]{1,512}$/.test(key) || key <= previous)
					invalid('__key', 'Kingdee keys are not strictly increasing and unique');
				previous = key;
			}
		});
		const accepted = page.slice(0, 999);
		rows.push(...accepted);
		if (page.length < 1000) return rows;
		after = text(accepted[998] ?? {}, '__key');
	}
});
const batches = <A>(values: readonly A[]) =>
	Array.from({ length: Math.ceil(values.length / 200) }, (_, i) =>
		values.slice(i * 200, (i + 1) * 200)
	);
export const selectByIds = Effect.fnUntraced(function* (
	ctx: DatabaseContext,
	projection: NativeProjection | ((batch: readonly string[]) => NativeProjection),
	values: readonly string[],
	branch = '',
	account?: string
) {
	const rows = new Map<string, SqlRow>();
	for (const batch of batches([...new Set(values)])) {
		const source = yield* checked(() =>
			typeof projection === 'function' ? projection(batch) : projection
		);
		const xml = source.keys
			? '<ids/>'
			: yield* checked(
					() =>
						`<ids>${batch
							.map((value) => {
								if (!/^(?:[0-9]+|[0-9a-f-]{36})$/i.test(value))
									return invalid('$id', 'Expected a Kingdee integer or owned UUID');
								return `<id>${value}</id>`;
							})
							.join('')}</ids>`
				);
		const page = yield* readNativeRows(ctx, source, {
			ids: xml,
			branch,
			...(account === undefined ? {} : { account })
		});
		yield* checked(() => {
			for (const row of page) {
				const key = text(row, '__key');
				const prior = rows.get(key);
				// One physical record can be found through several input batches.
				if (prior && JSON.stringify(prior) !== JSON.stringify(row))
					invalid('__key', 'Kingdee returned conflicting observations for the same key');
				rows.set(key, row);
			}
		});
	}
	return [...rows.values()];
});

const ceilingSql = `SELECT database_guid,recovery_fork_guid,
CONVERT(varchar(33),SYSUTCDATETIME(),126)+'Z' AS observed_at,
CONVERT(varchar(18),MIN_ACTIVE_ROWVERSION(),1) AS upper
FROM sys.database_recovery_status WHERE database_id=DB_ID()`;

const orderLineProjection = (bill: Bill): NativeProjection => ({
	sql: `
SELECT ${padded('line.FDetailID')} AS __key,${textId('line.FInterID')} AS fid,
 ${textId('line.FDetailID')} AS detail_id,${textId('line.FEntryID')} AS entry_id,
 ${textId('line.FItemID')} AS item_id,unit.FName AS unit,
 CONVERT(varchar(100),line.FQty) AS quantity,
 CONVERT(varchar(100),ISNULL(line.FStockQty,0)) AS stock_qty,
 ISNULL(line.FMrpClosed,0) AS mrp_closed,
 CONVERT(varchar(100),line.${bill.price.exclusive}) AS unit_price,
 CONVERT(varchar(100),line.${bill.price.inclusive}) AS unit_price_inclusive,
 CONVERT(varchar(100),line.${bill.price.rate}) AS tax_rate,CONVERT(varchar(100),line.FAmount) AS net_amount,
 CONVERT(varchar(100),line.${bill.price.tax}) AS tax_amount,CONVERT(varchar(100),line.FAllAmount) AS gross_amount,
 CONVERT(varchar(10),line.FDate,23) AS delivery_on,
 ${textId(`line.${bill.notes.packaging}`)} AS packaging${bill.notes.purchaseOrder === null ? '' : `,line.${bill.notes.purchaseOrder} AS purchase_order_no`}
FROM dbo.${bill.order}Entry line LEFT JOIN dbo.t_Item unit ON unit.FItemID=line.FUnitID AND unit.FItemClassID=7
WHERE line.FBrNO=@branch AND line.FInterID IN ${ids}`
});
const deliveryLineProjection = (cost: boolean): NativeProjection => ({
	sql: `
SELECT ${padded('line.FInterID')}+':'+${padded('line.FEntryID')} AS __key,
 ${textId('line.FInterID')} AS fid,${textId('line.FEntryID')} AS entry_id,
 ${textId('line.FSourceTranType')} AS source_type,${textId('line.FSourceInterId')} AS source_fid,
 ${textId('line.FSourceEntryID')} AS source_entry,${textId('line.FItemID')} AS item_id,unit.FName AS unit,
 CONVERT(varchar(100),line.FQty) AS quantity,line.FBatchNo AS lot
 ${cost ? ',CONVERT(varchar(100),line.FAmount) AS cost_amount' : ''}
FROM dbo.ICStockBillEntry line LEFT JOIN dbo.t_Item unit ON unit.FItemID=line.FUnitID AND unit.FItemClassID=7
WHERE line.FInterID IN ${ids}`
});
export const testDeliveryCosts = (ctx: DatabaseContext, account: string) =>
	readNativeRows(ctx, deliveryLineProjection(true), { account });
/** A source column of an invoice line: a hand-entered sales line's is the one its note leads to. */
const billedSource = (bill: Bill, native: string, noted: string) =>
	textId(bill.direction === 'sales' ? `COALESCE(noted.${noted},line.${native})` : `line.${native}`);
const invoiceLineProjection = (bill: Bill): NativeProjection => ({
	sql: `
SELECT ${padded('line.FDetailID')} AS __key,${textId('line.FInterID')} AS fid,
 ${textId('line.FDetailID')} AS detail_id,${textId('line.FEntryID')} AS entry_id,
 ${billedSource(bill, 'FSourceTranType', 'source_type')} AS source_type,${billedSource(bill, 'FSourceInterId', 'source_fid')} AS source_fid,
 ${billedSource(bill, 'FSourceEntryID', 'source_entry')} AS source_entry,${textId('line.FItemID')} AS item_id,unit.FName AS unit,
 CONVERT(varchar(100),line.FQty) AS quantity,CONVERT(varchar(100),line.FAmount) AS net_amount,
 CONVERT(varchar(100),CASE WHEN head.FTranType=${bill.ordinaryInvoice} THEN line.FAmount ELSE ${bill.invoiceGross} END) AS gross_amount
FROM dbo.${bill.invoice}Entry line LEFT JOIN dbo.${bill.invoice} head ON head.FInterID=line.FInterID LEFT JOIN dbo.t_Item unit ON unit.FItemID=line.FUnitID AND unit.FItemClassID=7
 ${bill.direction === 'sales' ? `LEFT JOIN (${notedLines}) noted ON noted.fid=line.FInterID AND noted.entry=line.FEntryID` : ''}
WHERE line.FInterID IN ${ids}`
});
/** The document types a red document names when it reverses one: a return its delivery, a credit note its invoice. */
const reversible = (bill: Bill, kind: 'delivery' | 'invoice'): readonly string[] =>
	kind === 'delivery' ? [String(bill.movement)] : bill.invoiceTypes;
const documentIds = (bill: Bill, kind: 'delivery' | 'invoice', directFromOrder = false) => {
	const lines = kind === 'delivery' ? 'ICStockBillEntry' : `${bill.invoice}Entry`;
	const source = kind === 'delivery' || directFromOrder ? bill.type : bill.movement;
	return `
SELECT DISTINCT line.FInterID AS fid
FROM dbo.${lines} line
WHERE line.FSourceTranType=${source} AND line.FSourceInterId IN ${ids}
UNION
SELECT red.FInterID AS fid
FROM dbo.${lines} red
JOIN dbo.${lines} original ON original.FInterID=red.FSourceInterId
 AND original.FEntryID=red.FSourceEntryID
${kind === 'delivery' ? `JOIN dbo.ICStockBill moved ON moved.FInterID=red.FInterID AND moved.FTranType=${bill.movement}` : ''}
WHERE red.FSourceTranType IN (${reversible(bill, kind).join(',')}) AND original.FSourceTranType=${source} AND original.FSourceInterId IN ${ids}${
		bill.direction === 'sales' && directFromOrder
			? `
UNION
SELECT noted.fid FROM (${notedLines}) noted WHERE noted.order_fid IN ${ids}`
			: ''
	}`;
};
const documentHeaderProjection = (
	bill: Bill,
	kind: 'delivery' | 'invoice',
	directFromOrder = false
): NativeProjection => ({
	sql: `/* kingdee-document-headers */
SELECT ${padded('candidate.fid')} AS __key,${textId('candidate.fid')} AS fid,
 ${textId('head.FInterID')} AS header_id,head.FBillNo AS reference,
 ${textId('head.FTranType')} AS type,CONVERT(varchar(10),head.FDate,23) AS date,
 CONVERT(varchar(10),head.FCheckDate,23) AS checked_on,head.FCancellation AS cancelled,head.FROB AS rob
 ${kind === 'invoice' ? `,cur.FNumber AS currency,CONVERT(varchar(10),${bill.dueOn},23) AS due_on` : ''}
 ${kind === 'invoice' && bill.invoiceTerms ? ',settle.FNumber AS settlement_code,settle.FName AS settlement_name' : ''}
FROM (${documentIds(bill, kind, directFromOrder)}) candidate
 LEFT JOIN dbo.${kind === 'delivery' ? 'ICStockBill' : bill.invoice} head ON head.FInterID=candidate.fid
 ${kind === 'invoice' ? 'LEFT JOIN dbo.t_Currency cur ON cur.FCurrencyID=head.FCurrencyID' : ''}
 ${
		kind === 'invoice'
			? `LEFT JOIN ${paymentPlans(bill.settlement.rp)} plan_dates ON plan_dates.FInterID=head.FInterID
 ${
		bill.direction === 'sales'
			? `LEFT JOIN (
 SELECT FInvoiceID,MIN(${validDate('FRPDate')}) AS due_on FROM dbo.t_RP_Contact
 WHERE FRP=1 AND FType=3 GROUP BY FInvoiceID
 ) ar_contact ON ar_contact.FInvoiceID=head.FInterID
 LEFT JOIN dbo.t_Settle settle ON settle.FItemID=head.FSettleID`
			: `LEFT JOIN (
 SELECT ve.FInterID, MIN(CASE WHEN po.FSettleID<>0 THEN po.FSettleID END) AS settle_id
 FROM dbo.ICPurchaseEntry ve
 JOIN dbo.ICStockBillEntry oe ON ve.FSourceTranType=1 AND oe.FInterID=ve.FSourceInterID
 AND oe.FEntryID=ve.FSourceEntryID AND oe.FSourceTranType=71
 JOIN dbo.POOrder po ON po.FInterID=oe.FSourceInterID
 GROUP BY ve.FInterID
 ) po_terms ON po_terms.FInterID=head.FInterID
 LEFT JOIN dbo.t_Settle settle ON settle.FItemID=po_terms.settle_id`
 }`
			: ''
 }`
});

/** Families are discovered from an owned UUID first; a bill number alone never establishes ownership. */
const familyColumns = (bill: Bill) => `${textId('head.FInterID')} AS fid,head.FBrNo AS branch,
 CONVERT(varchar(36),head.${bill.correlation}) AS uuid,head.FBillNo AS reference,cur.FNumber AS currency,
 head.FVersionNo AS version,head.FCancellation AS cancelled,head.FChangeMark AS archive,
 CASE WHEN head.FClosed<>0 OR head.FStatus=3 THEN 1 ELSE 0 END AS closed,
 ${textId('head.FCheckerID')} AS checker,CONVERT(varchar(10),head.FCheckDate,23) AS checked_on,
 CONVERT(varchar(10),head.FChangeDate,23) AS amended_on,
 biller_u.FName AS biller_name,checker_u.FName AS checker_name,
 ${textId('head.FEmpID')} AS employee_id,${textId('head.FDeptID')} AS department_id,${textId(`head.${bill.party}`)} AS party_id,party.FName AS party_name,
 CONVERT(varchar(10),head.FDate,23) AS ordered_on,settlement.FNumber AS settlement,
 CONVERT(varchar(100),CAST(head.FExchangeRate AS decimal(28,10))) AS exchange_rate,
 CASE WHEN EXISTS(SELECT 1 FROM dbo.${bill.order}Entry priced WHERE priced.FBrNO=head.FBrNo AND priced.FInterID=head.FInterID AND priced.${bill.price.inclusive}<>ROUND(priced.${bill.price.inclusive},4)) THEN 0 ELSE 1 END AS tax_inclusive,
 (SELECT CONVERT(varchar(10),MAX(due.FDate),23) FROM dbo.${bill.order}Entry due WHERE due.FBrNO=head.FBrNo AND due.FInterID=head.FInterID) AS delivery_on,
 ${bill.notes.customerOrder === null ? 'NULL' : `NULLIF(head.${bill.notes.customerOrder},'${NO_CUSTOMER_PO}')`} AS customer_po_no,
 CONVERT(varchar(18),CONVERT(binary(8),head.FOperDate),1) AS rowversion
FROM dbo.${bill.order} head
 LEFT JOIN dbo.t_Currency cur ON cur.FCurrencyID=head.FCurrencyID
 LEFT JOIN dbo.${bill.parties} party ON party.FItemID=head.${bill.party}
 LEFT JOIN dbo.t_Settle settlement ON settlement.FItemID=head.FSettleID
 LEFT JOIN dbo.t_User biller_u ON biller_u.FUserID=head.FBillerID
 LEFT JOIN dbo.t_User checker_u ON checker_u.FUserID=head.FCheckerID`;
/** Keep both indexed columns native. KIS stores SO UUIDs as GUIDs and PO correlations as text. */
export const familyProjection =
	(bill: Bill) =>
	(batch: readonly string[]): NativeProjection => {
		const native: string[] = [];
		const fallback: string[] = [];
		const keys = batch.map((value, i): OrderKey => {
			if (/^[1-9]\d{0,9}$/.test(value) && Number(value) <= 2147483647) {
				fallback.push(`@k${i}`);
				return { type: 'int', value };
			}
			if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))
				return invalid('$id', 'Expected a Kingdee UUID or a positive SQL integer');
			native.push(`@k${i}`);
			return { type: bill.direction === 'sales' ? 'uniqueidentifier' : 'nvarchar(50)', value };
		});
		const filters = [];
		if (native.length) filters.push(`anchor.${bill.correlation} IN (${native.join(',')})`);
		if (fallback.length) filters.push(`anchor.FInterID IN (${fallback.join(',')})`);
		return {
			keys,
			sql: `/* kingdee-${bill.name}-orders */
SELECT ${padded('head.FInterID')} AS __key,${familyColumns(bill)}
WHERE head.FBrNo=@branch AND EXISTS (
 SELECT 1 FROM dbo.${bill.order} anchor WHERE anchor.FBrNo=head.FBrNo AND anchor.FBillNo=head.FBillNo
 AND (${filters.join(' OR ')}))`
		};
	};
/** One owned order's bill family: its live header, every archived version, and their lines. */
type SourceFamily = {
	readonly reference: string;
	readonly headers: readonly SqlRow[];
	readonly live: SqlRow;
	readonly lines: readonly SqlRow[];
};
/** An owned order Kingdee holds in a way no read can take. */
export type BrokenOrder = {
	readonly order: Id<'orders'>;
	readonly reference: string;
	readonly column: string;
	readonly reason: string;
};
/** The owned orders as Kingdee holds them, and those it holds in a way no read can take: one never stops the others. */
export const readSourceOrderFamilies = Effect.fnUntraced(function* (
	bill: Bill,
	owned: readonly { readonly order: Id<'orders'>; readonly uuid: string }[],
	ctx: DatabaseContext & { readonly configuration: { readonly branchNo: string } }
) {
	const none = { orders: [], broken: [] };
	const anchors = new Map<string, Id<'orders'>>();
	for (const owner of owned) {
		const uuid = owner.uuid.toLowerCase();
		const prior = anchors.get(uuid);
		if (prior && prior !== owner.order)
			return yield* new SourceRowInvalid({
				column: 'FUUID',
				reason: 'An owned source UUID belongs to multiple local orders'
			});
		anchors.set(uuid, owner.order);
	}
	const queryIds = [...anchors.keys()].flatMap((uuid) => {
		const id = queryIdForOrderUuid(uuid, bill.direction);
		return id === null ? [] : [id];
	});
	if (queryIds.length === 0) return none;
	const headers = yield* selectByIds(
		ctx,
		familyProjection(bill),
		queryIds,
		ctx.configuration.branchNo
	);
	if (headers.length === 0) return none;
	const headerFids = yield* checked(() => headers.map((row) => exactId(row, 'fid')));
	const lines = yield* selectByIds(
		ctx,
		orderLineProjection(bill),
		headerFids,
		ctx.configuration.branchNo
	);
	const verified = yield* selectByIds(
		ctx,
		familyProjection(bill),
		queryIds,
		ctx.configuration.branchNo
	);
	const stamp = (header: SqlRow) =>
		JSON.stringify(
			['fid', 'rowversion', 'version', 'archive', 'cancelled', 'checker', 'checked_on'].map(
				(name) => header[name] ?? null
			)
		);
	const after = new Set(verified.map(stamp));
	const coherent =
		headers.length === verified.length && headers.every((header) => after.has(stamp(header)));
	if (!coherent)
		return yield* new FacilityFailure({
			kind: 'upstream',
			message: `The Kingdee ${bill.label} family changed while its complete lines were being read; retry the observation`
		});
	return yield* checked(() => {
		// a header names its order by its UUID; an archived version without one, by the bill number it shares with it
		const named = headers.map((header) => {
			if (text(header, 'branch') !== ctx.configuration.branchNo)
				invalid('FBrNo', 'Kingdee returned a version from another branch');
			const uuid = nullableText(header, 'uuid')?.toLowerCase();
			return (
				(uuid ? anchors.get(uuid) : undefined) ??
				anchors.get(fallbackOrderUuid(bill.direction, exactId(header, 'fid')))
			);
		});
		const byReference = new Map<string, Set<Id<'orders'>>>();
		for (const [index, header] of headers.entries()) {
			const order = named[index];
			const reference = text(header, 'reference');
			if (order) byReference.set(reference, (byReference.get(reference) ?? new Set()).add(order));
		}
		const families = new Map<Id<'orders'>, SqlRow[]>();
		for (const [index, header] of headers.entries()) {
			const sharing = byReference.get(text(header, 'reference'));
			const order = named[index] ?? (sharing?.size === 1 ? [...sharing][0] : undefined);
			if (order) families.set(order, [...(families.get(order) ?? []), header]);
		}
		const orders: {
			readonly order: Id<'orders'>;
			readonly reference: string;
			readonly source: KingdeeOrder;
		}[] = [];
		const broken: BrokenOrder[] = [];
		for (const [order, family] of families) {
			const live = family.filter((header) => !flag(header, 'archive'));
			const reference = text(live[0] ?? family[0] ?? {}, 'reference');
			try {
				const current = live[0];
				if (live.length !== 1 || !current)
					return invalid(
						'FChangeMark',
						`An owned Kingdee family must identify exactly one live ${bill.label}`
					);
				const versions = new Set<string>();
				for (const header of family) {
					const version = text(header, 'version');
					if (!/^\d{3}$/.test(version) || versions.has(version))
						invalid('FVersionNo', `Kingdee ${bill.label} versions are missing or ambiguous`);
					versions.add(version);
				}
				const source = kingdeeOrder(
					{
						reference,
						headers: family,
						live: current,
						lines: lines.filter((line) =>
							family.some((header) => exactId(header, 'fid') === exactId(line, 'fid'))
						)
					},
					bill.direction
				);
				orders.push({ order, reference, source });
			} catch (cause) {
				if (!(cause instanceof SourceRowInvalid)) throw cause;
				broken.push({ order, reference, column: cause.column, reason: cause.reason });
			}
		}
		return { orders, broken };
	});
});
const sourceStatus = (header: SqlRow): 'draft' | 'issued' | 'void' =>
	flag(header, 'cancelled') && !flag(header, 'archive')
		? 'void'
		: sourceChecker(header) !== '0' && sourceDate(header, 'checked_on') !== null
			? 'issued'
			: 'draft';
const uniqueEntries = (lines: readonly SqlRow[]) => {
	const entries = lines.map((line) => exactId(line, 'entry_id'));
	if (new Set(entries).size !== entries.length)
		invalid('FEntryID', 'Kingdee order entry identities are ambiguous');
	return lines;
};
/** What Kingdee holds for one owned order: its live header and lines. */
export const kingdeeOrder = (family: SourceFamily, direction: Direction = 'sales') => {
	const header = family.live;
	const fid = exactId(header, 'fid');
	return {
		fid,
		uuid: nullableText(header, 'uuid')?.toLowerCase() ?? fallbackOrderUuid(direction, fid),
		reference: family.reference,
		version: text(header, 'version'),
		status: sourceStatus(header),
		closed: header['closed'] != null && flag(header, 'closed'),
		checked_on: sourceDate(header, 'checked_on'),
		biller: nullableText(header, 'biller_name'),
		checker: nullableText(header, 'checker_name'),
		amended_on: sourceDate(header, 'amended_on'),
		exchange_rate: columns(header).decimalText('exchange_rate'),
		// Kingdee's clerks enter the price with its tax: without it only where that price is the one it computed
		tax_inclusive: flag(header, 'tax_inclusive'),
		currency: isoCurrency(header),
		party: exactId(header, 'party_id'),
		employee: header['employee_id'] == null ? null : exactId(header, 'employee_id'),
		department: header['department_id'] == null ? null : exactId(header, 'department_id'),
		payment_terms: text(header, 'settlement'),
		ordered_on: PlainDate(text(header, 'ordered_on')),
		customer_po_no: nullableText(header, 'customer_po_no'),
		/** The delivery date its lines share, if they share one. */
		delivery_on: header['delivery_on'] == null ? null : sourceDate(header, 'delivery_on'),
		lines: uniqueEntries(family.lines.filter((line) => exactId(line, 'fid') === fid))
			.map((line) => {
				const r = columns(line);
				return {
					entry: exactId(line, 'entry_id'),
					detail: exactId(line, 'detail_id'),
					item: exactId(line, 'item_id'),
					unit: text(line, 'unit'),
					quantity: r.decimalText('quantity'),
					shipped_quantity: r.decimalText('stock_qty', '0'),
					line_closed: line['mrp_closed'] != null && flag(line, 'mrp_closed'),
					exclusive: r.decimalText('unit_price'),
					inclusive: r.decimalText('unit_price_inclusive'),
					tax_rate: r.decimalText('tax_rate'),
					net: r.decimalText('net_amount'),
					tax: r.decimalText('tax_amount'),
					total: r.decimalText('gross_amount'),
					delivery_on: sourceDate(line, 'delivery_on'),
					// KIS writes 0 where the line names none
					packaging:
						line['packaging'] == null || !flag(line, 'packaging')
							? null
							: exactId(line, 'packaging'),
					purchase_order_no: nullableText(line, 'purchase_order_no')
				};
			})
			.sort((a, b) => Number(a.entry) - Number(b.entry))
	};
};
export type KingdeeOrder = ReturnType<typeof kingdeeOrder>;
/**
 * Pairs each Kingdee entry with its order line: by the line's `source_entry_id`, else (a line the writer sent but no read
 * has bound yet) by what it is. A line takes the first free entry of its product and quantity, and then, since its
 * quantity may have changed here since, the first free one of its product; lines go in id order, as the writer allocated
 * their entries. The place in the list alone never pairs: a line added or deleted since would shift every other one.
 */
export function pairLines<
	L extends {
		readonly id: string;
		readonly source_entry_id: string | null;
		readonly product_code: string;
		readonly quantity: string;
	}
>(
	local: readonly L[],
	kingdee: readonly Pick<KingdeeOrder['lines'][number], 'entry' | 'item' | 'quantity'>[]
) {
	const pairs = new Map<string, L>();
	for (const line of local)
		if (line.source_entry_id && kingdee.some((entry) => entry.entry === line.source_entry_id))
			pairs.set(line.source_entry_id, line);
	type Entry = (typeof kingdee)[number];
	const sameQuantity = (line: L, entry: Entry) =>
		BigDecimal.equals(
			BigDecimal.fromStringUnsafe(line.quantity),
			BigDecimal.fromStringUnsafe(entry.quantity)
		);
	const unbound = local
		.filter((line) => !line.source_entry_id)
		.sort((a, b) => a.id.localeCompare(b.id));
	for (const alike of [sameQuantity, () => true])
		for (const line of unbound) {
			if ([...pairs.values()].includes(line)) continue;
			const entry = kingdee.find(
				(candidate) =>
					!pairs.has(candidate.entry) &&
					candidate.item === line.product_code &&
					alike(line, candidate)
			);
			if (entry) pairs.set(entry.entry, line);
		}
	return pairs;
}
/** `values` in lists of at most 1,000: one read's page of them. Every local read by a list of keys takes them this way. */
export const inChunks = <A>(values: readonly A[]) =>
	Array.from({ length: Math.ceil(values.length / 1000) }, (_, i) =>
		values.slice(i * 1000, (i + 1) * 1000)
	);
const ownedFields = [
	'direction',
	'write_target',
	'source_order_key',
	'owner',
	'kingdee',
	'currency',
	'tax_inclusive',
	'trade',
	'estimated_delivery_date',
	'updated_at',
	'line_count',
	'revision'
] as const;
/** A confirmed order written to Kingdee, with its anchor: the UUID its Kingdee order carries (`sourceOrderUuid`). */
export type OwnedOrder = Omit<
	Pick<Row<'orders'>, 'id' | (typeof ownedFields)[number]>,
	'write_target' | 'source_order_key'
> & {
	readonly write_target: NonNullable<Row<'orders'>['write_target']>;
	readonly source_order_key: string;
	readonly party: Pick<Row<'parties'>, 'external_code'> | null;
	readonly uuid: string;
	/** An edit here that Kingdee has not taken yet. */
	readonly unsent: boolean;
	/** Kingdee refused the last edit here for good: its own terms return. */
	readonly refused: boolean;
	/** An approval holds the order: no sync may write it until it is decided. */
	readonly held: boolean;
};
/**
 * The ledger's owned orders (confirmed, written to Kingdee, of `directions`) that `where` names, a keyset batch at a time
 * so no ledger is too large; with `uuids`, only those anchored on one of them.
 */
export const readOwned = Effect.fnUntraced(function* (
	ctx: Pick<OrderSourceContext, 'query'>,
	instance: Id<'sys_integration'>,
	directions: readonly Direction[],
	where: Where<'orders'>,
	uuids?: ReadonlySet<string>
) {
	const owned: OwnedOrder[] = [];
	yield* ctx.query(
		{
			orders: {
				where: {
					...where,
					ledger: { eq: instance },
					direction: { in: [...directions] },
					linked: { eq: true },
					write_target: { is_null: false },
					source_order_key: { is_null: false }
				},
				fields: ownedFields,
				party: { fields: ['external_code'] },
				limit: 1000
			}
		},
		function* (batch) {
			for (const order of batch) {
				if (!order.write_target || !order.source_order_key) continue;
				const uuid = yield* sourceOrderUuid(order.id, order.source_order_key);
				if (!uuids || uuids.has(uuid))
					owned.push({
						...order,
						write_target: order.write_target,
						source_order_key: order.source_order_key,
						uuid,
						unsent: order.$sync?.kingdee?.status === 'pending',
						refused: order.$sync?.kingdee?.status === 'failed',
						held: order.$approval !== undefined
					});
			}
		}
	);
	return owned;
});
/**
 * The owned orders anchored on `uuids` beyond those `found` holds: an imported order by the key its UUID makes, any
 * other (whose anchor is a digest of the order) by one sweep of the ledger's owned orders, run only while a UUID
 * remains unresolved.
 */
export const ownedByUuid = Effect.fnUntraced(function* (
	ctx: Pick<OrderSourceContext, 'query' | 'configuration'>,
	instance: Id<'sys_integration'>,
	directions: readonly Direction[],
	uuids: readonly string[],
	found: readonly OwnedOrder[]
) {
	const known = new Set(found.map((order) => order.uuid));
	const target = kingdeeWriteTarget(ctx.configuration);
	const wanted = [...new Set(uuids)].filter((uuid) => !known.has(uuid));
	const imported =
		target && wanted.length > 0
			? yield* readOwned(ctx, instance, directions, {
					or: inChunks(wanted).map((chunk) => ({
						source_order_key: {
							in: chunk.map((uuid) => importedOrderKey(target.account, target.branch, uuid))
						}
					}))
				})
			: [];
	for (const order of imported) known.add(order.uuid);
	const unresolved = new Set(wanted.filter((uuid) => !known.has(uuid)));
	return [
		...imported,
		...(unresolved.size > 0 ? yield* readOwned(ctx, instance, directions, {}, unresolved) : [])
	];
});
/** `orders` once each, by id. */
export const distinctOrders = <O extends { readonly id: Id<'orders'> }>(orders: readonly O[]) => [
	...new Map(orders.map((order) => [order.id, order])).values()
];
/** Each owned order's live Kingdee order, its entries paired with the order's lines; `broken` as the families answer it. */
export const readOwnedSales = Effect.fnUntraced(function* (
	bill: Bill,
	owned: readonly {
		readonly order: Id<'orders'>;
		readonly uuid: string;
		readonly currency: string;
		readonly lines: readonly Pick<
			Row<'order_lines'>,
			'id' | 'source_entry_id' | 'product_code' | 'product_name' | 'quantity'
		>[];
	}[],
	ctx: DatabaseContext & { readonly configuration: { readonly branchNo: string } }
) {
	const { orders, broken } = yield* readSourceOrderFamilies(bill, owned, ctx);
	return {
		broken,
		orders: orders.flatMap(({ order: id, source }): OwnedSales[] => {
			const order = owned.find((row) => row.order === id);
			if (!order) return [];
			const pairs = pairLines(order.lines, source.lines);
			return [
				{
					direction: bill.direction,
					fid: source.fid,
					order: order.order,
					currency: order.currency,
					status: source.status,
					reference: source.reference,
					lines: source.lines.flatMap((entry): SalesLine[] => {
						const line = pairs.get(entry.entry);
						return line
							? [
									{
										entryId: entry.entry,
										detailId: entry.detail,
										itemId: entry.item,
										unit: entry.unit,
										quantity: BigDecimal.fromStringUnsafe(entry.quantity),
										lotNumber: null,
										netAmount: null,
										grossAmount: null,
										localLine: line,
										upstream: null
									}
								]
							: [];
					})
				}
			];
		})
	};
});
/** An order already holding a document: its issued transaction names the document. */
type Pin = { readonly kind: string; readonly fid: string; readonly order: Id<'orders'> };
export const readSalesDocuments = Effect.fnUntraced(function* (
	bill: Bill,
	orders: readonly OwnedSales[],
	ctx: DatabaseContext,
	kind: 'delivery' | 'invoice',
	deliveries: readonly SalesDocument[] = [],
	/** The orders already holding the documents read, by their FInterIDs. */
	pinsOf: (
		kind: 'delivery' | 'invoice',
		fids: readonly string[]
	) => Effect.Effect<readonly Pin[], ReadFailed> = () => Effect.succeed([]),
	costAccount?: string,
	review?: DocumentReview,
	includeDraftDeliveries = false
) {
	const includeDrafts = kind === 'delivery' && includeDraftDeliveries;
	const lineProjection =
		kind === 'delivery'
			? deliveryLineProjection(costAccount !== undefined)
			: invoiceLineProjection(bill);
	const sourceType = kind === 'delivery' ? bill.type : bill.movement;
	const movement = String(bill.movement);
	const reverses = new Set(reversible(bill, kind));
	const headers =
		kind === 'delivery'
			? yield* selectByIds(
					ctx,
					documentHeaderProjection(bill, 'delivery'),
					orders.map((order) => order.fid)
				)
			: yield* Effect.gen(function* () {
					const byDelivery = deliveries.length
						? yield* selectByIds(
								ctx,
								documentHeaderProjection(bill, 'invoice', false),
								deliveries.map((delivery) => delivery.fid)
							)
						: [];
					const byOrder = orders.length
						? yield* selectByIds(
								ctx,
								documentHeaderProjection(bill, 'invoice', true),
								orders.map((order) => order.fid)
							)
						: [];
					const merged = new Map<string, SqlRow>();
					for (const row of [...byDelivery, ...byOrder]) {
						const key = yield* checked(() => exactId(row, 'fid'));
						if (!merged.has(key)) merged.set(key, row);
					}
					return [...merged.values()];
				});
	const pendingIds = yield* checked(() => {
		if (
			headers.some(
				(header) =>
					header.header_id === null || exactId(header, 'header_id') !== exactId(header, 'fid')
			)
		)
			return invalid(
				'FInterID',
				'A discovered Kingdee document is missing its header; retry the observation'
			);
		return includeDrafts
			? []
			: headers
					.filter((header) => sourceDate(header, 'checked_on') === null)
					.map((header) => exactId(header, 'fid'));
	});
	const pending = new Set(pendingIds);
	// Read all lines of issued documents, including lines that did not match discovery.
	const issuedFids = yield* checked(() =>
		headers.map((header) => exactId(header, 'fid')).filter((fid) => !pending.has(fid))
	);
	const entries = yield* selectByIds(ctx, lineProjection, issuedFids, '', costAccount);
	const retained = yield* pinsOf(
		kind,
		yield* checked(() => headers.map((header) => exactId(header, 'fid')))
	);
	const documents = yield* checked(() => {
		const resolvedByFid = new Map<string, SalesDocument[]>();
		const allDocuments: SalesDocument[] = [];
		const byFid = new Map<string, SalesDocument[]>();
		for (const delivery of deliveries) {
			const list = byFid.get(delivery.fid) ?? [];
			list.push(delivery);
			byFid.set(delivery.fid, list);
		}
		const rowsByFid = Map.groupBy(entries, (entry) => exactId(entry, 'fid'));
		const pins = new Map<string, Set<Id<'orders'>>>();
		for (const pin of retained) {
			if (pin.kind !== kind) continue;
			const set = pins.get(pin.fid) ?? new Set<Id<'orders'>>();
			set.add(pin.order);
			pins.set(pin.fid, set);
		}
		const byOrderFid = new Map<string, OwnedSales[]>();
		const touchedOrders = new Set<Id<'orders'>>();
		for (const order of orders) {
			touchedOrders.add(order.order);
			const list = byOrderFid.get(order.fid) ?? [];
			list.push(order);
			byOrderFid.set(order.fid, list);
		}
		const related = new Map<string, Set<Id<'orders'>>>();
		const issue = (fid: string, column: string, affected: ReadonlySet<Id<'orders'>>) => {
			if (!review || !affected.size) return false;
			for (const order of affected) review.held.add(order);
			review.issues.push({ document: `${kind} ${fid}`, column });
			return true;
		};
		for (const fid of pending) {
			const pinned = pins.get(fid);
			if (pinned?.size) issue(fid, 'FCheckDate', pinned);
		}
		const issued = headers.filter((header) => !pending.has(exactId(header, 'fid')));
		// A reversal can refer to its original document regardless of their physical ID order.
		issued.sort((a, b) => Number(b['rob']) - Number(a['rob']));
		for (const header of issued) {
			const fid = exactId(header, 'fid');
			const rows = rowsByFid.get(fid) ?? [];
			const pinned = pins.get(fid);
			const affected = new Set<Id<'orders'>>();
			if (pinned) for (const o of pinned) affected.add(o);
			if (review) {
				for (const entry of rows) {
					const sourceType = String(entry['source_type']);
					const sourceFid = String(entry['source_fid']);
					if (sourceType === String(bill.type))
						for (const order of byOrderFid.get(sourceFid) ?? []) affected.add(order.order);
					if (reverses.has(sourceType)) {
						for (const parent of resolvedByFid.get(sourceFid) ?? [])
							affected.add(parent.owner.order);
						for (const order of related.get(sourceFid) ?? []) affected.add(order);
					} else if (sourceType === movement)
						for (const parent of byFid.get(sourceFid) ?? []) affected.add(parent.owner.order);
				}
				related.set(fid, affected);
			}
			try {
				const rob = String(header['rob']);
				if (rob !== '1' && rob !== '-1')
					return invalid('FROB', 'Owned documents must be blue or red');
				const red = rob === '-1';
				const type = exactId(header, 'type');
				if (
					kind === 'delivery'
						? type !== movement
						: !bill.invoiceTypes.some((known) => known === type)
				)
					return invalid(
						'FTranType',
						'This source document type has no verified transaction mapping'
					);
				if (!rows.length) return invalid('FInterID', 'Owned source document has no lines');
				const signed = (value: BigDecimal.BigDecimal) =>
					red ? BigDecimal.negate(BigDecimal.abs(value)) : value;
				const groups = new Map<Id<'orders'>, { owner: OwnedSales; lines: SalesLine[] }>();
				let hasForeign = false;
				for (const entry of rows) {
					const lineType = exactId(entry, 'source_type');
					const sourceFid = exactId(entry, 'source_fid');
					if (lineType === '0' || sourceFid === '0') {
						// Unlinked / orphan line on a mixed document: keep the owned order's lines and mark the document split.
						hasForeign = true;
						continue;
					}
					const reversal = red && reverses.has(lineType);
					const directOrderInvoice = kind === 'invoice' && lineType === String(bill.type);
					if (lineType !== String(sourceType) && !reversal && !directOrderInvoice)
						return invalid(
							'FSourceTranType',
							'Owned document contains a line without verified order lineage'
						);
					const sourceEntry = exactId(entry, 'source_entry');
					const direct = (kind === 'delivery' && !reversal) || directOrderInvoice;
					let order: OwnedSales | undefined;
					let source: SalesLine | undefined;
					if (direct) {
						const orderPool = byOrderFid.get(sourceFid);
						if (!orderPool || orderPool.length === 0) {
							// Valid Kingdee order line belonging to an external or out-of-batch order on a consolidated document.
							hasForeign = true;
							continue;
						}
						const itemId = exactId(entry, 'item_id');
						const matchingOrders = orderPool.filter((candidate) =>
							candidate.lines.some((line) => line.entryId === sourceEntry && line.itemId === itemId)
						);
						const pinnedMatches =
							pinned && matchingOrders.length > 1
								? matchingOrders.filter((candidate) => pinned.has(candidate.order))
								: matchingOrders;
						if (pinnedMatches.length !== 1)
							return invalid(
								'FSourceInterId',
								'This source document has no unique owned order; retain the existing evidence and reconcile it explicitly'
							);
						order = pinnedMatches[0];
						const matches = order?.lines.filter((line) => line.entryId === sourceEntry) ?? [];
						source = matches.length === 1 ? matches[0] : undefined;
					} else {
						const parentPool = (reversal ? resolvedByFid : byFid).get(sourceFid);
						if (!parentPool || parentPool.length === 0) {
							// Valid Kingdee delivery line belonging to an external or out-of-batch order on a consolidated invoice/return.
							hasForeign = true;
							continue;
						}
						const parentMatches = parentPool.flatMap((parent) =>
							parent.lines
								.filter((line) => line.entryId === sourceEntry)
								.map((line) => ({ parent, line }))
						);
						if (parentMatches.length === 0) {
							// Parent delivery itself is a consolidated delivery whose other lines belong to an external/out-of-batch order.
							if (parentPool.some((parent) => parent.split)) {
								hasForeign = true;
								continue;
							}
							return invalid('FSourceEntryID', 'Document line has no unique owned source line');
						}
						if (parentMatches.length !== 1)
							return invalid('FSourceEntryID', 'Document line has no unique owned source line');
						order = parentMatches[0]?.parent.owner;
						source = parentMatches[0]?.line;
					}
					if (!order || !source)
						return invalid('FSourceEntryID', 'Document line has no unique owned source line');
					const r = columns(entry);
					const quantity = r.decimal('quantity');
					if (
						exactId(entry, 'item_id') !== source.itemId ||
						text(entry, 'unit') !== source.unit ||
						BigDecimal.isZero(quantity) ||
						(!red && BigDecimal.isNegative(quantity)) ||
						(reversal &&
							(!BigDecimal.isPositive(source.quantity) ||
								BigDecimal.isGreaterThan(BigDecimal.abs(quantity), source.quantity))) ||
						!BigDecimal.equals(
							BigDecimal.scale(BigDecimal.round(quantity, { scale: 3 }), 3),
							quantity
						)
					)
						return invalid(
							'ICStockBillEntry',
							'Source line item, unit or quantity is inconsistent with its order line'
						);
					if (
						kind === 'invoice' &&
						!red &&
						(BigDecimal.isNegative(r.decimal('net_amount')) ||
							BigDecimal.isNegative(r.decimal('gross_amount')))
					)
						return invalid(
							`${bill.invoice}Entry`,
							'A blue invoice line has a negative amount requiring an explicit reversal mapping'
						);
					const costAmount = r.decimal('cost_amount', null);
					const grossAmount = kind === 'invoice' ? signed(r.decimal('gross_amount')) : null;
					const line: SalesLine = {
						entryId: exactId(entry, 'entry_id'),
						detailId:
							kind === 'invoice'
								? exactId(entry, 'detail_id')
								: `${fid}:${exactId(entry, 'entry_id')}`,
						itemId: source.itemId,
						unit: source.unit,
						quantity: signed(quantity),
						lotNumber:
							kind === 'delivery'
								? nullableText(entry, 'lot')
								: directOrderInvoice
									? null
									: source.lotNumber,
						netAmount: kind === 'invoice' ? signed(r.decimal('net_amount')) : null,
						grossAmount,
						...(costAccount ? { costAmount: costAmount === null ? null : signed(costAmount) } : {}),
						localLine: source.localLine,
						// a credit note bills what its invoice billed
						upstream:
							kind === 'invoice' && reversal
								? source.upstream
								: {
										kind: direct ? 'order' : 'delivery',
										fid: sourceFid,
										entryId: sourceEntry
									}
					};
					const bucket = groups.get(order.order);
					if (bucket) bucket.lines.push(line);
					else groups.set(order.order, { owner: order, lines: [line] });
				}
				if (groups.size === 0) {
					if (pinned?.size)
						return invalid(
							'FSourceInterId',
							'A retained physical document cannot move to another order'
						);
					continue;
				}
				const isSplit = groups.size > 1 || hasForeign;
				if (pinned?.size) {
					for (const pinnedOrder of pinned) {
						if (touchedOrders.has(pinnedOrder) && !groups.has(pinnedOrder))
							return invalid(
								'FSourceInterId',
								'A retained physical document cannot move to another order'
							);
						if (!isSplit && !groups.has(pinnedOrder))
							return invalid(
								'FSourceInterId',
								'A retained physical document cannot move to another order'
							);
					}
				}
				const issuedOn = sourceDate(header, 'date');
				const checkedOn = sourceDate(header, 'checked_on');
				if (!issuedOn || (!includeDrafts && !checkedOn))
					return invalid('FCheckDate', 'Owned document is not an issued, dated transaction');
				const invoiceCurrency = kind === 'invoice' ? isoCurrency(header) : null;
				const reference = text(header, 'reference');
				const dueOn = kind === 'invoice' ? safeDueDate(sourceDate(header, 'due_on')) : null;
				const terms =
					kind === 'invoice' && bill.invoiceTerms && nullableText(header, 'settlement_code')
						? {
								code: text(header, 'settlement_code'),
								name: nullableText(header, 'settlement_name')
							}
						: null;
				const status: SalesDocument['status'] = flag(header, 'cancelled')
					? 'void'
					: checkedOn
						? 'issued'
						: 'draft';
				const built: SalesDocument[] = [];
				for (const { owner, lines } of groups.values()) {
					const docCurrency = invoiceCurrency ?? owner.currency;
					if (docCurrency !== owner.currency)
						return invalid('FCurrencyID', 'Invoice currency differs from its order');
					built.push({
						fid,
						reference,
						issuedOn,
						dueOn,
						terms,
						currency: docCurrency,
						status,
						owner,
						lines,
						total:
							kind === 'invoice'
								? BigDecimal.sumAll(lines.flatMap((line) => line.grossAmount ?? []))
								: null,
						...(isSplit ? { split: true } : {})
					});
				}
				resolvedByFid.set(fid, built);
				allDocuments.push(...built);
			} catch (cause) {
				if (!(cause instanceof SourceRowInvalid) || !issue(fid, cause.column, affected))
					throw cause;
			}
		}
		return allDocuments;
	});
	return { documents, pendingIds };
});

// A history page can fan out to deliveries, invoices and individual cash allocations.
// Read only the keys before fetching an order's payload. A lookahead keeps the cursor on
// the last processed order even if a concurrent cancellation removes one of those keys.
const HISTORY_BATCH = 20;
const historyOrderKeys = Effect.fnUntraced(function* (
	ctx: Pick<OrderSourceContext, 'query'>,
	where: Where<'orders'>,
	after: string | null
) {
	const ids: Id<'orders'>[] = [];
	yield* ctx.query(
		{
			orders: { where, fields: ['id'], order_by: { id: 'asc' }, limit: 1000 }
		},
		function* (batch) {
			for (const { id } of batch) {
				if (ids.length > HISTORY_BATCH) break;
				if (after === null || id > after) ids.push(id);
			}
		}
	);
	return { keys: ids.slice(0, HISTORY_BATCH), more: ids.length > HISTORY_BATCH };
});

/** Read only records whose existing FUUID belongs to one local order; never adopt ERP history by bill number. */
export const readOrderGraph = Effect.fnUntraced(function* (
	directions: readonly Direction[],
	instance: Id<'sys_integration'>,
	cursor: Json | null,
	ctx: OrderSourceContext,
	/** Nothing was written here since this feed's last read: a quiet window then answers `null`, asking the workspace nothing. */
	unchanged: boolean,
	costAccount?: string,
	/** What else an order held for review could be waiting on, beyond an order moving; read only if the window is not quiet. */
	local: Effect.Effect<string, SourceRowInvalid | FacilityFailure | ReadFailed> = Effect.succeed(
		''
	),
	includeDraftDeliveries = false,
	localTokenPrefix?: string
) {
	const window = yield* orderWindow(ctx, cursor, 200, documentWindow(directions), {
		skipInitialScan: true,
		...(localTokenPrefix ? { localTokenPrefix } : {})
	});
	if (unchanged && window.quiet) return null;
	// Check the latest confirmed order timestamp with a single aggregate before loading any order rows.
	const ownedScope = {
		ledger: { eq: instance },
		direction: { in: [...directions] },
		linked: { eq: true },
		write_target: { is_null: false },
		source_order_key: { is_null: false }
	} as const;
	const { orders: orderWatermark } = yield* ctx.query({
		orders: {
			where: ownedScope,
			aggregate: { max: ['updated_at'] }
		}
	});
	const latest = orderWatermark.max?.updated_at ?? '';
	const localToken = yield* local;
	// What arrives here during a sweep is news to the orders its earlier pages held: it ends on what its first page saw,
	// so the next read tries them again.
	const swept =
		window.ownedAfter !== null && window.before !== null
			? window.before.slice(window.before.indexOf('|') + 1)
			: localToken;
	const { retry, close } = window.with(`${latest}|${localToken}`, `${latest}|${swept}`);
	const before = window.before?.split('|')[0] ?? '';
	// commits can land out of their timestamps' order: orders stamped a little before the last read are read again
	const since =
		latest === before || !before
			? before
			: new Date(Date.parse(before) - Duration.toMillis(Duration.minutes(10))).toISOString();
	const ownedAfter = window.ownedAfter;
	const hasMovedOrders = window.first && latest !== '' && latest !== before;
	const needsOrders =
		window.headers.length > 0 ||
		(window.first && retry.length > 0) ||
		ownedAfter !== null ||
		hasMovedOrders;
	const moved = yield* checked(() =>
		window.headers.map((row) => ({ direction: text(row, 'direction'), fid: exactId(row, 'fid') }))
	);
	const movedKeys = new Set(moved.map(({ direction, fid }) => `${direction}:${fid}`));
	const sinceMoved = window.first && latest !== before;
	// the orders a page can touch: those a moved document names (by FInterID), those changed since the last read (every
	// one before any read), and those held for review (by their UUID)
	const arms = [
		...inChunks([...new Set(moved.map(({ fid }) => fid))]).map((fids) => ({
			kingdee_fid: { in: fids }
		})),
		...(sinceMoved && since !== '' ? [{ updated_at: { gt: Instant(since) } }] : [])
	];
	// Retry UUIDs can refer to orders outside this page. Keep their existing lookup and carry-over.
	// A bulk change also moves the local watermark. Page the overlap window by key before
	// hydrating orders, preserving the same position and any remote document matches.
	const history =
		needsOrders && sinceMoved && retry.length === 0
			? yield* historyOrderKeys(
					ctx,
					since === '' ? ownedScope : { ...ownedScope, or: arms },
					ownedAfter
				)
			: null;
	const named = history
		? history.keys.length
			? yield* readOwned(ctx, instance, directions, { id: { in: history.keys } })
			: []
		: !needsOrders
			? []
			: sinceMoved && since === ''
				? yield* readOwned(ctx, instance, directions, {})
				: arms.length > 0
					? yield* readOwned(ctx, instance, directions, { or: arms })
					: [];
	const owned =
		needsOrders && window.first && retry.length > 0
			? distinctOrders([...named, ...(yield* ownedByUuid(ctx, instance, directions, retry, named))])
			: named;
	const anchors = new Map(owned.map((order) => [order.id, order.uuid]));
	const uuid = (order: Id<'orders'>) => anchors.get(order);
	// Each order fans out to deliveries, invoices and line allocations. A historical sweep of
	// 80 orders exceeded the guest CPU budget on staging. Resume by order ID between smaller pages.
	const GRAPH_BATCH = sinceMoved ? HISTORY_BATCH : 40;
	const allTouched = owned
		.filter(
			(order) =>
				(order.kingdee && movedKeys.has(`${order.direction}:${order.kingdee.fid}`)) ||
				(window.first &&
					((latest !== before && order.updated_at > since) || retry.includes(order.uuid)))
		)
		.map((order) => ({ bill: bills[order.direction], order }))
		.sort((a, b) => (a.order.id < b.order.id ? -1 : a.order.id > b.order.id ? 1 : 0));
	const remaining =
		ownedAfter === null ? allTouched : allTouched.filter(({ order }) => order.id > ownedAfter);
	const touchedBatch = remaining.slice(0, GRAPH_BATCH);
	const ownedMore = remaining.length > GRAPH_BATCH;
	const nextOwnedAfter = history?.more
		? history.keys.at(-1)
		: ownedMore
			? touchedBatch.at(-1)?.order.id
			: undefined;
	const review: DocumentReview = { held: new Set(), issues: [] };
	const deliveries: SalesDocument[] = [];
	const invoices: SalesDocument[] = [];
	const affected = new Set<Id<'orders'>>();
	if (touchedBatch.length > 0) {
		const touchedIds = touchedBatch.map((entry) => entry.order.id);
		const { orders: touchedOrders } = yield* ctx.query({
			orders: {
				where: { id: { in: touchedIds } },
				fields: ['currency'],
				lines: { fields: ['source_entry_id', 'product_code', 'product_name', 'quantity'] },
				limit: touchedIds.length
			}
		});
		const linesByOrder = new Map(touchedOrders.rows.map((order) => [order.id, order.lines]));
		// the orders already holding a document this page found: a document can span orders the page did not touch
		const pinsOf = (bill: Bill) =>
			Effect.fnUntraced(function* (kind: 'delivery' | 'invoice', fids: readonly string[]) {
				const prefix = bill.ids[kind];
				const pattern = new RegExp(`^${prefix}:(\\d+)(?::|$)`);
				const found = new Set(fids);
				const pins: Pin[] = [];
				yield* Effect.forEach(inChunks([...found]), (chunk) =>
					ctx.query(
						{
							transactions: {
								where: {
									source: { eq: instance },
									status: { eq: 'issued' },
									or: [
										{ erp_id: { in: chunk.map((fid) => `${prefix}:${fid}`) } },
										...chunk.map((fid) => ({ erp_id: { like: `${prefix}:${fid}:%` } }))
									]
								},
								fields: ['erp_id', 'order'],
								limit: 1000
							}
						},
						function* (batch) {
							for (const row of batch) {
								const fid = pattern.exec(row.erp_id)?.[1];
								if (fid && found.has(fid)) pins.push({ kind, fid, order: row.order });
							}
						}
					)
				);
				return pins;
			});
		for (const direction of directions) {
			const bill = bills[direction];
			const touched = touchedBatch
				.filter((entry) => entry.bill.direction === bill.direction)
				.map((entry) => entry.order);
			if (touched.length === 0) continue;
			for (const order of touched) affected.add(order.id);
			const { orders, broken } = yield* readOwnedSales(
				bill,
				touched.flatMap((order) => {
					const anchor = uuid(order.id);
					return anchor
						? [
								{
									order: order.id,
									uuid: anchor,
									currency: order.currency,
									lines: linesByOrder.get(order.id) ?? []
								}
							]
						: [];
				}),
				ctx
			);
			for (const { order, reference, column } of broken) {
				review.held.add(order);
				review.issues.push({ document: `${bill.label} ${reference}`, column });
			}
			const delivery = yield* readSalesDocuments(
				bill,
				orders,
				ctx,
				'delivery',
				[],
				pinsOf(bill),
				costAccount,
				review,
				includeDraftDeliveries
			);
			const invoice = yield* readSalesDocuments(
				bill,
				orders,
				ctx,
				'invoice',
				delivery.documents.filter((doc) => doc.status !== 'draft'),
				pinsOf(bill),
				undefined,
				review
			);
			deliveries.push(...delivery.documents);
			invoices.push(...invoice.documents);
		}
	}
	return {
		...review,
		deliveries: deliveries.filter((doc) => !review.held.has(doc.owner.order)),
		invoices: invoices.filter((doc) => !review.held.has(doc.owner.order)),
		observedAt: window.observedAt,
		/** The orders this read covered: only their rows can be found missing. */
		affected,
		/** The page these rows make: an order held for review is read again when an order next moves. */
		page: Effect.fnUntraced(function* <R>(
			rows: readonly (R & { readonly $id: string })[],
			drafts?: readonly string[]
		) {
			const closed = yield* close(
				[...review.held].flatMap((order) => uuid(order) ?? []),
				drafts,
				nextOwnedAfter === undefined
					? undefined
					: { after: nextOwnedAfter, holdToken: `${before}|${swept}` },
				reviewAttention(review),
				undefined,
				retry.filter(
					(waiting) =>
						owned.some((order) => order.uuid === waiting) &&
						!touchedBatch.some(({ order }) => order.uuid === waiting)
				)
			);
			return {
				rows,
				cursor: closed.cursor,
				more: closed.more,
				...(closed.health ? { health: closed.health } : {})
			};
		})
	};
});
export type CursorAttention = { readonly code: string; readonly message: string };
const CursorAttention = Schema.Struct({
	code: Schema.String,
	message: Schema.String
});
const cursorKey = Schema.String.check(Schema.isPattern(/^(?:[\x21-\x7e]{1,512})?$/));
const cursorBase = {
	protocol: Schema.Literal('kingdee-owned-v1'),
	source: Schema.String,
	bookmark: Schema.String,
	token: Schema.String,
	waiting: Schema.optionalKey(Schema.Array(Schema.String)),
	drafts: Schema.optionalKey(Schema.Array(Schema.String)),
	staged: Schema.optionalKey(Schema.Array(Schema.String)),
	attention: Schema.optionalKey(CursorAttention),
	/** What the read covered: more of Kingdee to read begins it again. */
	extent: Schema.optionalKey(Schema.String)
};
const Cursor = Schema.Union([
	Schema.Struct({
		...cursorBase,
		phase: Schema.Literal('finished')
	}),
	Schema.Struct({
		...cursorBase,
		phase: Schema.Literal('window'),
		after: cursorKey,
		upper: Schema.String
	}),
	Schema.Struct({
		...cursorBase,
		phase: Schema.Literal('owned_sweep'),
		after: cursorKey,
		upper: Schema.String,
		ownedAfter: cursorKey
	})
]);
const verifyOwnedCursor = Effect.fnUntraced(function* (cursor: Json | null, source: string) {
	const previous =
		cursor === null
			? null
			: yield* Schema.decodeUnknownEffect(Cursor)(cursor).pipe(
					Effect.mapError(
						(cause) => new SourceRowInvalid({ column: '$cursor', reason: String(cause) })
					)
				);
	const old = previous?.source.split(':');
	const current = source.split(':');
	if (old && (old[0] !== current[0] || old[1] !== current[1]))
		return yield* new SourceRowInvalid({
			column: '$cursor',
			reason:
				'The source database, recovery fork or branch changed; review the source before resetting its cursor'
		});
	return previous;
});
const WAITING = 500;
const within = (column: string) =>
	`${column}>=CONVERT(binary(8),@from,1) AND ${column}<CONVERT(binary(8),@to,1)`;
const liveHeaderFilter = (bill: Bill, openOnly = false) =>
	[
		'head.FBrNo=@branch',
		within('head.FOperDate'),
		// an amendment archives the version it replaces
		'head.FChangeMark=0',
		...(openOnly ? ['head.FCancellation=0 AND head.FClosed=0 AND head.FStatus<>3'] : [])
	].join(' AND ');
const missingDraftOrdersArm = `UNION ALL
SELECT n.value('@d','varchar(20)') AS direction,
 LEFT(n.value('@d','varchar(20)'),1)+RIGHT(REPLICATE('0',20)+CONVERT(varchar(20),n.value('@f','int')),20) AS __key,
 CONVERT(varchar(30),n.value('@f','int')) AS fid,@branch AS branch,NULL AS uuid,NULL AS reference,NULL AS currency,
 '000' AS version,1 AS cancelled,0 AS archive,0 AS closed,'0' AS checker,NULL AS checked_on,NULL AS amended_on,NULL AS biller_name,NULL AS checker_name,NULL AS employee_id,
 NULL AS department_id,NULL AS party_id,NULL AS party_name,NULL AS ordered_on,NULL AS settlement,NULL AS exchange_rate,NULL AS tax_inclusive,NULL AS delivery_on,NULL AS customer_po_no,NULL AS rowversion
FROM @ids.nodes('/ids/r') AS watched(n)
WHERE (n.value('@d','varchar(20)')='sales' AND NOT EXISTS (SELECT 1 FROM dbo.SEOrder h WHERE h.FBrNo=@branch AND h.FInterID=n.value('@f','int') AND h.FChangeMark=0))
 OR (n.value('@d','varchar(20)')='purchasing' AND NOT EXISTS (SELECT 1 FROM dbo.POOrder h WHERE h.FBrNo=@branch AND h.FInterID=n.value('@f','int') AND h.FChangeMark=0))`;
/** The order headers of the branch that moved in the window, each keyed and named by its direction. */
export const headerWindow = (directions: readonly Direction[], openOnly = false) =>
	`${directions
		.map(
			(direction) =>
				`SELECT '${direction}' AS direction,'${direction[0]}'+${padded('head.FInterID')} AS __key,${familyColumns(bills[direction])}
WHERE ${liveHeaderFilter(bills[direction], openOnly)}`
		)
		.join(
			'\nUNION ALL\n'
		)}${openOnly ? '' : `\n${missingDraftOrdersArm}`} /* kingdee-order-window */`;
/** Lightweight header window for line syncs: carries only the owned UUID and FInterID without master joins. */
export const headerUuidWindow = (directions: readonly Direction[]) =>
	`${directions
		.map((direction) => {
			const bill = bills[direction];
			return `SELECT '${direction}' AS direction,'${direction[0]}'+${padded('head.FInterID')} AS __key,${textId('head.FInterID')} AS fid,CONVERT(varchar(36),head.${bill.correlation}) AS uuid,head.FChangeMark AS archive
FROM dbo.${bill.order} head
WHERE ${liveHeaderFilter(bill)}`;
		})
		.join('\nUNION ALL\n')} /* kingdee-order-window */`;
/**
 * The orders a goods movement, return, invoice or settlement that moved in the window belongs to. KIS stamps document
 * headers, never their lines, so each is followed from its header to the order its lines name; a settlement allocated
 * to an invoice moves that invoice's open item in `t_RP_Contact`.
 */
const documentWindow = (directions: readonly Direction[]) => `/* kingdee-document-window */
SELECT moved.direction,LEFT(moved.direction,1)+${padded('moved.fid')} AS __key,${textId('moved.fid')} AS fid FROM (
${directions
	.map((direction) => {
		const { type, movement, invoice, invoiceTypes, settlement } = bills[direction];
		// an invoice's lines lead to their order, a credit note's through the invoice lines it reverses
		const billed = (moved: string, invoiceId: string, where: string) =>
			[
				`JOIN dbo.${invoice}Entry line ON line.FInterID=${invoiceId}`,
				`JOIN dbo.${invoice}Entry red ON red.FInterID=${invoiceId} AND red.FSourceTranType IN (${invoiceTypes.join(',')})
 JOIN dbo.${invoice}Entry line ON line.FInterID=red.FSourceInterId AND line.FEntryID=red.FSourceEntryID`
			]
				.map(
					(
						lines
					) => ` UNION SELECT '${direction}',delivery.FSourceInterId FROM dbo.${moved} ${lines}
 JOIN dbo.ICStockBillEntry delivery ON delivery.FInterID=line.FSourceInterId
 WHERE line.FSourceTranType=${movement} AND delivery.FSourceTranType=${type} AND ${where}
 UNION SELECT '${direction}',line.FSourceInterId FROM dbo.${moved} ${lines}
 WHERE line.FSourceTranType=${type} AND ${where}`
				)
				.concat(
					direction === 'sales'
						? ` UNION SELECT '${direction}',noted.order_fid FROM dbo.${moved} JOIN (${notedLines}) noted ON noted.fid=${invoiceId} WHERE ${where}`
						: []
				)
				.join('\n');
		return ` SELECT '${direction}' AS direction,line.FSourceInterId AS fid FROM dbo.ICStockBill head JOIN dbo.ICStockBillEntry line ON line.FInterID=head.FInterID
 WHERE head.FTranType=${movement} AND line.FSourceTranType=${type} AND ${within('head.FOperDate')}
 UNION SELECT '${direction}',original.FSourceInterId FROM dbo.ICStockBill head
 JOIN dbo.ICStockBillEntry red ON red.FInterID=head.FInterID AND red.FSourceTranType=${movement}
 JOIN dbo.ICStockBillEntry original ON original.FInterID=red.FSourceInterId AND original.FEntryID=red.FSourceEntryID
 WHERE head.FTranType=${movement} AND original.FSourceTranType=${type} AND ${within('head.FOperDate')}
${billed(`${invoice} head`, 'head.FInterID', within('head.FOperDate'))}
${billed('t_RP_Contact contact', 'contact.FInvoiceID', `contact.FRP=${settlement.rp} AND contact.FType=${settlement.type} AND ${within('contact.FModifyTime')}`)}`;
	})
	.join('\n UNION\n')}
 UNION SELECT n.value('@d','varchar(20)'),n.value('@o','int') FROM @ids.nodes('/ids/r') AS watched(n)
 WHERE NOT EXISTS (SELECT 1 FROM dbo.ICStockBill head WHERE head.FInterID=n.value('@f','int') AND head.FCancellation=0)
) moved WHERE moved.fid IS NOT NULL GROUP BY moved.direction,moved.fid`;

const invalidCursor = (reason: string) => new SourceRowInvalid({ column: '$cursor', reason });
/**
 * The order headers of the branch whose native rowversion moved since the bookmark, a page at a time: `[bookmark, upper)`
 * with `upper` the server's oldest active rowversion, captured before any row. Nothing is listed in full: when `upper`
 * equals `bookmark` and no draft DOs are watched, the window query itself is skipped (one probe only). An SO whose read
 * waits on something local (a customer not synchronized yet) is kept by UUID and read again only when the token, the
 * caller's summary of what it could be waiting on, changes; any `attention` health is stored on the cursor so a quiet
 * tick answers without querying or waking the workspace database even while orders wait.
 */
export const orderWindow = Effect.fnUntraced(function* (
	ctx: DatabaseContext & { readonly configuration: { readonly branchNo: string } },
	cursor: Json | null,
	size: number,
	moved: string | ((initial: boolean) => string),
	options?: {
		readonly skipInitialScan?: boolean;
		readonly extent?: string;
		readonly localTokenPrefix?: string;
	}
) {
	const [current] = yield* nativeSql(ctx, ceilingSql);
	const observed = yield* checked(() => {
		const upper = text(current ?? {}, 'upper').toLowerCase();
		if (!/^0x[0-9a-f]{16}$/.test(upper)) invalid('upper', 'The rowversion ceiling is unavailable');
		return {
			database: text(current ?? {}, 'database_guid'),
			fork: text(current ?? {}, 'recovery_fork_guid'),
			at: Instant(text(current ?? {}, 'observed_at')),
			upper
		};
	});
	const scope = `${sha256_hex(JSON.stringify({ database: observed.database, fork: observed.fork }))}:${sha256_hex(ctx.configuration.branchNo)}`;
	const saved = yield* verifyOwnedCursor(cursor, scope);
	// A date-basis change may restart the scan only after checking the saved source
	// and its bookmark. Never discard a foreign or malformed cursor as a first sync.
	if (saved && observed.upper < saved.bookmark)
		return yield* invalidCursor('The source rowversion moved behind the saved bookmark');
	const matchesBasis =
		!options?.localTokenPrefix || saved?.token.split('|')[1]?.startsWith(options.localTokenPrefix);
	const previous = saved?.extent === options?.extent && matchesBasis ? saved : null;
	const open = previous && previous.phase !== 'finished' ? previous : null;
	const from = previous?.bookmark ?? '0x0000000000000000';
	const initial = from === '0x0000000000000000';
	const to = open?.upper ?? observed.upper;
	const after = open?.after ?? '';
	if (to < from)
		return yield* invalidCursor('The source rowversion moved behind the saved bookmark');
	const watchedDrafts = previous?.drafts ?? [];
	const pendingStaged = previous?.staged ?? [];
	const ownedAfter = previous?.phase === 'owned_sweep' ? previous.ownedAfter : null;
	const emptyWindow =
		!initial &&
		previous !== null &&
		after === '' &&
		to === from &&
		ownedAfter === null &&
		watchedDrafts.length === 0;
	const skipScan = (initial && options?.skipInitialScan === true) || emptyWindow;
	const page = skipScan
		? []
		: yield* Effect.gen(function* () {
				const movedSql = typeof moved === 'function' ? moved(initial) : moved;
				const draftsXml = watchedDrafts.length
					? yield* checked(
							() =>
								`<ids>${watchedDrafts
									.map((entry) => {
										const [direction, orderFid, deliveryFid] = entry.split(':');
										if (
											(direction !== 'sales' && direction !== 'purchasing') ||
											!/^\d+$/.test(orderFid ?? '') ||
											!/^\d+$/.test(deliveryFid ?? '')
										)
											return invalid('$cursor', 'Malformed watched draft delivery entry');
										return `<r d="${direction}" o="${orderFid}" f="${deliveryFid}"/>`;
									})
									.join('')}</ids>`
						)
					: '<ids/>';
				return yield* nativeSql(
					ctx,
					`SELECT TOP ${size + 1} * FROM (${movedSql}) AS source WHERE __key COLLATE Latin1_General_BIN2 > @after COLLATE Latin1_General_BIN2 ORDER BY __key COLLATE Latin1_General_BIN2`,
					{ ids: draftsXml, branch: ctx.configuration.branchNo, after, from, to }
				);
			});
	const headers = page.slice(0, size);
	const more = page.length > size;
	const first = after === '';
	const kept = previous?.waiting ?? [];
	// the orders this page's headers name; a document's header names none, so a page of those may have read any it holds
	const read = headers.flatMap((header) =>
		typeof header['uuid'] === 'string' ? [header['uuid'].toLowerCase()] : []
	);
	const orderPage = headers.length === 0 || read.length > 0;
	return {
		account: `${observed.database}/${observed.fork}`.toLowerCase(),
		observedAt: observed.at,
		/** True while scanning the initial `[0x0, upper)` window before any bookmark is stored. */
		initial,
		/** The token the last completed read left, `null` before any. */
		before: previous?.token ?? null,
		headers,
		first,
		more,
		/** The Kingdee drafts this feed watches for, as the last read left them. */
		drafts: watchedDrafts,
		/** Orders wait to be read again. */
		waits: kept.length > 0,
		/** The last owned order id paged when an owned-order sweep spans invocations, else `null`. */
		ownedAfter,
		/**
		 * Nothing moved since the bookmark and no sweep is open: with nothing changed here either, any waiting orders
		 * cannot have changed their local retry token, so the read answers its cursor and stored health without querying
		 * the workspace.
		 */
		quiet:
			previous !== null &&
			first &&
			headers.length === 0 &&
			!more &&
			ownedAfter === null &&
			pendingStaged.length === 0,
		/**
		 * The waiting orders `token` sends again, and the cursor this page leaves, marked `left`, with the orders still
		 * waiting.
		 */
		with: (token: string, left = token) => {
			const retry = first && previous?.token !== token ? kept : [];
			return {
				retry,
				close: Effect.fnUntraced(function* (
					waiting: readonly string[],
					drafts?: readonly string[],
					ownedPage?: { readonly after: string; readonly holdToken?: string },
					attention?: CursorAttention | ((backlog: boolean) => CursorAttention | undefined),
					staged?: readonly string[],
					/** The retried orders this page of a sweep did not get to: they wait on. */
					unread: readonly string[] = []
				) {
					const held = kept.filter(
						(uuid) => (!retry.includes(uuid) || unread.includes(uuid)) && !read.includes(uuid)
					);
					const next = [...new Set([...held, ...waiting])];
					const nextStaged = staged ? [...new Set(staged)].slice(0, WAITING) : [];
					const backlog = next.length > WAITING;
					const fresh = typeof attention === 'function' ? attention(backlog) : attention;
					// the orders this page did not read keep what was said of them
					const heldAttention = held.length > 0 && orderPage ? previous?.attention : undefined;
					const resolved =
						fresh && held.length > 0
							? { ...fresh, message: `${fresh.message} ${held.length} more still wait.` }
							: (fresh ?? heldAttention);
					const health: Health | undefined = resolved
						? { state: 'attention', code: resolved.code, message: resolved.message }
						: undefined;
					const base = {
						protocol: 'kingdee-owned-v1' as const,
						source: scope,
						...(next.length ? { waiting: next.slice(0, WAITING) } : {}),
						...(drafts?.length ? { drafts: drafts.slice(0, WAITING) } : {}),
						...(nextStaged.length ? { staged: nextStaged } : {}),
						...(resolved ? { attention: resolved } : {}),
						...(options?.extent === undefined ? {} : { extent: options.extent }),
						token: ownedPage?.holdToken ?? left
					};
					if (ownedPage !== undefined) {
						return {
							backlog,
							more: true,
							...(health ? { health } : {}),
							cursor: {
								...base,
								phase: 'owned_sweep' as const,
								after,
								bookmark: from,
								upper: to,
								ownedAfter: ownedPage.after
							}
						};
					}
					const last = headers.at(-1);
					const continueForStaged = !more && nextStaged.length > 0;
					return {
						backlog,
						more: more || continueForStaged,
						...(health ? { health } : {}),
						cursor: more
							? {
									...base,
									phase: 'window' as const,
									after: yield* checked(() => text(last ?? {}, '__key')),
									bookmark: from,
									upper: to
								}
							: {
									...base,
									phase: 'finished' as const,
									// an empty incremental window keeps its bookmark so nothing is committed;
									// an initial read (from === 0x0) always advances to `to` so history is not re-scanned
									bookmark:
										!initial && previous !== null && first && headers.length === 0 ? from : to
								}
					};
				})
			};
		}
	};
});
/** Quiet no-op page that preserves any attention health recorded on a `kingdee-owned-v1` cursor. */
export const quietOwnedPage = (cursor: Json | null): SourcePage<never> => {
	const parsed = cursor === null ? Option.none() : Schema.decodeUnknownOption(Cursor)(cursor);
	const attention = Option.isSome(parsed) ? parsed.value.attention : undefined;
	return {
		rows: [],
		cursor,
		more: false,
		...(attention
			? {
					health: { state: 'attention' as const, code: attention.code, message: attention.message }
				}
			: {})
	};
};
export const erpId = (
	existing: readonly string[],
	kind: string,
	fid: string,
	order?: Id<'orders'>,
	split = false
) => {
	if (split && order) return `${kind}:${fid}:${order}`;
	return (
		existing.find(
			(id) =>
				id === `${kind}:${fid}` ||
				(order ? id === `${kind}:${fid}:${order}` : id.startsWith(`${kind}:${fid}:`))
		) ?? `${kind}:${fid}`
	);
};
export const readTransactions = Effect.fnUntraced(function* (
	instance: Id<'sys_integration'>,
	cursor: Json | null,
	ctx: OrderSourceContext,
	unchanged: boolean
) {
	const directions = directionsOf(ctx.configuration);
	const creditActive =
		kingdeeCreditPolicyOf(ctx.configuration.creditPolicy) !== null &&
		kingdeeCreditAccount(ctx.configuration) !== null &&
		ctx.configuration.baseCurrency === 'CNY';
	const creditLocal = creditActive
		? Effect.gen(function* () {
				const { credit_snapshots, credit_releases } = yield* ctx.query({
					credit_snapshots: {
						where: { source: { eq: instance } },
						aggregate: { count: true, max: ['updated_at'] }
					},
					credit_releases: {
						where: { source: { eq: instance } },
						aggregate: { count: true, max: ['updated_at'] }
					}
				});
				return hash([
					credit_snapshots.count ?? 0,
					credit_snapshots.max?.updated_at ?? null,
					credit_releases.count ?? 0,
					credit_releases.max?.updated_at ?? null
				]);
			})
		: Effect.succeed('');
	// Revisit linked invoices once when changing fallback terms, or where the cursor predates hand-entered ones.
	const rules = yield* kingdeeSettlementRules(ctx.configuration);
	const schedule = 'noted:' + hash(rules) + ':';
	const graph = yield* readOrderGraph(
		directions,
		instance,
		cursor,
		ctx,
		unchanged,
		undefined,
		creditLocal.pipe(Effect.map((value) => schedule + value)),
		true,
		schedule
	);
	if (graph === null) return quietOwnedPage(cursor);
	const txFields = [
		'erp_id',
		'order',
		'kind',
		'status',
		'credit_check',
		'credit_check_detail'
	] as const;
	type Transaction = Pick<Row<'transactions'>, 'id' | (typeof txFields)[number]>;
	const draftDeliveries: Transaction[] = [];
	yield* ctx.query(
		{
			transactions: {
				where: { source: { eq: instance }, kind: { eq: 'delivery' }, status: { eq: 'draft' } },
				fields: txFields,
				limit: 1000
			}
		},
		function* (batch) {
			draftDeliveries.push(...batch);
		}
	);
	const affectedIds = [...graph.affected];
	const existingById = new Map<string, Transaction>();
	for (const row of draftDeliveries) existingById.set(row.id, row);
	if (affectedIds.length > 0)
		yield* ctx.query(
			{
				transactions: {
					where: { source: { eq: instance }, order: { in: affectedIds } },
					fields: txFields,
					limit: 1000
				}
			},
			function* (batch) {
				for (const row of batch) existingById.set(row.id, row);
			}
		);
	const existing = { rows: [...existingById.values()] };
	const neededOrderIds = [...new Set([...affectedIds, ...draftDeliveries.map((row) => row.order)])];
	const orderRows = (yield* Effect.forEach(inChunks(neededOrderIds), (ids) =>
		ctx.query({
			orders: { where: { id: { in: ids } }, fields: ['kingdee', 'direction'], limit: ids.length }
		})
	)).flatMap(({ orders: batch }) => batch.rows);
	const orders = { rows: orderRows };
	const known = existing.rows.map((row) => row.erp_id);
	// Only derive a date if no posted schedule or applicable ledger date exists.
	const delivered = new Map(graph.deliveries.map((document) => [document.fid, document.issuedOn]));
	const deliveryNames = new Map(
		graph.deliveries.map((document) => [document.fid, document.reference])
	);
	const dueOf = (document: SalesDocument) => {
		if (document.dueOn !== null) return document.dueOn;
		const rule = document.terms ? rules[document.terms.code] : undefined;
		if (!rule || !document.terms) return null;
		if (document.owner.direction === 'purchasing')
			return termDueOn(rule, document.terms.name, document.issuedOn, null);
		const first = document.lines
			.flatMap((line) =>
				line.upstream && line.upstream.kind !== 'order'
					? (delivered.get(line.upstream.fid) ?? [])
					: []
			)
			.sort()[0];
		return termDueOn(rule, document.terms.name, document.issuedOn, first ?? null);
	};
	const documents = [
		...graph.deliveries.map((document) => ({ kind: 'delivery' as const, document })),
		...graph.invoices.map((document) => ({ kind: 'invoice' as const, document }))
	];
	// a document needs its order's Kingdee order read as issued; a void one only voids documents already recorded
	for (const { kind, document } of documents) {
		const bill = bills[document.owner.direction];
		const status = orders.rows.find((order) => order.id === document.owner.order)?.kingdee?.status;
		if (
			!status ||
			status === 'draft' ||
			(status === 'void' &&
				(document.status !== 'void' ||
					!existing.rows.some(
						(row) =>
							row.erp_id ===
							erpId(known, bill.ids[kind], document.fid, document.owner.order, document.split)
					)))
		) {
			graph.held.add(document.owner.order);
			graph.issues.push({
				document: `${kind} ${document.fid}`,
				column: `${bill.label} counterpart`
			});
		}
	}
	const eligible = documents.filter(({ document }) => !graph.held.has(document.owner.order));
	const existingDraftDeliveryFids = creditActive
		? existing.rows.flatMap((row) => {
				if (row.kind !== 'delivery' || row.status !== 'draft') return [];
				const match = /^delivery:(\d+)(?::|$)/.exec(row.erp_id);
				return match?.[1] ? [match[1]] : [];
			})
		: [];
	const creditCheckFids = creditActive
		? [
				...new Set([
					...eligible.flatMap(({ kind, document }) =>
						kind === 'delivery' &&
						document.owner.direction === 'sales' &&
						document.status !== 'void'
							? [document.fid]
							: []
					),
					...existingDraftDeliveryFids
				])
			]
		: [];
	const creditVerdicts = creditCheckFids.length
		? yield* evaluateDeliveriesCredit(instance, creditCheckFids, ctx)
		: new Map<string, DeliveryCreditVerdict>();
	const rows = yield* checked(() =>
		eligible.map(({ kind, document }) => {
			const items = new Map<
				string,
				{
					order_line_id: string;
					delivery: string | null;
					product_name: string;
					unit: string;
					quantity: BigDecimal.BigDecimal;
					lot_number: string | null;
					net_amount: BigDecimal.BigDecimal | null;
				}
			>();
			for (const line of document.lines) {
				const billed =
					kind === 'invoice' && line.upstream && line.upstream.kind !== 'order'
						? deliveryNames.get(line.upstream.fid)
						: undefined;
				const delivery = billed && line.upstream ? `${billed}/${line.upstream.entryId}` : null;
				const identity = `${line.localLine.id}/${line.lotNumber ?? ''}/${delivery ?? ''}`;
				const previous = items.get(identity);
				if (
					previous &&
					(previous.unit !== line.unit || previous.product_name !== line.localLine.product_name)
				)
					return invalid(
						'FEntryID',
						'Grouped source document rows disagree on their order line or unit'
					);
				items.set(identity, {
					order_line_id: line.localLine.id,
					delivery,
					product_name: line.localLine.product_name,
					unit: line.unit,
					quantity: previous ? BigDecimal.sum(previous.quantity, line.quantity) : line.quantity,
					lot_number: line.lotNumber,
					net_amount: previous
						? previous.net_amount === null || line.netAmount === null
							? null
							: BigDecimal.sum(previous.net_amount, line.netAmount)
						: line.netAmount
				});
			}
			const erp_id = erpId(
				known,
				bills[document.owner.direction].ids[kind],
				document.fid,
				document.owner.order,
				document.split
			);
			const verdict =
				kind === 'delivery' && document.owner.direction === 'sales' && document.status !== 'void'
					? creditVerdicts.get(document.fid)
					: undefined;
			return {
				$id: erp_id,
				erp_id,
				kind,
				order: document.owner.order,
				reference: document.reference,
				currency: currency(document.currency),
				status: document.status,
				issued_on: document.issuedOn,
				due_on: dueOf(document),
				total:
					document.total === null
						? null
						: new Intl.NumberFormat('en', {
								useGrouping: false,
								minimumFractionDigits: document.total.scale,
								maximumFractionDigits: document.total.scale
							}).format(numeric(BigDecimal.format(document.total))),
				items: [...items.values()].map((item) => ({
					...item,
					quantity: new Intl.NumberFormat('en', {
						useGrouping: false,
						minimumFractionDigits: item.quantity.scale,
						maximumFractionDigits: item.quantity.scale
					}).format(numeric(BigDecimal.format(item.quantity))),
					net_amount:
						item.net_amount === null
							? null
							: new Intl.NumberFormat('en', {
									useGrouping: false,
									minimumFractionDigits: item.net_amount.scale,
									maximumFractionDigits: item.net_amount.scale
								}).format(numeric(BigDecimal.format(item.net_amount)))
				})),
				documents: [],
				...(verdict
					? {
							credit_check: verdict.credit_check,
							credit_check_detail: verdict.credit_check_detail,
							credit_checked_at: verdict.credit_checked_at
						}
					: {}),
				source_updated_at: graph.observedAt
			};
		})
	);
	const present = new Set(rows.map((row) => row.erp_id));
	const missing = existing.rows
		.filter(
			(row) =>
				graph.affected.has(row.order) && !present.has(row.erp_id) && !graph.held.has(row.order)
		)
		.map((row) => ({ $id: row.erp_id, erp_id: row.erp_id, status: 'void' as const }));
	const voidedIds = new Set(missing.map((row) => row.erp_id));
	const refreshedCredit = creditActive
		? existing.rows.flatMap((row) => {
				if (
					row.kind !== 'delivery' ||
					row.status !== 'draft' ||
					present.has(row.erp_id) ||
					voidedIds.has(row.erp_id)
				)
					return [];
				const fid = /^delivery:(\d+)(?::|$)/.exec(row.erp_id)?.[1];
				const verdict = fid ? creditVerdicts.get(fid) : undefined;
				if (
					!verdict ||
					(row.credit_check === verdict.credit_check &&
						row.credit_check_detail === verdict.credit_check_detail)
				)
					return [];
				return [
					{
						$id: row.erp_id,
						erp_id: row.erp_id,
						credit_check: verdict.credit_check,
						credit_check_detail: verdict.credit_check_detail,
						credit_checked_at: verdict.credit_checked_at,
						source_updated_at: graph.observedAt
					}
				];
			})
		: [];
	const orderById = new Map(orders.rows.map((order) => [order.id, order]));
	const txState = new Map<
		string,
		{ readonly order: Id<'orders'>; readonly kind: string; readonly status: string }
	>(
		existing.rows.map((row) => [
			row.erp_id,
			{ order: row.order, kind: row.kind, status: row.status }
		])
	);
	for (const row of rows)
		txState.set(row.erp_id, { order: row.order, kind: row.kind, status: row.status });
	for (const row of missing) {
		const prior = txState.get(row.erp_id);
		if (prior) txState.set(row.erp_id, { ...prior, status: 'void' });
	}
	const nextDrafts = [
		...new Set(
			[...txState.entries()].flatMap(([key, state]) => {
				if (state.kind !== 'delivery' || state.status !== 'draft') return [];
				const order = orderById.get(state.order);
				const deliveryFid = /^[^:]+:(\d+)(?::|$)/.exec(key)?.[1];
				return order?.kingdee?.fid && deliveryFid
					? [`${order.direction}:${order.kingdee.fid}:${deliveryFid}`]
					: [];
			})
		)
	].sort();
	return yield* graph.page([...rows, ...missing, ...refreshedCredit], nextDrafts);
});

const reviewAttention = (review: DocumentReview): CursorAttention | undefined =>
	review.issues.length === 0
		? undefined
		: {
				code: 'documentReview',
				message: `Review Kingdee ${review.issues
					.slice(0, 3)
					.map(({ document, column }) => `${document} (${column})`)
					.join(', ')}. Existing evidence is retained for ${review.held.size} affected order(s).`
			};
