import { importedOrderIdentity } from './order-identity.js';
import { BigDecimal, Effect, Schema } from 'effect';
import { sha256_hex } from '@norbital-ai/fuselage';
import { type DatabaseContext, query, SourceRowInvalid, SourceUnavailable } from './polling.js';
import { numeric } from '../../lib/commercial.js';
import {
	batchTypes,
	kisPurchaseBatchTypes,
	NO_CUSTOMER_PO,
	salesDirectApprovedHeaderTypes,
	sourceInteger,
	sourceOrderBatch,
	sourceOrderDocument,
	sourceEntryIds,
	type OrderPayload,
	type SourceOrderBindings
} from './order-batch.js';
import {
	amendmentCause,
	amendmentFingerprint,
	moved,
	previousOrderDocument,
	sourceAmendmentSql
} from './amendment.js';
import { kingdeeWriteTarget, SettlementRules } from './configuration.js';
import { requireWriteAccount } from './sql.js';
import { bills, type Direction } from './bills.js';
export type { OrderPayload } from './order-batch.js';

export class SourceOrderConflict extends Schema.TaggedError<SourceOrderConflict>()(
	'SourceOrderConflict',
	{
		reason: Schema.Literals(['moved', 'locked', 'diverged']),
		message: Schema.String
	}
) {}

const failure = (cause: unknown) =>
	cause instanceof SourceRowInvalid
		? cause
		: new SourceRowInvalid({ column: '$submission', reason: String(cause) });
const invalid = (column: string, reason: string): never => {
	throw new SourceRowInvalid({ column, reason });
};
const SourceId = Schema.String.check(Schema.isPattern(/^[1-9][0-9]{0,9}$/));
const Configuration = Schema.Struct({
	baseCurrency: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/)),
	branchNo: Schema.NonEmptyString.check(Schema.isMaxLength(20)),
	billerId: SourceId,
	approverId: Schema.optionalKey(Schema.NullOr(Schema.String)),
	directApproveOrders: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
	currencyBindings: Schema.NonEmptyString,
	settlementRules: Schema.NonEmptyString
});
const Currencies = Schema.Record(
	Schema.String,
	Schema.Struct({ id: SourceId, base: Schema.Boolean })
);
const LookupRow = Schema.Struct({
	kind: Schema.String,
	local: Schema.String,
	id: Schema.String,
	unit_id: Schema.String,
	unit_name: Schema.String,
	rate: Schema.String
});
const Receipt = Schema.Struct({
	rows: Schema.Array(
		Schema.Struct({
			remote: Schema.Union([SourceId, Schema.Literal('moved')]),
			hash: Schema.String
		})
	)
});
const decode = <A>(schema: Schema.Codec<A, unknown>, value: unknown) =>
	Schema.decodeUnknownEffect(schema)(value).pipe(Effect.mapError(failure));
const decodeJson = <A>(schema: Schema.Codec<A, unknown>, value: string) =>
	Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(value).pipe(Effect.mapError(failure));

/** Read-only check run by integration `test()` when `directApproveOrders` is enabled. */
export const testDirectApproveOrderSql = `${requireWriteAccount}
SELECT TOP (1) CONVERT(varchar(32), FUserID) AS id FROM dbo.t_User WHERE FUserID = CAST(@approver AS int); /* kingdee-direct-approve-test */`;

/** Validates `approverId` (or fallback `billerId`) exists in Kingdee `dbo.t_User` during connection test. */
export const testDirectApproveOrder = Effect.fnUntraced(function* (
	ctx: DatabaseContext & { readonly configuration: unknown },
	account: string
) {
	const raw = yield* Schema.decodeUnknownEffect(
		Schema.Struct({
			approverId: Schema.optionalKey(Schema.NullOr(Schema.String)),
			billerId: Schema.optionalKey(Schema.NullOr(Schema.String))
		})
	)(ctx.configuration).pipe(
		Effect.mapError((cause) => new SourceUnavailable({ reason: String(cause) }))
	);
	const candidate = raw.approverId?.trim() || raw.billerId?.trim() || '';
	const approver = yield* Effect.try({
		try: () => sourceInteger(candidate, 'approverId'),
		catch: () =>
			new SourceUnavailable({
				reason:
					'Direct order approval requires a positive integer approverId (or billerId) matching dbo.t_User.FUserID'
			})
	});
	const rows = yield* query(ctx, {
		op: 'call',
		procedure: { schema: 'sys', name: 'sp_executesql' },
		max_rows: 1,
		arguments: {
			stmt: testDirectApproveOrderSql,
			params: '@write_account nvarchar(73),@approver varchar(32)',
			write_account: account,
			approver
		}
	});
	if (rows.length !== 1)
		return yield* new SourceUnavailable({
			reason: `Direct order approval approverId ${approver} was not found in Kingdee dbo.t_User`
		});
});

