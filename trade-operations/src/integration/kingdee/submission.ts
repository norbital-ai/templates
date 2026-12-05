import { importedOrderIdentity } from './order-identity.js';
import { BigDecimal, Effect, Schema } from 'effect';
import { type DatabaseContext, query, SourceRowInvalid, SourceUnavailable } from './polling.js';
import { sha256Hex, numeric } from '../../lib/commercial.js';
import {
	batchTypes,
	kisPurchaseBatchTypes,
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
	settlementRules: Schema.NonEmptyString,
	packagingId: Schema.optionalKey(Schema.NullOr(Schema.String))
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
	return sha256Hex(JSON.stringify(['norbital-kingdee-order-v1', orderId, key])).pipe(
		Effect.map((digest) => {
			const hex = `${digest.slice(0, 12)}8${digest.slice(13, 16)}${((Number.parseInt(digest[16] ?? '0', 16) & 3) | 8).toString(16)}${digest.slice(17, 32)}`;
			return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
		})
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
		? `(SELECT FExchangeRate FROM dbo.${bills[direction].order} WHERE FBrNo=@branch AND FUUID=CAST(@correlation AS uniqueidentifier))`
		: '@po_rate';
	const poSchema = sales
		? ''
		: `\nUNION ALL SELECT 'po_schema','',CASE WHEN COL_LENGTH('dbo.POOrder','FUUID') IS NOT NULL THEN 'FUUID' WHEN COL_LENGTH('dbo.POOrder','FTplOrderID') IS NOT NULL THEN 'FTplOrderID' ELSE '' END,CASE WHEN COL_LENGTH('dbo.POOrderEntry','FCess') IS NOT NULL THEN 'kis' ELSE 'minimal' END,'',''`;
	return `${requireWriteAccount}
DECLARE @lines xml=CONVERT(xml,@items);
${poRate}SELECT 'party' AS kind,'' AS local,CONVERT(varchar(32),FItemID) AS id,'' AS unit_id,'' AS unit_name,'' AS rate FROM dbo.${bills[direction].parties} WHERE FItemID=CAST(@party AS int) AND FDeleted=0
UNION ALL SELECT 'settlement','',CONVERT(varchar(32),FItemID),'','','' FROM dbo.t_Settle WHERE FNumber=@settlement AND FDeleted=0 AND FItemID<>0
UNION ALL SELECT 'employee','',CONVERT(varchar(32),FItemID),'','','' FROM dbo.t_Emp WHERE FItemID=CAST(@employee AS int) AND FDeleted=0
UNION ALL SELECT 'department','',CONVERT(varchar(32),FItemID),'','','' FROM dbo.t_Department WHERE FItemID=CAST(@department AS int) AND FDeleted=0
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
type PoSqlOptions = { readonly corr: 'FUUID' | 'FTplOrderID'; readonly kis: boolean };
/**
 * Only static template-authored SQL reaches this existing RPC; business values are bound XML/scalars. It creates the
 * SO or PO once by its correlation column (`FUUID`, or `FTplOrderID` on KIS `POOrder` without `FUUID`), or replaces its
 * lines while it is unaudited and open, as KIS's own 修改 does, against the entries last read.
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
	const lineDiffers = `EXISTS(SELECT 1 FROM @lines expected WHERE NOT EXISTS(SELECT 1 FROM dbo.${bill.order}Entry actual WHERE actual.FBrNO=@branch AND actual.FInterID=@remote AND ${immutableItems.map((name) => `actual.${q(name)}=expected.${q(name)}`).join(' AND ')}${sales ? ` AND ((expected.FEntrySelfS0172='' AND (actual.FEntrySelfS0172 IS NULL OR CONVERT(nvarchar(100),actual.FEntrySelfS0172) IN ('','0'))) OR (expected.FEntrySelfS0172<>'' AND ${sameText('actual.FEntrySelfS0172', 'expected.FEntrySelfS0172')}))` : ''}))`;
	return `SET XACT_ABORT ON;
SET LOCK_TIMEOUT 5000;
${requireWriteAccount}
DECLARE @payload xml=CONVERT(xml,@document),@remote int,@lock_result int,@created bit=0;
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
IF @remote IS NULL BEGIN
 IF EXISTS(SELECT 1 FROM dbo.${bill.order} actual WITH (UPDLOCK,HOLDLOCK) JOIN @header expected ON actual.FBillNo=expected.FBillNo WHERE actual.FBrNo=@branch) ${fail('Source document number is already in use')}
 IF EXISTS(SELECT 1 FROM @header expected WHERE NOT EXISTS(SELECT 1 FROM dbo.${bill.parties} WHERE FItemID=expected.${bill.party} AND FDeleted=0) OR NOT EXISTS(SELECT 1 FROM dbo.t_Settle WHERE FItemID=expected.FSettleID AND FDeleted=0) OR NOT EXISTS(SELECT 1 FROM dbo.t_Emp WHERE FItemID=expected.FEmpID AND FDeleted=0) OR NOT EXISTS(SELECT 1 FROM dbo.t_Department WHERE FItemID=expected.FDeptID AND FDeleted=0)${sales && directApprove ? ' OR NOT EXISTS(SELECT 1 FROM dbo.t_User WHERE FUserID=expected.FCheckerID)' : ''}) ${fail('Source order master data is unavailable')}
 IF EXISTS(SELECT 1 FROM @lines expected WHERE NOT EXISTS(SELECT 1 FROM dbo.t_Item item JOIN dbo.t_ICItem detail ON detail.FItemID=item.FItemID WHERE item.FItemID=expected.FItemID AND item.FItemClassID=4 AND item.FDetail=1 AND item.FDeleted=0 AND item.FUnUsed=0 AND detail.FDeleted=0 AND detail.FUnitID=expected.FUnitID)) ${fail('Source item or base unit changed')}
${sales ? ` IF EXISTS(SELECT 1 FROM @lines expected WHERE expected.FEntrySelfS0172<>'' AND NOT EXISTS(SELECT 1 FROM dbo.t_Item WHERE FItemID=CAST(expected.FEntrySelfS0172 AS int) AND FItemClassID=3001 AND FDeleted=0 AND FUnUsed=0)) ${fail('Source packaging is unavailable')}\n` : ''} UPDATE dbo.ICMaxNum WITH (UPDLOCK,ROWLOCK) SET FMaxNum=FMaxNum+1 WHERE FTableName='${bill.order}';
 IF @@ROWCOUNT<>1 ${fail('Source allocator must identify exactly one row')}
 SELECT @remote=FMaxNum FROM dbo.ICMaxNum WHERE FTableName='${bill.order}';
 IF @remote IS NULL OR @remote<=0 OR EXISTS(SELECT 1 FROM dbo.${bill.order} WHERE FBrNo=@branch AND FInterID=@remote) ${fail('Source allocation is invalid')}
 INSERT INTO dbo.${bill.order} (FInterID,${corrCol},${columns(headerTypes)}) SELECT @remote,${corrExpr},${columns(headerTypes)} FROM @header;
 INSERT INTO dbo.${bill.order}Entry (FInterID,FBrNO,${columns(itemTypes)}) SELECT @remote,@branch,${columns(itemTypes)} FROM @lines;
 SET @created=1;
END;
IF (SELECT COUNT(*) FROM dbo.${bill.order} WHERE FBrNo=@branch AND ${corrCol}=${corrExpr})<>1 ${fail('Source correlation was not preserved')}
IF ${lineCount} OR ${lineDiffers} BEGIN
 IF EXISTS(SELECT 1 FROM dbo.${bill.order} WHERE FBrNo=@branch AND FInterID=@remote AND (ISNULL(FCheckerID,0)<>0 OR FCancellation<>0 OR FClosed<>0 OR FStatus<>0${sales ? ' OR ISNULL(FChangeMark,0)<>0' : ''})) ${fail('Kingdee changes order lines in place only while the order is unaudited and open')}
 DECLARE @basis xml=CONVERT(xml,@previous_document);
 DECLARE @read TABLE (FEntryID int NOT NULL,FItemID int NOT NULL,FQty decimal(28,10) NOT NULL,FAmount decimal(28,10) NOT NULL);
 INSERT INTO @read SELECT item.value('(@FEntryID)[1]','int'),item.value('(@FItemID)[1]','int'),item.value('(@FQty)[1]','decimal(28,10)'),item.value('(@FAmount)[1]','decimal(28,10)') FROM @basis.nodes('/order/items/item') AS source(item);
 IF (SELECT COUNT(*) FROM dbo.${bill.order}Entry WHERE FBrNO=@branch AND FInterID=@remote)<>(SELECT COUNT(*) FROM @read) OR EXISTS(SELECT 1 FROM @read expected WHERE NOT EXISTS(SELECT 1 FROM dbo.${bill.order}Entry actual WHERE actual.FBrNO=@branch AND actual.FInterID=@remote AND actual.FEntryID=expected.FEntryID AND actual.FItemID=expected.FItemID AND actual.FQty=expected.FQty AND actual.FAmount=expected.FAmount)) ${moved}
 DELETE FROM dbo.${bill.order}Entry WHERE FBrNO=@branch AND FInterID=@remote;
 INSERT INTO dbo.${bill.order}Entry (FInterID,FBrNO,${columns(itemTypes)}) SELECT @remote,@branch,${columns(itemTypes)} FROM @lines;
END;
IF NOT EXISTS(SELECT 1 FROM dbo.${bill.order} actual CROSS JOIN @header expected WHERE actual.FBrNo=@branch AND actual.FInterID=@remote AND actual.${corrCol}=${corrExpr} AND ${immutableHeader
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
/** The entries last read, which a line replacement must still find. */
const lineBasis = (previous: NonNullable<OrderPayload['previous']>) =>
	`<order><items>${previous.lines.map((line) => `<item FEntryID="${escape(line.entry)}" FItemID="${escape(line.item)}" FQty="${escape(line.quantity)}" FAmount="${escape(line.net)}"/>`).join('')}</items></order>`;

/** Creates the SO or PO as an unaudited draft, or changes its lines; polling observes source approval. */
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
			reason:
				'Kingdee is read-only until the destination account and recovery fork are verified for order writes'
		});
	if (
		payload.write_target?.account !== target.account ||
		payload.write_target?.branch !== target.branch
	)
		return yield* new SourceRowInvalid({
			column: 'writeAccount',
			reason: 'The order was not authorized for the configured Kingdee account and branch'
		});
	const config = yield* decode(Configuration, ctx.configuration);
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
			const rule = rules[payload.payment_terms];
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
					'The source settlement code needs an explicit credit-day rule'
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
				'@items nvarchar(max),@party nvarchar(200),@settlement nvarchar(200),@employee nvarchar(32),@department nvarchar(32),@currency nvarchar(32),@branch nvarchar(20),@correlation nvarchar(36),@write_account nvarchar(73)',
			items: `<items>${payload.lines.map((line) => `<item id="${escape(line.id)}" item="${escape(line.product_code)}"/>`).join('')}</items>`,
			party: payload.party_code,
			settlement: payload.payment_terms,
			employee: selected.person.employeeId,
			department: selected.person.departmentId,
			currency: selected.denomination.id,
			branch: config.branchNo,
			correlation,
			write_account: target.account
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
				packagingId: config.packagingId ? sourceInteger(config.packagingId, 'packagingId') : '',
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
	const fingerprint = yield* sha256Hex(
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
								yield* sha256Hex(JSON.stringify(payload.lines))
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
				if (err.message.includes('unaudited and open'))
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