/** Existing ERP FUUID carries provenance; the namespace makes it independent of document numbering. */
export const sourceOrderUuid = (orderId: string, key: string) => {
	const imported = importedOrderIdentity(key);
	if (imported?.uuid) return Effect.succeed(imported.uuid);
	const digest = sha256_hex(JSON.stringify(['norbital-kingdee-order-v1', orderId, key]));
	const hex = `${digest.slice(0, 12)}8${digest.slice(13, 16)}${((Number.parseInt(digest[16] ?? '0', 16) & 3) | 8).toString(16)}${digest.slice(17, 32)}`;
	return Effect.succeed(
		`${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
	);
};

const lookupSql = (direction: Direction) => {
	const sales = direction === 'sales';
	const poRate = sales
		? ''
		: `DECLARE @po_rate decimal(28,10)=NULL;
IF COL_LENGTH('dbo.POOrder','FUUID') IS NOT NULL
 EXEC sys.sp_executesql N'SELECT TOP (1) @r=FExchangeRate FROM dbo.POOrder WHERE FBrNo=@b AND FUUID=CAST(@c AS uniqueidentifier)',N'@b nvarchar(20),@c nvarchar(36),@r decimal(28,10) OUTPUT',@b=@branch,@c=@correlation,@r=@po_rate OUTPUT;
ELSE IF COL_LENGTH('dbo.POOrder','FTplOrderID') IS NOT NULL
 EXEC sys.sp_executesql N'SELECT TOP (1) @r=FExchangeRate FROM dbo.POOrder WHERE FBrNo=@b AND FTplOrderID=@c',N'@b nvarchar(20),@c nvarchar(36),@r decimal(28,10) OUTPUT',@b=@branch,@c=@correlation,@r=@po_rate OUTPUT;\n`;
	const existingRate = sales
		? `(SELECT FExchangeRate FROM dbo.${bills[direction].order} WHERE FBrNo=@branch AND (FUUID=CAST(@correlation AS uniqueidentifier) OR (FUUID IS NULL AND @source_id<>'' AND FInterID=CAST(@source_id AS int))))`
		: '@po_rate';
	const poSchema = sales
		? ''
		: `\nUNION ALL SELECT 'po_schema','',CASE WHEN COL_LENGTH('dbo.POOrder','FUUID') IS NOT NULL THEN 'FUUID' WHEN COL_LENGTH('dbo.POOrder','FTplOrderID') IS NOT NULL THEN 'FTplOrderID' ELSE '' END,CASE WHEN COL_LENGTH('dbo.POOrderEntry','FCess') IS NOT NULL THEN 'kis' ELSE 'minimal' END,'',''`;
	return `${requireWriteAccount}
DECLARE @lines xml=CONVERT(xml,@items);
${poRate}SELECT 'party' AS kind,'' AS local,CONVERT(varchar(32),FItemID) AS id,'' AS unit_id,'' AS unit_name,'' AS rate FROM dbo.${bills[direction].parties} WHERE FItemID=CAST(@party AS int) AND FDeleted=0
UNION ALL SELECT 'settlement','',CONVERT(varchar(32),FItemID),'','','' FROM dbo.t_Settle WHERE FNumber=@settlement AND FDeleted=0 AND FItemID<>0
UNION ALL SELECT 'employee','',CONVERT(varchar(32),FItemID),'','','' FROM dbo.t_Emp WHERE FItemID=CAST(@employee AS int) AND (FDeleted=0 OR @source_id<>'')
UNION ALL SELECT 'department','',CONVERT(varchar(32),FItemID),'','','' FROM dbo.t_Department WHERE FItemID=CAST(@department AS int) AND (FDeleted=0 OR @source_id<>'')
UNION ALL SELECT 'currency','',CONVERT(varchar(32),FCurrencyID),'','',CONVERT(varchar(100),CAST(COALESCE(${existingRate},FExchangeRate) AS decimal(28,10))) FROM dbo.t_Currency WHERE FCurrencyID=CAST(@currency AS int) AND FDeleted=0
UNION ALL SELECT 'item',line.value('(@id)[1]','nvarchar(100)'),CONVERT(varchar(32),item.FItemID),CONVERT(varchar(32),detail.FUnitID),unit.FName,''
FROM @lines.nodes('/items/item') AS requested(line)
JOIN dbo.t_Item item ON item.FItemID=line.value('(@item)[1]','int') AND item.FItemClassID=4 AND item.FDetail=1 AND item.FDeleted=0 AND item.FUnUsed=0
JOIN dbo.t_ICItem detail ON detail.FItemID=item.FItemID AND detail.FDeleted=0
JOIN dbo.t_Item unit ON unit.FItemID=detail.FUnitID AND unit.FItemClassID=7 AND unit.FDeleted=0${poSchema};`;
};
const entities: Readonly<Record<string, string>> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&apos;'
};
const escape = (value: string) =>
	value.replace(/[&<>"']/g, (character) => entities[character] ?? character);
const q = (name: string) => `[${name}]`;
const columns = (types: Readonly<Record<string, string>>) => Object.keys(types).map(q).join(',');
const declaration = (types: Readonly<Record<string, string>>) =>
	Object.entries(types)
		.map(([name, type]) => `${q(name)} ${type} NOT NULL`)
		.join(',');
const xmlValues = (types: Readonly<Record<string, string>>) =>
	Object.entries(types)
		.map(([name, type]) => `item.value('(@${name})[1]','${type}')`)
		.join(',');
const fail = (message: string) => `BEGIN RAISERROR('${message}',16,1); RETURN; END;`;
const sameText = (left: string, right: string) =>
	`CONVERT(nvarchar(max),${left}) COLLATE Latin1_General_BIN2=CONVERT(nvarchar(max),${right}) COLLATE Latin1_General_BIN2 AND DATALENGTH(CONVERT(nvarchar(max),${left}))=DATALENGTH(CONVERT(nvarchar(max),${right}))`;
const immutableSalesHeader = [
	'FBrNo',
	'FBillNo',
	'FTranType',
	'FCurrencyID',
	'FCustID',
	'FDate',
	'FExchangeRate',
	'FDeptID',
	'FEmpID',
	'FBillerID',
	'FSettleID',
	'FAreaPS',
	'FSaleStyle',
	'FSettleDate'
];
const immutableSalesItems = [
	'FEntryID',
	'FItemID',
	'FUnitID',
	'FQty',
	'Fauxqty',
	'Fauxprice',
	'FPrice',
	'FAuxTaxPrice',
	'FTaxPrice',
	'FPriceDiscount',
	'FAuxPriceDiscount',
	'FCESS',
	'FAmount',
	'FAllAmount',
	'FAllStdAmount',
	'FTaxAmt',
	'FDate',
	'FAdviceConsignDate'
];
/** The header terms an order mirrors; Kingdee's own (biller, department, salesperson, due date) are not checked. */
const ownedHeader = [
	'FBrNo',
	'FBillNo',
	'FTranType',
	'FCurrencyID',
	'FCustID',
	'FSupplyID',
	'FExchangeRate',
	'FSettleID'
];
const immutableKisPurchaseItems = [
	'FEntryID',
	'FItemID',
	'FUnitID',
	'FQty',
	'FAuxQty',
	'FPrice',
	'FAuxPrice',
	'FTaxPrice',
	'FAuxTaxPrice',
	'FPriceDiscount',
	'FAuxPriceDiscount',
	'FCess',
	'FAmount',
	'FTaxAmount',
	'FAllAmount',
	'FDate'
];
/** Kingdee stamps a header, never its lines: a write of lines alone moves it too, or no read would see what came of it. */
const movesHeader = (order: string) =>
	`UPDATE dbo.${order} SET FBillNo=FBillNo WHERE FBrNo=@branch AND FInterID=@remote;`;
type PoSqlOptions = { readonly corr: 'FUUID' | 'FTplOrderID'; readonly kis: boolean };
/**
 * Only static template-authored SQL reaches this existing RPC; business values are bound XML/scalars. It creates the
 * SO or PO once by its correlation column (`FUUID`, or `FTplOrderID` on KIS `POOrder` without `FUUID`), or changes its
 * header and lines while it is unaudited and open, as KIS's own 修改 does, against the entries last read.
 */
const orderSql = (direction: Direction, directApprove = false, po?: PoSqlOptions) => {
	const bill = bills[direction];
	const sales = direction === 'sales';
	const kisPurchase = !sales && po?.kis === true;
	const corrCol = sales ? 'FUUID' : (po?.corr ?? 'FUUID');
	const corrExpr = corrCol === 'FUUID' ? 'CAST(@correlation AS uniqueidentifier)' : '@correlation';
	const baseTypes = kisPurchase ? kisPurchaseBatchTypes : batchTypes[direction];
	const headerTypes: Readonly<Record<string, string>> =
		sales && directApprove ? salesDirectApprovedHeaderTypes : baseTypes.header;
	const itemTypes: Readonly<Record<string, string>> = baseTypes.items;
	const immutableHeader = sales
		? directApprove
			? [...immutableSalesHeader, 'FStatus', 'FCheckerID', 'FCheckDate']
			: immutableSalesHeader
		: Object.keys(headerTypes);
	const immutableItems = sales
		? immutableSalesItems
		: kisPurchase
			? immutableKisPurchaseItems
			: Object.keys(itemTypes);
	const lineCount = `(SELECT COUNT(*) FROM dbo.${bill.order}Entry WHERE FBrNO=@branch AND FInterID=@remote)<>(SELECT COUNT(*) FROM @lines)`;
	// a line already there keeps what only Kingdee holds of it: its remark, packaging and pack size
	const written = immutableItems
		.filter((name) => name !== 'FEntryID')
		.concat('FAuxStockAwaitQty' in itemTypes ? ['FAuxStockAwaitQty'] : []);
	const lineDiffers = `EXISTS(SELECT 1 FROM @lines expected WHERE NOT EXISTS(SELECT 1 FROM dbo.${bill.order}Entry actual WHERE actual.FBrNO=@branch AND actual.FInterID=@remote AND ${immutableItems.map((name) => `actual.${q(name)}=expected.${q(name)}`).join(' AND ')}))`;
	const editableHeaderDiffers = `EXISTS(SELECT 1 FROM dbo.${bill.order} actual CROSS JOIN @header expected WHERE actual.FBrNo=@branch AND actual.FInterID=@remote AND (CONVERT(date,actual.FDate)<>CONVERT(date,expected.FDate) OR actual.${bill.party}<>expected.${bill.party} OR actual.FEmpID<>expected.FEmpID OR actual.FDeptID<>expected.FDeptID OR actual.FSettleID<>expected.FSettleID))`;
	const corrMatch = `(${corrCol}=${corrExpr} OR (@prev_fid IS NOT NULL AND FInterID=@prev_fid AND (${corrCol} IS NULL OR LTRIM(RTRIM(CONVERT(varchar(36),${corrCol})))='')))`;
	return `SET XACT_ABORT ON;
SET LOCK_TIMEOUT 5000;
${requireWriteAccount}
DECLARE @payload xml=CONVERT(xml,@document),@basis xml=CONVERT(xml,@previous_document),@remote int,@prev_fid int,@lock_result int,@created bit=0;
SET @prev_fid=NULLIF(@basis.value('(/order/@fid)[1]','int'),0);
DECLARE @header TABLE (${declaration(headerTypes)});
DECLARE @lines TABLE (${declaration(itemTypes)});
INSERT INTO @header SELECT ${xmlValues(headerTypes)} FROM @payload.nodes('/order/header') AS source(item);
INSERT INTO @lines SELECT ${xmlValues(itemTypes)} FROM @payload.nodes('/order/items/item') AS source(item);
IF (SELECT COUNT(*) FROM @header)<>1 OR (SELECT COUNT(*) FROM @lines) NOT BETWEEN 1 AND 200 ${fail('Incomplete source order')}
IF EXISTS(SELECT FEntryID FROM @lines GROUP BY FEntryID HAVING COUNT(*)<>1) ${fail('Duplicate source order line')}
IF EXISTS(SELECT 1 FROM @header WHERE FBrNo<>@branch) ${fail('Source branch mismatch')}
EXEC @lock_result=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=5000;
IF @lock_result NOT IN (0,1) ${moved}
IF (SELECT COUNT(*) FROM dbo.${bill.order} WHERE FBrNo=@branch AND ${corrCol}=${corrExpr})>1 ${fail('Ambiguous source correlation')}
SELECT @remote=FInterID FROM dbo.${bill.order} WITH (UPDLOCK,HOLDLOCK) WHERE FBrNo=@branch AND ${corrCol}=${corrExpr};
IF @remote IS NULL AND @prev_fid IS NOT NULL
 SELECT @remote=FInterID FROM dbo.${bill.order} WITH (UPDLOCK,HOLDLOCK) WHERE FBrNo=@branch AND FInterID=@prev_fid AND (${corrCol} IS NULL OR LTRIM(RTRIM(CONVERT(varchar(36),${corrCol})))='');
IF @remote IS NULL BEGIN
 IF EXISTS(SELECT 1 FROM dbo.${bill.order} actual WITH (UPDLOCK,HOLDLOCK) JOIN @header expected ON actual.FBillNo=expected.FBillNo WHERE actual.FBrNo=@branch) ${fail('Source document number is already in use')}
 IF EXISTS(SELECT 1 FROM @header expected WHERE NOT EXISTS(SELECT 1 FROM dbo.${bill.parties} WHERE FItemID=expected.${bill.party} AND FDeleted=0) OR NOT EXISTS(SELECT 1 FROM dbo.t_Settle WHERE FItemID=expected.FSettleID AND FDeleted=0) OR NOT EXISTS(SELECT 1 FROM dbo.t_Emp WHERE FItemID=expected.FEmpID AND FDeleted=0) OR NOT EXISTS(SELECT 1 FROM dbo.t_Department WHERE FItemID=expected.FDeptID AND FDeleted=0)${sales && directApprove ? ' OR NOT EXISTS(SELECT 1 FROM dbo.t_User WHERE FUserID=expected.FCheckerID)' : ''}) ${fail('Source order master data is unavailable')}
 IF EXISTS(SELECT 1 FROM @lines expected WHERE NOT EXISTS(SELECT 1 FROM dbo.t_Item item JOIN dbo.t_ICItem detail ON detail.FItemID=item.FItemID WHERE item.FItemID=expected.FItemID AND item.FItemClassID=4 AND item.FDetail=1 AND item.FDeleted=0 AND item.FUnUsed=0 AND detail.FDeleted=0 AND detail.FUnitID=expected.FUnitID)) ${fail('Source item or base unit changed')}
 UPDATE dbo.ICMaxNum WITH (UPDLOCK,ROWLOCK) SET FMaxNum=FMaxNum+1 WHERE FTableName='${bill.order}';
 IF @@ROWCOUNT<>1 ${fail('Source allocator must identify exactly one row')}
 SELECT @remote=FMaxNum FROM dbo.ICMaxNum WHERE FTableName='${bill.order}';
 IF @remote IS NULL OR @remote<=0 OR EXISTS(SELECT 1 FROM dbo.${bill.order} WHERE FBrNo=@branch AND FInterID=@remote) ${fail('Source allocation is invalid')}
 INSERT INTO dbo.${bill.order} (FInterID,${corrCol},${columns(headerTypes)}) SELECT @remote,${corrExpr},${columns(headerTypes)} FROM @header;
 INSERT INTO dbo.${bill.order}Entry (FInterID,FBrNO,${columns(itemTypes)}) SELECT @remote,@branch,${columns(itemTypes)} FROM @lines;
 SET @created=1;
END;
IF @remote IS NULL OR NOT EXISTS(SELECT 1 FROM dbo.${bill.order} WHERE FBrNo=@branch AND FInterID=@remote AND ${corrMatch}) ${fail('Source correlation was not preserved')}
IF @created=0 AND ${editableHeaderDiffers} BEGIN
 IF EXISTS(SELECT 1 FROM dbo.${bill.order} WHERE FBrNo=@branch AND FInterID=@remote AND (ISNULL(FCheckerID,0)<>0 OR FCancellation<>0 OR FClosed<>0 OR FStatus<>0${sales ? ' OR ISNULL(FChangeMark,0)<>0' : ''})) ${fail('Kingdee changes order header only while the order is unaudited and open')}
 IF EXISTS(SELECT 1 FROM dbo.ICStockBillEntry WHERE FSourceTranType=${bill.type} AND FSourceInterId=@remote) OR EXISTS(SELECT 1 FROM dbo.${bill.invoice}Entry WHERE FSourceTranType=${bill.type} AND FSourceInterId=@remote) ${fail('Kingdee changes order header only while the order has no linked deliveries or invoices')}
 IF EXISTS(SELECT 1 FROM @header expected WHERE NOT EXISTS(SELECT 1 FROM dbo.${bill.parties} WHERE FItemID=expected.${bill.party} AND FDeleted=0) OR NOT EXISTS(SELECT 1 FROM dbo.t_Settle WHERE FItemID=expected.FSettleID AND FDeleted=0) OR NOT EXISTS(SELECT 1 FROM dbo.t_Emp WHERE FItemID=expected.FEmpID AND FDeleted=0) OR NOT EXISTS(SELECT 1 FROM dbo.t_Department WHERE FItemID=expected.FDeptID AND FDeleted=0)) ${fail('Source order master data is unavailable')}
 UPDATE actual SET FDate=expected.FDate,${bill.party}=expected.${bill.party},FEmpID=expected.FEmpID,FDeptID=expected.FDeptID,FSettleID=expected.FSettleID,FSettleDate=expected.FSettleDate FROM dbo.${bill.order} actual CROSS JOIN @header expected WHERE actual.FBrNo=@branch AND actual.FInterID=@remote;
END;
IF ${lineCount} OR ${lineDiffers} BEGIN
 IF EXISTS(SELECT 1 FROM dbo.${bill.order} WHERE FBrNo=@branch AND FInterID=@remote AND (ISNULL(FCheckerID,0)<>0 OR FCancellation<>0 OR FClosed<>0 OR FStatus<>0${sales ? ' OR ISNULL(FChangeMark,0)<>0' : ''})) ${fail('Kingdee changes order lines in place only while the order is unaudited and open')}
 DECLARE @read TABLE (FEntryID int NOT NULL,FItemID int NOT NULL,FQty decimal(28,10) NOT NULL,FAmount decimal(28,10) NOT NULL);
 INSERT INTO @read SELECT item.value('(@FEntryID)[1]','int'),item.value('(@FItemID)[1]','int'),item.value('(@FQty)[1]','decimal(28,10)'),item.value('(@FAmount)[1]','decimal(28,10)') FROM @basis.nodes('/order/items/item') AS source(item);
 IF (SELECT COUNT(*) FROM dbo.${bill.order}Entry WHERE FBrNO=@branch AND FInterID=@remote)<>(SELECT COUNT(*) FROM @read) OR EXISTS(SELECT 1 FROM @read expected WHERE NOT EXISTS(SELECT 1 FROM dbo.${bill.order}Entry actual WHERE actual.FBrNO=@branch AND actual.FInterID=@remote AND actual.FEntryID=expected.FEntryID AND actual.FItemID=expected.FItemID AND actual.FQty=expected.FQty AND actual.FAmount=expected.FAmount)) ${moved}
 DELETE actual FROM dbo.${bill.order}Entry actual WHERE actual.FBrNO=@branch AND actual.FInterID=@remote AND NOT EXISTS(SELECT 1 FROM @lines target WHERE target.FEntryID=actual.FEntryID);
 UPDATE actual SET ${written.map((name) => `${q(name)}=target.${q(name)}`).join(',')} FROM dbo.${bill.order}Entry actual JOIN @lines target ON target.FEntryID=actual.FEntryID WHERE actual.FBrNO=@branch AND actual.FInterID=@remote;
 INSERT INTO dbo.${bill.order}Entry (FInterID,FBrNO,${columns(itemTypes)}) SELECT @remote,@branch,${columns(itemTypes)} FROM @lines target WHERE NOT EXISTS(SELECT 1 FROM dbo.${bill.order}Entry actual WHERE actual.FBrNO=@branch AND actual.FInterID=@remote AND actual.FEntryID=target.FEntryID);
 ${movesHeader(bill.order)}
END;
IF NOT EXISTS(SELECT 1 FROM dbo.${bill.order} actual CROSS JOIN @header expected WHERE actual.FBrNo=@branch AND actual.FInterID=@remote AND (actual.${corrCol}=${corrExpr} OR (@prev_fid=@remote AND (actual.${corrCol} IS NULL OR LTRIM(RTRIM(CONVERT(varchar(36),actual.${corrCol})))=''))) AND ${immutableHeader
		.map((name) => {
			const same =
				name === 'FBrNo' || name === 'FBillNo' || name === 'FVersionNo'
					? sameText(`actual.${q(name)}`, `expected.${q(name)}`)
					: `actual.${q(name)}=expected.${q(name)}`;
			// an order written earlier keeps the header Kingdee gave it; only the terms it mirrors must still agree
			if (ownedHeader.includes(name)) return same;
			if (name === 'FDate')
				return `((${same}) OR (@created=0 AND CONVERT(date,actual.FDate)=CONVERT(date,expected.FDate)))`;
			return `(@created=0 OR (${same}))`;
		})
		.join(' AND ')}) ${fail('Source order header differs from the submission')}
IF ${lineCount} ${fail('Source order line count differs from the submission')}
IF ${lineDiffers} ${fail('Source order lines differ from the submission')}
SELECT CONVERT(varchar(32),@remote) AS remote,@fingerprint AS hash;`;
};
export const sourceOrderSql = orderSql('sales');
export const directApprovedSalesOrderSql = orderSql('sales', true);
export const purchaseOrderSql = orderSql('purchasing');
export const purchaseOrderKisSql = orderSql('purchasing', false, {
	corr: 'FTplOrderID',
	kis: true
});
const purchaseOrderUuidKisSql = orderSql('purchasing', false, { corr: 'FUUID', kis: true });
const purchaseOrderTplMinimalSql = orderSql('purchasing', false, {
	corr: 'FTplOrderID',
	kis: false
});
/** The entries last read, which a line replacement must still find (carries `fid` for NULL-FUUID orders). */
const lineBasis = (previous: NonNullable<OrderPayload['previous']>) =>
	`<order fid="${escape(previous.source_id)}"><items>${previous.lines.map((line) => `<item FEntryID="${escape(line.entry)}" FItemID="${escape(line.item)}" FQty="${escape(line.quantity)}" FAmount="${escape(line.net)}"/>`).join('')}</items></order>`;

/** Creates the SO or PO, unaudited unless the ledger approves orders directly, or changes it; polling observes source approval. */
export const submitOrder = Effect.fnUntraced(function* (
	payload: OrderPayload,
	ctx: DatabaseContext & { readonly configuration: unknown }
) {
	const sales = payload.direction === 'sales';
	yield* Effect.try({ try: () => sourceEntryIds(payload), catch: failure });
	const target = kingdeeWriteTarget(ctx.configuration);
	if (target === null)
		return yield* new SourceRowInvalid({
			column: 'writeAccount',
			reason: 'This Kingdee connection is not set up to write orders.'
		});
	if (
		payload.write_target?.account !== target.account ||
		payload.write_target?.branch !== target.branch
	)
		return yield* new SourceRowInvalid({
			column: 'writeAccount',
			reason: 'The order was not authorized for the configured Kingdee account and branch'
		});
	const config = yield* decode(Configuration, ctx.configuration).pipe(
		Effect.mapError(
			() =>
				new SourceRowInvalid({
					column: 'configuration',
					reason:
						'The Kingdee connection is missing its biller, currencies or payment terms. Fill them in under Settings, Integrations, Kingdee.'
				})
		)
	);
	const currencies = yield* decodeJson(Currencies, config.currencyBindings);
	const rules = yield* decodeJson(SettlementRules, config.settlementRules);
	const selected = yield* Effect.try({
		try: () => {
			const owner = payload.owner_binding;
			if (owner === undefined)
				return invalid(
					'owner',
					'The order owner needs a source employee and department binding in their profile'
				);
			const person = {
				employeeId: sourceInteger(owner.employeeId, 'kingdee_employee_id'),
				departmentId: sourceInteger(owner.departmentId, 'kingdee_department_id')
			};
			const denomination = currencies[payload.currency];
			// an amendment leaves the header, and the due date a rule would set on it, as Kingdee has it
			const rule =
				rules[payload.payment_terms] ??
				(payload.previous?.audited ? { creditDays: 0, fromMonthEnd: false } : undefined);
			const billerId = owner.billerId
				? sourceInteger(owner.billerId, 'kingdee_biller_id')
				: sourceInteger(config.billerId, 'billerId');
			const directApprove = sales && !payload.previous && config.directApproveOrders === true;
			const approverId = directApprove
				? config.approverId?.trim()
					? sourceInteger(config.approverId.trim(), 'approverId')
					: billerId
				: undefined;
			const bases = Object.entries(currencies).filter(([, value]) => value.base);
			if (denomination === undefined || bases.length !== 1 || bases[0]?.[0] !== config.baseCurrency)
				return invalid(
					'currency',
					'The currency bindings must identify the verified ledger base currency'
				);
			if (rule === undefined)
				return invalid(
					'payment_terms',
					'These payment terms have no credit-day rule. Add one under Settings, Integrations, Kingdee.'
				);
			if (
				payload.lines.length === 0 ||
				payload.lines.length > 200 ||
				new Set(payload.lines.map((line) => line.id)).size !== payload.lines.length
			)
				return invalid('lines', 'A bounded complete set of unique lines is required');
			sourceInteger(payload.party_code, 'party_code');
			for (const line of payload.lines) sourceInteger(line.product_code, 'product_code');
			return { person, billerId, directApprove, approverId, denomination, rule };
		},
		catch: failure
	});
	const correlation =
		payload.previous?.source_uuid ?? (yield* sourceOrderUuid(payload.order_id, payload.key));
	const lookup = yield* query(ctx, {
		op: 'call',
		procedure: { schema: 'sys', name: 'sp_executesql' },
		arguments: {
			stmt: lookupSql(payload.direction),
			params:
				'@items nvarchar(max),@party nvarchar(200),@settlement nvarchar(200),@employee nvarchar(32),@department nvarchar(32),@currency nvarchar(32),@branch nvarchar(20),@correlation nvarchar(36),@write_account nvarchar(73),@source_id varchar(32)',
			items: `<items>${payload.lines.map((line) => `<item id="${escape(line.id)}" item="${escape(line.product_code)}"/>`).join('')}</items>`,
			party: payload.party_code,
			settlement: payload.payment_terms,
			employee: selected.person.employeeId,
			department: selected.person.departmentId,
			currency: selected.denomination.id,
			branch: config.branchNo,
			correlation,
			write_account: target.account,
			source_id: payload.previous?.source_id ?? ''
		},
		max_rows: 1000
	});
	const source = yield* decode(Schema.Array(LookupRow), lookup);
	const bindings = yield* Effect.try({
		try: (): SourceOrderBindings => {
			const one = (kind: string, local = '') => {
				const rows = source.filter((row) => row.kind === kind && row.local === local);
				if (rows.length !== 1 || rows[0] === undefined)
					return invalid(kind, 'Source mapping must identify exactly one active row');
				return rows[0];
			};
			const sourceCurrency = one('currency');
			const rate = BigDecimal.fromStringUnsafe(sourceCurrency.rate);
			if (
				!BigDecimal.isPositive(rate) ||
				(selected.denomination.base && !BigDecimal.equals(rate, BigDecimal.fromBigInt(1n)))
			)
				return invalid('currency', 'Source exchange rate is invalid for this currency binding');
			if (
				payload.previous &&
				!BigDecimal.equals(rate, BigDecimal.fromStringUnsafe(payload.previous.source_exchange_rate))
			)
				return invalid('currency', 'Source exchange rate changed since the previous observation');
			if (
				one('employee').id !== selected.person.employeeId ||
				one('department').id !== selected.person.departmentId
			)
				return invalid('owner', 'Source employee binding changed');
			return {
				branchNo: config.branchNo,
				billerId: selected.billerId,
				employeeId: selected.person.employeeId,
				departmentId: selected.person.departmentId,
				partyId: one('party').id,
				settlementId: one('settlement').id,
				currencyId: sourceCurrency.id,
				baseCurrency: config.baseCurrency,
				rate: new Intl.NumberFormat('en', {
					useGrouping: false,
					minimumFractionDigits: Math.max(0, rate.scale),
					maximumFractionDigits: Math.max(0, rate.scale)
				}).format(numeric(BigDecimal.format(rate))),
				creditDays: selected.rule.creditDays,
				fromMonthEnd: selected.rule.fromMonthEnd,
				...(selected.directApprove && selected.approverId
					? {
							directApprove: {
								checkerId: selected.approverId,
								checkDate: payload.ordered_on
							}
						}
					: {}),
				items: payload.lines.map((line) => {
					const item = one('item', line.id);
					if (item.unit_name !== line.unit)
						return invalid('unit', 'The line unit does not match the source base unit');
					return { itemId: item.id, unitId: item.unit_id };
				})
			};
		},
		catch: failure
	});
	const poSchemaRow = sales ? undefined : source.find((row) => row.kind === 'po_schema');
	if (!sales && poSchemaRow !== undefined && poSchemaRow.id === '')
		return yield* new SourceRowInvalid({
			column: 'FTplOrderID',
			reason: 'Kingdee POOrder lacks both FUUID and FTplOrderID correlation columns'
		});
	const poCorr: 'FUUID' | 'FTplOrderID' =
		poSchemaRow?.id === 'FTplOrderID' ? 'FTplOrderID' : 'FUUID';
	const kisPurchase = !sales && poSchemaRow?.unit_id === 'kis';
	const batch = yield* Effect.try({
		try: () => sourceOrderBatch(payload, bindings, { kisPurchase }),
		catch: failure
	});
	const document = sourceOrderDocument(batch);
	if (document.length > 262144)
		return yield* new SourceRowInvalid({
			column: 'lines',
			reason: 'Source order exceeds its payload bound'
		});
	// an audited SO is amended into a new version; anything else changes its lines in place
	const amend = sales && payload.previous?.audited === true;
	const previousDocument = payload.previous
		? amend
			? previousOrderDocument(payload.previous, bindings.baseCurrency)
			: lineBasis(payload.previous)
		: null;
	if (previousDocument !== null && previousDocument.length > 262144)
		return yield* new SourceRowInvalid({
			column: 'lines',
			reason: 'The previous source contract exceeds its payload bound'
		});
	const fingerprint = sha256_hex(
		payload.previous
			? amendmentFingerprint(payload, batch)
			: JSON.stringify({ order: payload.order_id, header: batch.header, items: batch.items })
	);
	const rawResult = yield* ctx
		.request({
			op: 'call',
			procedure: { schema: 'sys', name: 'sp_executesql' },
			arguments: {
				stmt: amend
					? sourceAmendmentSql
					: sales
						? selected.directApprove
							? directApprovedSalesOrderSql
							: sourceOrderSql
						: poCorr === 'FTplOrderID'
							? kisPurchase
								? purchaseOrderKisSql
								: purchaseOrderTplMinimalSql
							: kisPurchase
								? purchaseOrderUuidKisSql
								: purchaseOrderSql,
				params:
					'@document nvarchar(max),@branch nvarchar(20),@correlation nvarchar(36),@resource nvarchar(255),@fingerprint nvarchar(64),@write_account nvarchar(73),@previous_document nvarchar(max)' +
					(amend
						? ',@source_id nvarchar(32),@source_version nvarchar(30),@source_exchange_rate decimal(28,10),@biller nvarchar(32),@change_cause nvarchar(200),@tax_inclusive bit'
						: ''),
				document,
				branch: config.branchNo,
				correlation,
				resource: `norbital:trade:order:${correlation}`,
				fingerprint,
				write_account: target.account,
				previous_document: previousDocument ?? '<order><items/></order>',
				...(amend && payload.previous
					? {
							// KIS logs one 含税单价 row when the price the order was given on changes
							tax_inclusive: payload.tax_inclusive,
							source_id: payload.previous.source_id,
							source_version: payload.previous.source_version,
							source_exchange_rate: payload.previous.source_exchange_rate,
							biller: selected.billerId,
							change_cause: amendmentCause(
								payload.reference,
								sha256_hex(
									payload.delivery_on
										? JSON.stringify({ lines: payload.lines, delivery_on: payload.delivery_on })
										: JSON.stringify(payload.lines)
								)
							)
						}
					: {})
			},
			transaction: 'serializable',
			max_rows: 1
		})
		.pipe(
			Effect.mapError((err) => {
				if (err._tag !== 'FacilityFailure') return err;
				if (
					err.message.includes('unaudited and open') ||
					err.message.includes('linked deliveries or invoices')
				)
					return new SourceOrderConflict({ reason: 'locked', message: err.message });
				if (err.message.includes('differs from the submission'))
					return new SourceOrderConflict({ reason: 'diverged', message: err.message });
				return err;
			})
		);
	const result = yield* decode(Receipt, rawResult);
	const receipt = result.rows[0];
	if (receipt?.remote === 'moved')
		return yield* new SourceOrderConflict({
			reason: 'moved',
			message: 'Kingdee changed the order while it was being written; it is read again and retried.'
		});
	if (result.rows.length !== 1 || receipt === undefined || receipt.hash !== fingerprint)
		return yield* new SourceRowInvalid({
			column: '$receipt',
			reason: 'Source receipt does not match the submission'
		});
	return receipt.remote;
});

/** One line's entry, with what the order's people note on it: its packaging (`t_Item`) and, on an SO, the PO supplying it. */
export type LineNote = {
	readonly entry: string;
	readonly packaging: string | null;
	readonly purchase_order_no: string | null;
};
/**
 * Kingdee's staff fill these in on an order they have already audited, and Kingdee saves them in place: an amendment
 * would give the order a version for a note.
 */
const orderNotesSql = (direction: Direction) => {
	const { order, notes } = bills[direction];
	return `/* kingdee-order-notes */
SET XACT_ABORT ON;
SET LOCK_TIMEOUT 5000;
${requireWriteAccount}
DECLARE @payload xml=CONVERT(xml,@document),@noted int;
DECLARE @notes TABLE (entry int NOT NULL PRIMARY KEY,packaging int NOT NULL,purchase_order nvarchar(255) NOT NULL);
INSERT INTO @notes SELECT item.value('(@entry)[1]','int'),item.value('(@packaging)[1]','int'),item.value('(@purchase_order)[1]','nvarchar(255)') FROM @payload.nodes('/notes/line') AS source(item);
IF EXISTS(SELECT 1 FROM @notes WHERE packaging<>0 AND packaging NOT IN (SELECT FItemID FROM dbo.t_Item WHERE FItemClassID=3001 AND FDeleted=0 AND FUnUsed=0)) ${fail('Kingdee no longer uses this packaging.')}
${notes.customerOrder === null ? '' : `UPDATE dbo.${order} SET ${notes.customerOrder}=@customer_order WHERE FBrNo=@branch AND FInterID=CAST(@remote AS int) AND @customer_order IS NOT NULL;`}
UPDATE line SET ${notes.packaging}=note.packaging${notes.purchaseOrder === null ? '' : `,${notes.purchaseOrder}=note.purchase_order`} FROM dbo.${order}Entry line JOIN @notes note ON note.entry=line.FEntryID WHERE line.FBrNO=@branch AND line.FInterID=CAST(@remote AS int);
SET @noted=@@ROWCOUNT;
${movesHeader(order)}
SELECT CASE WHEN @noted=(SELECT COUNT(*) FROM @notes) THEN 'noted' ELSE 'moved' END AS outcome;`;
};
export const writeOrderNotes = Effect.fnUntraced(function* (
	ctx: DatabaseContext,
	direction: Direction,
	target: NonNullable<OrderPayload['write_target']>,
	fid: string,
	notes: {
		readonly lines: readonly LineNote[];
		/** The buyer's number for the order, where it changed; `null` takes it off. */
		readonly customer_po_no?: string | null;
	}
) {
	const result = yield* decode(
		Schema.Struct({
			rows: Schema.Tuple([Schema.Struct({ outcome: Schema.Literals(['noted', 'moved']) })])
		}),
		yield* ctx.request({
			op: 'call',
			procedure: { schema: 'sys', name: 'sp_executesql' },
			arguments: {
				stmt: orderNotesSql(direction),
				params:
					'@document nvarchar(max),@branch nvarchar(20),@remote varchar(32),@write_account nvarchar(73),@customer_order nvarchar(255)',
				customer_order:
					notes.customer_po_no === undefined ? null : (notes.customer_po_no ?? NO_CUSTOMER_PO),
				document: `<notes>${notes.lines.map((note) => `<line entry="${escape(note.entry)}" packaging="${escape(note.packaging ?? '0')}" purchase_order="${escape(note.purchase_order_no ?? '')}"/>`).join('')}</notes>`,
				branch: target.branch,
				remote: fid,
				write_account: target.account
			},
			transaction: 'serializable',
			max_rows: 1
		})
	);
	if (result.rows[0].outcome === 'moved')
		return yield* new SourceOrderConflict({
			reason: 'moved',
			message: 'Kingdee changed the order while it was being written; it is read again and retried.'
		});
});

export type KingdeeStatusAction = 'approve' | 'void' | 'close';

export const kingdeeOrderStatusSql = (direction: Direction, action: KingdeeStatusAction) => {
	const bill = bills[direction];
	const sales = direction === 'sales';
	// the order this workspace holds: an SO by its FUUID, a PO by FTplOrderID where KIS's POOrder has no FUUID
	const owned = sales
		? `IF NOT EXISTS(SELECT 1 FROM dbo.SEOrder WITH (UPDLOCK,HOLDLOCK) WHERE FBrNo=@branch AND FInterID=@remote AND ISNULL(FChangeMark,0)=0 AND (FUUID=CAST(@correlation AS uniqueidentifier) OR FUUID IS NULL))`
		: `DECLARE @owned int=0,@owned_sql nvarchar(max)=N'SELECT @n=COUNT(*) FROM dbo.POOrder WITH (UPDLOCK,HOLDLOCK) WHERE FBrNo=@b AND FInterID=@r AND ('+CASE WHEN COL_LENGTH('dbo.POOrder','FUUID') IS NOT NULL THEN N'FUUID=CAST(@c AS uniqueidentifier) OR FUUID IS NULL' ELSE N'FTplOrderID=@c OR ISNULL(FTplOrderID,'''')=''''' END+N')';
EXEC sys.sp_executesql @owned_sql,N'@b nvarchar(20),@r int,@c nvarchar(36),@n int OUTPUT',@b=@branch,@r=@remote,@c=@correlation,@n=@owned OUTPUT;
IF @owned<>1`;
	const transition =
		action === 'approve'
			? `IF NOT EXISTS(SELECT 1 FROM dbo.t_User WHERE FUserID=CAST(@approver AS int)) ${fail('Kingdee approver user was not found in dbo.t_User')}
IF EXISTS(SELECT 1 FROM dbo.${bill.order} WHERE FBrNo=@branch AND FInterID=@remote AND (FCancellation<>0 OR FClosed<>0 OR FStatus=3)) ${fail('Cannot approve a void or closed Kingdee order')}
IF EXISTS(SELECT 1 FROM dbo.${bill.order} WHERE FBrNo=@branch AND FInterID=@remote AND (ISNULL(FCheckerID,0)=0 OR FCheckDate IS NULL OR FCheckDate<CONVERT(datetime,'19010102',112)))
 UPDATE dbo.${bill.order} SET FStatus=1,FCheckerID=CAST(@approver AS int),FCheckDate=CONVERT(datetime,CONVERT(date,@check_date)) WHERE FBrNo=@branch AND FInterID=@remote;`
			: action === 'void'
				? `IF NOT EXISTS(SELECT 1 FROM dbo.${bill.order} WHERE FBrNo=@branch AND FInterID=@remote AND FCancellation<>0) BEGIN
 IF EXISTS(SELECT 1 FROM dbo.${bill.order} WHERE FBrNo=@branch AND FInterID=@remote AND (ISNULL(FCheckerID,0)<>0 OR FStatus<>0 OR FClosed<>0)) ${fail('Only an unaudited open Kingdee order can be voided')}
 IF EXISTS(SELECT 1 FROM dbo.ICStockBillEntry WHERE FSourceTranType=${bill.type} AND FSourceInterId=@remote) OR EXISTS(SELECT 1 FROM dbo.${bill.invoice}Entry WHERE FSourceTranType=${bill.type} AND FSourceInterId=@remote) ${fail('Cannot void a Kingdee order with linked deliveries or invoices')}
 UPDATE dbo.${bill.order} SET FCancellation=1 WHERE FBrNo=@branch AND FInterID=@remote;
END;`
				: `IF EXISTS(SELECT 1 FROM dbo.${bill.order} WHERE FBrNo=@branch AND FInterID=@remote AND FCancellation<>0) ${fail('Cannot close a void Kingdee order')}
IF NOT EXISTS(SELECT 1 FROM dbo.${bill.order} WHERE FBrNo=@branch AND FInterID=@remote AND (FClosed<>0 OR FStatus=3)) BEGIN
 IF EXISTS(SELECT 1 FROM dbo.${bill.order} WHERE FBrNo=@branch AND FInterID=@remote AND (ISNULL(FCheckerID,0)=0 OR FCheckDate IS NULL OR FCheckDate<CONVERT(datetime,'19010102',112))) ${fail('Only an audited Kingdee order can be closed')}
 UPDATE dbo.${bill.order} SET FClosed=1 WHERE FBrNo=@branch AND FInterID=@remote;
 UPDATE dbo.${bill.order}Entry SET FMrpClosed=1 WHERE FBrNO=@branch AND FInterID=@remote;
END;`;
	return `/* kingdee-order-status-${direction}-${action} */
SET XACT_ABORT ON;
SET LOCK_TIMEOUT 5000;
${requireWriteAccount}
DECLARE @remote int=CAST(@source_id AS int),@lock_result int;
EXEC @lock_result=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=5000;
IF @lock_result NOT IN (0,1) ${fail('Kingdee order is busy; retry the status transition')}
${owned} ${fail('The Kingdee order is missing or archived')}
${transition}
SELECT CONVERT(varchar(32),FInterID) AS fid,FBillNo AS reference,FVersionNo AS version,
 FCancellation AS cancelled,CASE WHEN FClosed<>0 OR FStatus=3 THEN 1 ELSE 0 END AS closed,
 CONVERT(varchar(30),FCheckerID) AS checker,CONVERT(varchar(10),FCheckDate,23) AS checked_on,
 CONVERT(varchar(100),CAST(FExchangeRate AS decimal(28,10))) AS exchange_rate
FROM dbo.${bill.order} WHERE FBrNo=@branch AND FInterID=@remote;`;
};

const StatusResultRow = Schema.Struct({
	fid: Schema.Union([Schema.String, Schema.Number]),
	reference: Schema.String,
	version: Schema.String,
	cancelled: Schema.Union([Schema.Boolean, Schema.Number, Schema.String]),
	closed: Schema.Union([Schema.Boolean, Schema.Number, Schema.String]),
	checker: Schema.NullOr(Schema.Union([Schema.String, Schema.Number])),
	checked_on: Schema.NullOr(Schema.String),
	exchange_rate: Schema.Union([Schema.String, Schema.Number])
});

/**
 * What a status transition checks before it writes to Kingdee: the verified writeAccount pin, the configuration, the
 * order's FInterID and the approver. A failure here leaves Kingdee untouched.
 */
export const kingdeeStatusTransition = Effect.fnUntraced(function* (
	input: {
		readonly order_id: string;
		readonly key: string;
		readonly direction: Direction;
		readonly fid: string;
		readonly action: KingdeeStatusAction;
		readonly check_date: string;
		readonly biller_override?: string | null;
		readonly write_target: { readonly account: string; readonly branch: string };
	},
	configuration: unknown
) {
	const target = kingdeeWriteTarget(configuration);
	if (target === null)
		return yield* new SourceRowInvalid({
			column: 'writeAccount',
			reason: 'This Kingdee connection is not set up to write orders.'
		});
	if (input.write_target.account !== target.account || input.write_target.branch !== target.branch)
		return yield* new SourceRowInvalid({
			column: 'writeAccount',
			reason: 'The order was not authorized for the configured Kingdee account and branch'
		});
	const rawConfig = yield* decode(
		Schema.Struct({
			branchNo: Schema.NonEmptyString.check(Schema.isMaxLength(20)),
			billerId: Schema.optionalKey(Schema.NullOr(Schema.String)),
			approverId: Schema.optionalKey(Schema.NullOr(Schema.String))
		}),
		configuration
	);
	const fid = yield* Effect.try({
		try: () => sourceInteger(input.fid, 'FInterID'),
		catch: failure
	});
	const approver =
		input.action === 'approve'
			? yield* Effect.try({
					try: () => {
						const candidate =
							rawConfig.approverId?.trim() ||
							input.biller_override?.trim() ||
							rawConfig.billerId?.trim() ||
							'';
						return sourceInteger(candidate, 'approverId');
					},
					catch: failure
				})
			: '';
	const correlation = yield* sourceOrderUuid(input.order_id, input.key);
	return {
		stmt: kingdeeOrderStatusSql(input.direction, input.action),
		params:
			'@write_account nvarchar(73),@branch nvarchar(20),@source_id varchar(32),@correlation nvarchar(36),@resource nvarchar(255)' +
			(input.action === 'approve' ? ',@approver varchar(32),@check_date varchar(10)' : ''),
		write_account: target.account,
		branch: rawConfig.branchNo,
		source_id: fid,
		correlation,
		resource: `norbital:trade:order:${correlation}`,
		...(input.action === 'approve' ? { approver, check_date: input.check_date.slice(0, 10) } : {})
	};
});

/**
 * Approves (audits), voids (soft-cancels), or closes a Kingdee order, as `kingdeeStatusTransition` checked it. A reply
 * it cannot read fails with its reason: Kingdee may already have applied the transition.
 */
export const transitionKingdeeOrderStatus = Effect.fnUntraced(function* (
	transition: Effect.Success<ReturnType<typeof kingdeeStatusTransition>>,
	ctx: DatabaseContext
) {
	const rows = yield* query(ctx, {
		op: 'call',
		procedure: { schema: 'sys', name: 'sp_executesql' },
		transaction: 'serializable',
		max_rows: 1,
		arguments: transition
	});
	const decoded = yield* decode(Schema.Array(StatusResultRow), rows);
	const row = decoded[0];
	if (!row)
		return yield* new SourceRowInvalid({
			column: '$status',
			reason: 'Kingdee did not return the updated order status'
		});
	const boolFlag = (value: boolean | number | string) =>
		typeof value === 'boolean' ? value : String(value).trim() !== '0';
	const cancelled = boolFlag(row.cancelled);
	const closed = boolFlag(row.closed);
	const checker = row.checker === null ? '0' : String(row.checker).trim();
	const checkedOn =
		row.checked_on && row.checked_on.slice(0, 10) > '1901-01-01'
			? row.checked_on.slice(0, 10)
			: null;
	const status: 'draft' | 'issued' | 'void' = cancelled
		? 'void'
		: checker !== '0' && checkedOn !== null
			? 'issued'
			: 'draft';
	return {
		fid: String(row.fid).trim(),
		reference: row.reference.trim(),
		version: row.version.trim(),
		status,
		closed,
		exchange_rate: String(row.exchange_rate).trim()
	};
});
