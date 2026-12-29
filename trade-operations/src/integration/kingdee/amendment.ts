import { BigDecimal } from 'effect';
import { requireWriteAccount } from './sql.js';
import { awaitsAudit, bills, unauditedDelivery, type Direction } from './bills.js';
import { batchTypes, escape, type OrderPayload, type SourceOrderBatch } from './order-batch.js';
import { formatDecimal } from './polling.js';
import { currencyDigits } from '../../service/quantities/+service.js';

export const q = (name: string) => `[${name}]`;
export const declaration = (types: Readonly<Record<string, string>>) =>
	Object.entries(types)
		.map(([name, type]) => `${q(name)} ${type} NOT NULL`)
		.join(',');
export const xmlValues = (types: Readonly<Record<string, string>>) =>
	Object.entries(types)
		.map(([name, type]) => `item.value('(@${name})[1]','${type}')`)
		.join(',');
/**
 * Refusals the order writer tells apart: `locked`, Kingdee holds the order in a state that takes no such change;
 * `diverged`, the order Kingdee holds is not the one sent. The driver passes on only the text of a raise, so the code
 * goes in front of it.
 */
export type RefusalCode = 'locked' | 'diverged';
export const fail = (message: string, code?: RefusalCode) =>
	`BEGIN RAISERROR('${code === undefined ? '' : `[${code}] `}${message}',16,1); RETURN; END;`;
/** The code a raise carries, and its text without it: `null` for one with no code. */
export const refusalOf = (
	raised: string
): { readonly code: RefusalCode; readonly message: string } | null => {
	const [mark, code] = /\[(locked|diverged)\] /.exec(raised) ?? [];
	return mark !== undefined && (code === 'locked' || code === 'diverged')
		? { code, message: raised.replace(mark, '') }
		: null;
};
/** A race with another Kingdee writer: no RAISERROR (the driver reports those as refusals); the writer reads again and retries. */
export const moved = `BEGIN SELECT 'moved' AS remote,@fingerprint AS hash; RETURN; END;`;
export const sameText = (left: string, right: string) =>
	`CONVERT(nvarchar(max),${left}) COLLATE Latin1_General_BIN2=CONVERT(nvarchar(max),${right}) COLLATE Latin1_General_BIN2 AND DATALENGTH(CONVERT(nvarchar(max),${left}))=DATALENGTH(CONVERT(nvarchar(max),${right}))`;
/** A decimal as KIS logs it in ICOrderAlter: no trailing zeros (`10.0000000000` → `10`), at compatibility level 100. */
const plain = (value: string) =>
	`REPLACE(RTRIM(REPLACE(REPLACE(RTRIM(REPLACE(CONVERT(varchar(40),${value}),'0',' ')),' ','0'),'.',' ')),' ','.')`;
export const amendmentCause = (reference: string, fingerprint: string) =>
	`Order ${reference} [${fingerprint.slice(0, 16)}]`;
const logText = (value: string, column: string) =>
	`LEFT(CONVERT(nvarchar(max),${value}),COALESCE((SELECT capacity FROM @log_limits WHERE name=N'${column}'),2147483647))`;

export const salesAmounts = [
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
	'FTaxAmt'
] as const;
const purchaseAmounts = [
	'FQty',
	'FAuxQty',
	'FAuxPrice',
	'FPrice',
	'FAuxTaxPrice',
	'FTaxPrice',
	'FPriceDiscount',
	'FAuxPriceDiscount',
	'FTaxRate',
	'FCess',
	'FAmount',
	'FTaxAmount',
	'FAllAmount'
] as const;

const noticeQty = (alias: string) =>
	`ISNULL((SELECT SUM(n.FQty) FROM dbo.SEOutStockEntry n WHERE n.FSourceTranType=81 AND n.FSourceInterId=${alias}.FInterID AND n.FItemID=${alias}.FItemID AND (ISNULL(n.FSourceEntryID,0)=0 OR n.FSourceEntryID=${alias}.FEntryID)),0)`;
const linkedLine = (direction: Direction, alias: string) =>
	direction === 'sales'
		? `EXISTS(SELECT 1 FROM dbo.ICStockBillEntry d JOIN dbo.ICStockBill h ON h.FInterID=d.FInterID WHERE h.FTranType=21 AND ((d.FSourceTranType=81 AND d.FSourceInterId=${alias}.FInterID AND d.FSourceEntryID=${alias}.FEntryID) OR (d.FOrderInterID=${alias}.FInterID AND d.FItemID=${alias}.FItemID AND (ISNULL(d.FOrderEntryID,0)=0 OR d.FOrderEntryID=${alias}.FEntryID)))) OR EXISTS(SELECT 1 FROM dbo.SEOutStockEntry n WHERE n.FSourceTranType=81 AND n.FSourceInterId=${alias}.FInterID AND n.FItemID=${alias}.FItemID AND (ISNULL(n.FSourceEntryID,0)=0 OR n.FSourceEntryID=${alias}.FEntryID)) OR EXISTS(SELECT 1 FROM dbo.ICSaleEntry i WHERE i.FSourceTranType=81 AND i.FSourceInterId=${alias}.FInterID AND i.FSourceEntryID=${alias}.FEntryID)`
		: `EXISTS(SELECT 1 FROM dbo.ICStockBillEntry d JOIN dbo.ICStockBill h ON h.FInterID=d.FInterID WHERE h.FTranType=1 AND ((d.FSourceTranType=71 AND d.FSourceInterId=${alias}.FInterID AND d.FSourceEntryID=${alias}.FEntryID) OR (d.FOrderInterID=${alias}.FInterID AND d.FItemID=${alias}.FItemID))) OR EXISTS(SELECT 1 FROM dbo.ICPurchaseEntry i WHERE i.FSourceTranType=71 AND i.FSourceInterId=${alias}.FInterID AND i.FSourceEntryID=${alias}.FEntryID)`;
const linkedOrder = (direction: Direction) =>
	direction === 'sales'
		? `EXISTS(SELECT 1 FROM dbo.ICStockBillEntry d JOIN dbo.ICStockBill h ON h.FInterID=d.FInterID WHERE h.FTranType=21 AND ((d.FSourceTranType=81 AND d.FSourceInterId=@remote) OR d.FOrderInterID=@remote)) OR EXISTS(SELECT 1 FROM dbo.SEOutStockEntry n WHERE n.FSourceTranType=81 AND n.FSourceInterId=@remote) OR EXISTS(SELECT 1 FROM dbo.ICSaleEntry i WHERE i.FSourceTranType=81 AND i.FSourceInterId=@remote)`
		: `EXISTS(SELECT 1 FROM dbo.ICStockBillEntry d JOIN dbo.ICStockBill h ON h.FInterID=d.FInterID WHERE h.FTranType=1 AND ((d.FSourceTranType=71 AND d.FSourceInterId=@remote) OR d.FOrderInterID=@remote)) OR EXISTS(SELECT 1 FROM dbo.ICPurchaseEntry i WHERE i.FSourceTranType=71 AND i.FSourceInterId=@remote)`;

/** The lines the amendment expects to find, as last read: a concurrent Kingdee change retries the amendment. */
export function previousOrderDocument(
	previous: NonNullable<OrderPayload['previous']>,
	baseCurrency: string
) {
	const digits = currencyDigits(baseCurrency);
	return `<previous>${previous.lines
		.map((line) => {
			const values = {
				entry: line.entry,
				item: line.item,
				unit: line.unit,
				quantity: line.quantity,
				exclusive: line.exclusive,
				inclusive: line.inclusive,
				tax_rate: line.tax_rate,
				net: line.net,
				tax: line.tax,
				total: line.total,
				...(line.delivery_on ? { delivery_on: line.delivery_on } : {}),
				standard_total: formatDecimal(
					BigDecimal.scale(
						BigDecimal.round(
							BigDecimal.multiply(
								BigDecimal.fromStringUnsafe(line.total),
								BigDecimal.fromStringUnsafe(previous.source_exchange_rate)
							),
							{ scale: digits }
						),
						digits
					)
				)
			};
			return `<line ${Object.entries(values)
				.map(([key, value]) => `${key}="${escape(value)}"`)
				.join(' ')}/>`;
		})
		.join('')}</previous>`;
}

/**
 * Versioned amendment (`订单变更`) for audited Kingdee sales orders (81) and purchase orders (71).
 * Archives the prior version (`FChangeMark=1, FCancellation=1`), updates live header and lines, bumps `FVersionNo`,
 * and records every header and line change in `dbo.ICOrderAlter`.
 */
function orderAmendmentSql(direction: Direction): string {
	const bill = bills[direction];
	const sales = direction === 'sales';
	const { header: headerTypes, items: itemTypes } = batchTypes[direction];
	const added = Object.keys(itemTypes).map(q).join(',');
	const amounts = sales ? salesAmounts : purchaseAmounts;
	const partyCol = bill.party;
	const corrCol = bill.correlation;
	const corrExpr = sales ? 'CAST(@correlation AS uniqueidentifier)' : '@correlation';
	const corrMatch = sales
		? `(${corrCol}=${corrExpr} OR ${corrCol} IS NULL)`
		: `(${corrCol}=${corrExpr} OR ${corrCol} IS NULL OR LTRIM(RTRIM(${corrCol}))='')`;
	const archiveCorrCase = sales ? `WHEN 'FUUID' THEN 'NEWID()'` : `WHEN 'FTplOrderID' THEN ''''''`;
	const entryTable = `${bill.order}Entry`;
	const targetFields = ['FEntryID', 'FItemID', 'FUnitID', ...amounts];
	const targetMatches =
		targetFields.map((name) => `actual.${q(name)}=expected.${q(name)}`).join(' AND ') +
		(sales
			? ' AND CONVERT(date,actual.FDate)=CONVERT(date,expected.FDate) AND CONVERT(date,actual.FAdviceConsignDate)=CONVERT(date,expected.FAdviceConsignDate)'
			: ' AND CONVERT(date,actual.FDate)=CONVERT(date,expected.FDate)');
	const identityHeaderMatches = [
		sameText('actual.[FBrNo]', 'expected.[FBrNo]'),
		sameText('actual.[FBillNo]', 'expected.[FBillNo]'),
		'actual.[FTranType]=expected.[FTranType]'
	].join(' AND ');
	const editableHeaderMatches = [
		`actual.${q(partyCol)}=expected.${q(partyCol)}`,
		'actual.[FCurrencyID]=expected.[FCurrencyID]',
		'CAST(actual.[FExchangeRate] AS decimal(28,10))=expected.[FExchangeRate]',
		'CONVERT(date,actual.[FDate])=CONVERT(date,expected.[FDate])',
		'actual.[FSettleID]=expected.[FSettleID]',
		'actual.[FEmpID]=expected.[FEmpID]',
		'actual.[FDeptID]=expected.[FDeptID]'
	].join(' AND ');
	const priorLineMatch = sales
		? `actual.FQty=expected.quantity AND actual.Fauxqty=expected.quantity AND actual.FAuxPrice=expected.exclusive AND actual.FPrice=expected.exclusive AND actual.FAuxTaxPrice=expected.inclusive AND actual.FTaxPrice=expected.inclusive AND actual.FPriceDiscount=expected.inclusive AND actual.FAuxPriceDiscount=expected.inclusive AND actual.FCESS=expected.tax_rate AND actual.FAmount=expected.net AND actual.FTaxAmt=expected.tax AND actual.FAllAmount=expected.total`
		: `actual.FQty=expected.quantity AND actual.FAuxQty=expected.quantity AND actual.FAuxPrice=expected.exclusive AND actual.FPrice=expected.exclusive AND actual.FAuxTaxPrice=expected.inclusive AND actual.FTaxPrice=expected.inclusive AND actual.FPriceDiscount=expected.inclusive AND actual.FAuxPriceDiscount=expected.inclusive AND actual.FCess=expected.tax_rate AND actual.FAmount=expected.net AND actual.FTaxAmount=expected.tax AND actual.FAllAmount=expected.total`;
	const rateCol = sales ? 'FCESS' : 'FCess';
	const qtyFloor = sales
		? `target.FQty<ISNULL(old.FStockQty,0) OR target.FQty<${noticeQty('old')}`
		: `target.FQty<ISNULL(old.FStockQty,0) OR target.FQty<ISNULL(old.FCommitQty,0)`;
	const updateLineDates = sales
		? ',FDate=target.FDate,FAdviceConsignDate=target.FAdviceConsignDate'
		: ',FDate=target.FDate';
	const insertNewLine = sales
		? `INSERT dbo.${entryTable} (FInterID,FBrNO,${added},FMrpAutoClosed,FPlanMode) SELECT @remote,@branch,${added},1,14036 FROM @lines target WHERE NOT EXISTS(SELECT 1 FROM @previous old WHERE old.entry_id=target.FEntryID);`
		: `INSERT dbo.${entryTable} (FInterID,FBrNO,${added}) SELECT @remote,@branch,${added} FROM @lines target WHERE NOT EXISTS(SELECT 1 FROM @previous old WHERE old.entry_id=target.FEntryID);`;

	return `SET XACT_ABORT ON;
SET LOCK_TIMEOUT 5000;
${requireWriteAccount}
DECLARE @payload xml=CONVERT(xml,@document),@prior xml=CONVERT(xml,@previous_document),@remote int=CAST(@source_id AS int),@today datetime=CONVERT(datetime,CONVERT(date,GETDATE())),@archive int,@lock_result int,@actual_version nvarchar(30),@new_version nvarchar(3),@user nvarchar(255),@sql nvarchar(max),@cols nvarchar(max),@values nvarchar(max);
DECLARE @header TABLE (${declaration(headerTypes)});
DECLARE @lines TABLE (${declaration(itemTypes)});
DECLARE @previous TABLE (entry_id int NOT NULL PRIMARY KEY,item_id int NOT NULL,unit_name nvarchar(200) NOT NULL,quantity decimal(28,10) NOT NULL,exclusive decimal(28,10) NOT NULL,inclusive decimal(28,10) NOT NULL,tax_rate decimal(28,10) NOT NULL,net decimal(28,10) NOT NULL,tax decimal(28,10) NOT NULL,total decimal(28,10) NOT NULL,standard_total decimal(28,10) NOT NULL,delivery_on varchar(10) NOT NULL);
INSERT INTO @header SELECT ${xmlValues(headerTypes)} FROM @payload.nodes('/order/header') AS source(item);
INSERT INTO @lines SELECT ${xmlValues(itemTypes)} FROM @payload.nodes('/order/items/item') AS source(item);
INSERT INTO @previous SELECT item.value('(@entry)[1]','int'),item.value('(@item)[1]','int'),item.value('(@unit)[1]','nvarchar(200)'),item.value('(@quantity)[1]','decimal(28,10)'),item.value('(@exclusive)[1]','decimal(28,10)'),item.value('(@inclusive)[1]','decimal(28,10)'),item.value('(@tax_rate)[1]','decimal(28,10)'),item.value('(@net)[1]','decimal(28,10)'),item.value('(@tax)[1]','decimal(28,10)'),item.value('(@total)[1]','decimal(28,10)'),item.value('(@standard_total)[1]','decimal(28,10)'),ISNULL(item.value('(@delivery_on)[1]','varchar(10)'),'') FROM @prior.nodes('/previous/line') AS source(item);
IF (SELECT COUNT(*) FROM @header)<>1 OR (SELECT COUNT(*) FROM @lines) NOT BETWEEN 1 AND 200 OR (SELECT COUNT(*) FROM @previous) NOT BETWEEN 1 AND 200 ${fail('Incomplete source amendment')}
IF EXISTS(SELECT FEntryID FROM @lines GROUP BY FEntryID HAVING COUNT(*)<>1) ${fail('Duplicate amendment entry identity')}
DECLARE @cause_capacity int=(SELECT CASE WHEN c.max_length=-1 THEN 4000 WHEN t.name IN ('nvarchar','nchar') THEN c.max_length/2 ELSE c.max_length END FROM sys.columns c JOIN sys.types t ON t.user_type_id=c.user_type_id WHERE c.object_id=OBJECT_ID('dbo.ICOrderAlter') AND c.name='FChangeCauses');
IF @cause_capacity IS NULL OR @cause_capacity<19 ${fail('The source change log cannot preserve amendment provenance')}
IF LEN(@change_cause)>@cause_capacity SET @change_cause=LEFT(@change_cause,@cause_capacity-19)+RIGHT(@change_cause,19);
IF @source_version NOT LIKE '[0-9][0-9][0-9]' OR @source_version='999' ${fail('Source version is not amendable')}
SET @new_version=RIGHT('000'+CONVERT(varchar(3),CAST(@source_version AS int)+1),3);
EXEC @lock_result=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=5000;
IF @lock_result NOT IN (0,1) ${moved}
SELECT @actual_version=FVersionNo FROM dbo.${bill.order} WITH (UPDLOCK,HOLDLOCK) WHERE FBrNo=@branch AND FInterID=@remote AND ${corrMatch};
IF @actual_version IS NULL ${fail('The verified source order identity moved or disappeared')}
IF (SELECT COUNT(*) FROM dbo.${bill.order} WHERE FBrNo=@branch AND ${corrCol}=${corrExpr})>1 ${fail('Ambiguous source correlation')}
IF NOT EXISTS(SELECT 1 FROM dbo.${bill.order} actual CROSS JOIN @header expected WHERE actual.FBrNo=@branch AND actual.FInterID=@remote AND ${identityHeaderMatches}) ${fail('Amendments cannot change the source order identity')}
IF EXISTS(SELECT FEntryID FROM dbo.${entryTable} WHERE FBrNO=@branch AND FInterID=@remote GROUP BY FEntryID HAVING COUNT(*)<>1) ${fail('Source entry identities are ambiguous')}
IF @actual_version=@new_version BEGIN
 IF NOT EXISTS(SELECT 1 FROM dbo.${bill.order} actual CROSS JOIN @header expected WHERE actual.FBrNo=@branch AND actual.FInterID=@remote AND ${editableHeaderMatches}) OR (SELECT COUNT(*) FROM dbo.${entryTable} WHERE FBrNO=@branch AND FInterID=@remote)<>(SELECT COUNT(*) FROM @lines) OR EXISTS(SELECT 1 FROM @lines expected WHERE NOT EXISTS(SELECT 1 FROM dbo.${entryTable} actual WHERE actual.FBrNO=@branch AND actual.FInterID=@remote AND ${targetMatches})) ${fail('The amended source order differs from the frozen submission')}
 -- Identity, terms and lines already match. Only the fingerprint suffix survives every log width and display label.
 IF NOT EXISTS(SELECT 1 FROM dbo.ICOrderAlter WHERE FInterID=@remote AND FBillType=${bill.type} AND FVersionNo=@new_version AND RIGHT(RTRIM(FChangeCauses),19)=RIGHT(@change_cause,19)) ${fail('This source version was changed by another amendment')}
 SELECT CONVERT(varchar(32),@remote) AS remote,@fingerprint AS hash; RETURN;
END;
IF @actual_version<>@source_version ${moved}
IF NOT EXISTS(SELECT 1 FROM dbo.${bill.order} WHERE FBrNo=@branch AND FInterID=@remote AND CAST(FExchangeRate AS decimal(28,10))=@source_exchange_rate) ${moved}
IF NOT EXISTS(SELECT 1 FROM dbo.${bill.order} WHERE FBrNo=@branch AND FInterID=@remote AND FCheckerID>0 AND FCheckDate>=CONVERT(datetime,'19010102',112)) ${fail('The source order is no longer audited')}
IF EXISTS(SELECT 1 FROM dbo.${bill.order} head WHERE head.FBrNo=@branch AND head.FInterID=@remote AND (head.FClosed<>0 OR head.FStatus=3) AND ${awaitsAudit(bill, 'head')}) ${fail(unauditedDelivery)}
IF EXISTS(SELECT 1 FROM dbo.${bill.order} WHERE FBrNo=@branch AND FInterID=@remote AND (FCancellation<>0 OR FChangeMark<>0 OR FClosed<>0 OR FStatus=3)) ${fail('The Kingdee order is void, archived or closed.')}
IF (SELECT COUNT(*) FROM dbo.${bill.order} actual CROSS JOIN @header expected WHERE actual.FBrNo=@branch AND actual.FBillNo=expected.FBillNo AND actual.FCancellation=0 AND actual.FChangeMark=0)<>1 ${fail('The source document family has an ambiguous live order')}
IF (SELECT COUNT(*) FROM dbo.${entryTable} WHERE FBrNO=@branch AND FInterID=@remote)<>(SELECT COUNT(*) FROM @previous) OR EXISTS(SELECT 1 FROM @previous expected WHERE NOT EXISTS(SELECT 1 FROM dbo.${entryTable} actual JOIN dbo.t_Item unit ON unit.FItemID=actual.FUnitID AND unit.FItemClassID=7 WHERE actual.FBrNO=@branch AND actual.FInterID=@remote AND actual.FEntryID=expected.entry_id AND actual.FItemID=expected.item_id AND ${sameText('unit.FName', 'expected.unit_name')} AND ${priorLineMatch} AND (expected.delivery_on='' OR CONVERT(varchar(10),actual.FDate,23)=expected.delivery_on))) ${moved}
IF EXISTS(SELECT 1 FROM @lines target JOIN @previous old ON old.entry_id=target.FEntryID WHERE target.FItemID<>old.item_id) ${fail('A changed product requires a new line identity')}
IF EXISTS(SELECT 1 FROM dbo.${entryTable} old JOIN @lines target ON target.FEntryID=old.FEntryID WHERE old.FBrNO=@branch AND old.FInterID=@remote AND old.FUnitID<>target.FUnitID) ${fail('An existing source line cannot change its unit')}
IF EXISTS(SELECT 1 FROM @lines expected WHERE NOT EXISTS(SELECT 1 FROM dbo.t_Item item JOIN dbo.t_ICItem detail ON detail.FItemID=item.FItemID WHERE item.FItemID=expected.FItemID AND item.FItemClassID=4 AND item.FDetail=1 AND item.FDeleted=0 AND item.FUnUsed=0 AND detail.FDeleted=0 AND detail.FUnitID=expected.FUnitID)) ${fail('Source item or base unit changed')}
IF EXISTS(SELECT 1 FROM dbo.${bill.order} actual CROSS JOIN @header expected WHERE actual.FBrNo=@branch AND actual.FInterID=@remote AND ${editableHeaderMatches}) AND (SELECT COUNT(*) FROM dbo.${entryTable} WHERE FBrNO=@branch AND FInterID=@remote)=(SELECT COUNT(*) FROM @lines) AND NOT EXISTS(SELECT 1 FROM @lines expected WHERE NOT EXISTS(SELECT 1 FROM dbo.${entryTable} actual WHERE actual.FBrNO=@branch AND actual.FInterID=@remote AND ${targetMatches})) BEGIN
 SELECT CONVERT(varchar(32),@remote) AS remote,@fingerprint AS hash; RETURN;
END;
IF EXISTS(SELECT 1 FROM dbo.${bill.order} actual CROSS JOIN @header expected WHERE actual.FBrNo=@branch AND actual.FInterID=@remote AND (actual.${q(partyCol)}<>expected.${q(partyCol)} OR actual.FCurrencyID<>expected.FCurrencyID)) AND (${linkedOrder(direction)}) ${fail('Kingdee cannot change party or currency after deliveries or invoices exist', 'locked')}
IF EXISTS(SELECT 1 FROM dbo.${bill.order} actual CROSS JOIN @header expected WHERE actual.FBrNo=@branch AND actual.FInterID=@remote AND ((actual.${q(partyCol)}<>expected.${q(partyCol)} AND NOT EXISTS(SELECT 1 FROM dbo.${bill.parties} WHERE FItemID=expected.${q(partyCol)} AND FDeleted=0)) OR (actual.FCurrencyID<>expected.FCurrencyID AND NOT EXISTS(SELECT 1 FROM dbo.t_Currency WHERE FCurrencyID=expected.FCurrencyID AND FDeleted=0)) OR (actual.FSettleID<>expected.FSettleID AND NOT EXISTS(SELECT 1 FROM dbo.t_Settle WHERE FItemID=expected.FSettleID AND FDeleted=0)) OR (actual.FEmpID<>expected.FEmpID AND NOT EXISTS(SELECT 1 FROM dbo.t_Emp WHERE FItemID=expected.FEmpID AND FDeleted=0)) OR (actual.FDeptID<>expected.FDeptID AND NOT EXISTS(SELECT 1 FROM dbo.t_Department WHERE FItemID=expected.FDeptID AND FDeleted=0)))) ${fail('Source order master data is unavailable')}
IF EXISTS(SELECT 1 FROM dbo.${entryTable} old JOIN @lines target ON target.FEntryID=old.FEntryID WHERE old.FBrNO=@branch AND old.FInterID=@remote AND target.FQty<>old.FQty AND (${qtyFloor})) ${fail('The quantity cannot be less than what Kingdee has shipped or has been told to ship.')}
IF EXISTS(SELECT 1 FROM dbo.${entryTable} old WHERE old.FBrNO=@branch AND old.FInterID=@remote AND NOT EXISTS(SELECT 1 FROM @lines target WHERE target.FEntryID=old.FEntryID) AND (ISNULL(old.FStockQty,0)<>0 OR ${linkedLine(direction, 'old')})) ${fail('A line that has shipped or been invoiced in Kingdee cannot be removed.')}
IF COLUMNPROPERTY(OBJECT_ID('dbo.${entryTable}'),'FDetailID','IsIdentity')<>1 ${fail('The source line allocator has not been verified')}
SELECT @user=FName FROM dbo.t_User WHERE FUserID=CAST(@biller AS int);
IF @user IS NULL OR NOT EXISTS(SELECT 1 FROM sys.columns c JOIN sys.types t ON t.user_type_id=c.user_type_id WHERE c.object_id=OBJECT_ID('dbo.ICOrderAlter') AND c.name='FChangeCauses' AND (c.max_length=-1 OR (t.name IN ('nvarchar','nchar') AND c.max_length>=DATALENGTH(@change_cause)) OR (t.name IN ('varchar','char') AND c.max_length>=DATALENGTH(CONVERT(varchar(max),@change_cause))))) ${fail('The source change log cannot preserve amendment provenance')}
DECLARE @header_changes TABLE (field nvarchar(30) NOT NULL,before_value nvarchar(100) NOT NULL,after_value nvarchar(100) NOT NULL);
INSERT @header_changes SELECT N'${sales ? '客户' : '供应商'}',ISNULL(old_p.FName,CONVERT(nvarchar(100),actual.${q(partyCol)})),ISNULL(new_p.FName,CONVERT(nvarchar(100),expected.${q(partyCol)})) FROM dbo.${bill.order} actual CROSS JOIN @header expected LEFT JOIN dbo.${bill.parties} old_p ON old_p.FItemID=actual.${q(partyCol)} LEFT JOIN dbo.${bill.parties} new_p ON new_p.FItemID=expected.${q(partyCol)} WHERE actual.FBrNo=@branch AND actual.FInterID=@remote AND actual.${q(partyCol)}<>expected.${q(partyCol)};
INSERT @header_changes SELECT N'币别',ISNULL(old_c.FNumber,CONVERT(nvarchar(100),actual.FCurrencyID)),ISNULL(new_c.FNumber,CONVERT(nvarchar(100),expected.FCurrencyID)) FROM dbo.${bill.order} actual CROSS JOIN @header expected LEFT JOIN dbo.t_Currency old_c ON old_c.FCurrencyID=actual.FCurrencyID LEFT JOIN dbo.t_Currency new_c ON new_c.FCurrencyID=expected.FCurrencyID WHERE actual.FBrNo=@branch AND actual.FInterID=@remote AND (actual.FCurrencyID<>expected.FCurrencyID OR CAST(actual.FExchangeRate AS decimal(28,10))<>expected.FExchangeRate);
INSERT @header_changes SELECT N'日期',CONVERT(varchar(10),actual.FDate,23),CONVERT(varchar(10),expected.FDate,23) FROM dbo.${bill.order} actual CROSS JOIN @header expected WHERE actual.FBrNo=@branch AND actual.FInterID=@remote AND CONVERT(date,actual.FDate)<>CONVERT(date,expected.FDate);
INSERT @header_changes SELECT N'结算方式',ISNULL(old_s.FName,CONVERT(nvarchar(100),actual.FSettleID)),ISNULL(new_s.FName,CONVERT(nvarchar(100),expected.FSettleID)) FROM dbo.${bill.order} actual CROSS JOIN @header expected LEFT JOIN dbo.t_Settle old_s ON old_s.FItemID=actual.FSettleID LEFT JOIN dbo.t_Settle new_s ON new_s.FItemID=expected.FSettleID WHERE actual.FBrNo=@branch AND actual.FInterID=@remote AND actual.FSettleID<>expected.FSettleID;
INSERT @header_changes SELECT N'业务员',ISNULL(old_e.FName,CONVERT(nvarchar(100),actual.FEmpID)),ISNULL(new_e.FName,CONVERT(nvarchar(100),expected.FEmpID)) FROM dbo.${bill.order} actual CROSS JOIN @header expected LEFT JOIN dbo.t_Emp old_e ON old_e.FItemID=actual.FEmpID LEFT JOIN dbo.t_Emp new_e ON new_e.FItemID=expected.FEmpID WHERE actual.FBrNo=@branch AND actual.FInterID=@remote AND actual.FEmpID<>expected.FEmpID;
INSERT @header_changes SELECT N'部门',ISNULL(old_d.FName,CONVERT(nvarchar(100),actual.FDeptID)),ISNULL(new_d.FName,CONVERT(nvarchar(100),expected.FDeptID)) FROM dbo.${bill.order} actual CROSS JOIN @header expected LEFT JOIN dbo.t_Department old_d ON old_d.FItemID=actual.FDeptID LEFT JOIN dbo.t_Department new_d ON new_d.FItemID=expected.FDeptID WHERE actual.FBrNo=@branch AND actual.FInterID=@remote AND actual.FDeptID<>expected.FDeptID;
DECLARE @changes TABLE (old_no nvarchar(10) NOT NULL,item_id int NOT NULL,kind nvarchar(10) NOT NULL,field nvarchar(30) NOT NULL,before_value nvarchar(100) NOT NULL,after_value nvarchar(100) NOT NULL);
INSERT @changes SELECT CONVERT(nvarchar(10),target.FEntryID),target.FItemID,N'修改',N'数量',${plain('old.quantity')},${plain('target.FQty')} FROM @lines target JOIN @previous old ON old.entry_id=target.FEntryID WHERE target.FQty<>old.quantity;
INSERT @changes SELECT CONVERT(nvarchar(10),target.FEntryID),target.FItemID,N'修改',N'含税单价',${plain('old.inclusive')},${plain('target.FAuxTaxPrice')} FROM @lines target JOIN @previous old ON old.entry_id=target.FEntryID WHERE (@tax_inclusive=1 AND target.FAuxTaxPrice<>old.inclusive) OR (@tax_inclusive=0 AND target.${sales ? 'Fauxprice' : 'FAuxPrice'}<>old.exclusive);
INSERT @changes SELECT CONVERT(nvarchar(10),target.FEntryID),target.FItemID,N'修改',N'税率(%)',CONVERT(nvarchar(100),CAST(old.tax_rate AS decimal(28,2))),CONVERT(nvarchar(100),CAST(target.${rateCol} AS decimal(28,2))) FROM @lines target JOIN @previous old ON old.entry_id=target.FEntryID WHERE target.${rateCol}<>old.tax_rate;
INSERT @changes SELECT CONVERT(nvarchar(10),target.FEntryID),target.FItemID,N'修改',N'交货日期',old.delivery_on,CONVERT(varchar(10),target.FDate,23) FROM @lines target JOIN @previous old ON old.entry_id=target.FEntryID WHERE old.delivery_on<>'' AND CONVERT(varchar(10),target.FDate,23)<>old.delivery_on;
INSERT @changes SELECT N'99999',target.FItemID,N'新增',N'数量',N'0',${plain('target.FQty')} FROM @lines target WHERE NOT EXISTS(SELECT 1 FROM @previous old WHERE old.entry_id=target.FEntryID);
INSERT @changes SELECT CONVERT(nvarchar(10),old.entry_id),old.item_id,N'删除',N'数量',${plain('old.quantity')},N'0' FROM @previous old WHERE NOT EXISTS(SELECT 1 FROM @lines target WHERE target.FEntryID=old.entry_id);
IF NOT EXISTS(SELECT 1 FROM @changes) AND NOT EXISTS(SELECT 1 FROM @header_changes) ${fail('Source financial values differ without a supported commercial change')}
UPDATE dbo.ICMaxNum WITH (UPDLOCK,ROWLOCK) SET FMaxNum=FMaxNum+1 WHERE FTableName='${bill.order}';
IF @@ROWCOUNT<>1 ${fail('Source allocator must identify exactly one row')}
SELECT @archive=FMaxNum FROM dbo.ICMaxNum WHERE FTableName='${bill.order}';
IF @archive IS NULL OR @archive<=0 OR EXISTS(SELECT 1 FROM dbo.${bill.order} WHERE FBrNo=@branch AND FInterID=@archive) ${fail('Source archive allocation is invalid')}
SELECT @cols=STUFF((SELECT ','+QUOTENAME(name) FROM sys.columns WHERE object_id=OBJECT_ID('dbo.${bill.order}') AND is_identity=0 AND is_computed=0 AND system_type_id<>189 ORDER BY column_id FOR XML PATH(''),TYPE).value('.','nvarchar(max)'),1,1,''),@values=STUFF((SELECT ','+CASE name WHEN 'FInterID' THEN '@arc' WHEN 'FCancellation' THEN '1' WHEN 'FChangeMark' THEN '1' ${archiveCorrCase} ELSE QUOTENAME(name) END FROM sys.columns WHERE object_id=OBJECT_ID('dbo.${bill.order}') AND is_identity=0 AND is_computed=0 AND system_type_id<>189 ORDER BY column_id FOR XML PATH(''),TYPE).value('.','nvarchar(max)'),1,1,'');
SET @sql=N'INSERT dbo.${bill.order}('+@cols+') SELECT '+@values+' FROM dbo.${bill.order} WHERE FBrNo=@br AND FInterID=@id; IF @@ROWCOUNT<>1 RAISERROR(''Source header archive failed'',16,1);';
EXEC sys.sp_executesql @sql,N'@id int,@arc int,@br nvarchar(20)',@id=@remote,@arc=@archive,@br=@branch;
SELECT @cols=STUFF((SELECT ','+QUOTENAME(name) FROM sys.columns WHERE object_id=OBJECT_ID('dbo.${entryTable}') AND is_identity=0 AND is_computed=0 AND system_type_id<>189 ORDER BY column_id FOR XML PATH(''),TYPE).value('.','nvarchar(max)'),1,1,''),@values=STUFF((SELECT ','+CASE name WHEN 'FInterID' THEN '@arc' ELSE QUOTENAME(name) END FROM sys.columns WHERE object_id=OBJECT_ID('dbo.${entryTable}') AND is_identity=0 AND is_computed=0 AND system_type_id<>189 ORDER BY column_id FOR XML PATH(''),TYPE).value('.','nvarchar(max)'),1,1,'');
SET @sql=N'INSERT dbo.${entryTable}('+@cols+') SELECT '+@values+' FROM dbo.${entryTable} WHERE FBrNO=@br AND FInterID=@id; IF @@ROWCOUNT<>@count RAISERROR(''Source line archive failed'',16,1);';
DECLARE @prior_count int=(SELECT COUNT(*) FROM @previous);
EXEC sys.sp_executesql @sql,N'@id int,@arc int,@br nvarchar(20),@count int',@id=@remote,@arc=@archive,@br=@branch,@count=@prior_count;
UPDATE actual SET ${amounts.map((name) => `${q(name)}=target.${q(name)}`).join(',')}${updateLineDates},FAuxStockAwaitQty=CASE WHEN target.FQty<>actual.FQty THEN target.FQty-ISNULL(actual.FStockQty,0) ELSE actual.FAuxStockAwaitQty END FROM dbo.${entryTable} actual JOIN @lines target ON target.FEntryID=actual.FEntryID WHERE actual.FBrNO=@branch AND actual.FInterID=@remote;
DELETE actual FROM dbo.${entryTable} actual WHERE actual.FBrNO=@branch AND actual.FInterID=@remote AND NOT EXISTS(SELECT 1 FROM @lines target WHERE target.FEntryID=actual.FEntryID);
${insertNewLine}
UPDATE actual SET ${q(partyCol)}=expected.${q(partyCol)},FCurrencyID=expected.FCurrencyID,FExchangeRate=expected.FExchangeRate,FDate=expected.FDate,FSettleID=expected.FSettleID,FSettleDate=CASE WHEN actual.FSettleID<>expected.FSettleID OR CONVERT(date,actual.FDate)<>CONVERT(date,expected.FDate) THEN expected.FSettleDate ELSE actual.FSettleDate END,FEmpID=expected.FEmpID,FDeptID=expected.FDeptID,FVersionNo=@new_version,FChangeDate=@today,FChangeUser=CAST(@biller AS int) FROM dbo.${bill.order} actual CROSS JOIN @header expected WHERE actual.FBrNo=@branch AND actual.FInterID=@remote AND actual.FVersionNo=@source_version;
IF @@ROWCOUNT<>1 ${fail('Source version update failed')}
DECLARE @log_limits TABLE (name sysname NOT NULL PRIMARY KEY,capacity int NOT NULL);
INSERT @log_limits SELECT c.name,CASE WHEN c.max_length=-1 THEN 2147483647 ELSE c.max_length/2 END FROM sys.columns c JOIN sys.types t ON t.user_type_id=c.user_type_id WHERE c.object_id=OBJECT_ID('dbo.ICOrderAlter') AND t.name IN ('nvarchar','nchar','varchar','char');
INSERT dbo.ICOrderAlter (FInterID,FBillType,FTableName,FVersionNo,FChangeDate,FChangeUser,FChangeType,FoldNo,FNumbers,FitemName,Fmodel,FChangeField,FBChangeValue,FEChangeValue,FChangeCauses,FPage)
SELECT @remote,${bill.type},'${bill.order}',@new_version,@today,${logText('@user', 'FChangeUser')},N'修改',N'',N'',N'',N'',${logText('hc.field', 'FChangeField')},${logText('hc.before_value', 'FBChangeValue')},${logText('hc.after_value', 'FEChangeValue')},@change_cause,0 FROM @header_changes hc;
IF @@ROWCOUNT<>(SELECT COUNT(*) FROM @header_changes) ${fail('Source header change log is incomplete')}
INSERT dbo.ICOrderAlter (FInterID,FBillType,FTableName,FVersionNo,FChangeDate,FChangeUser,FChangeType,FoldNo,FNumbers,FitemName,Fmodel,FChangeField,FBChangeValue,FEChangeValue,FChangeCauses,FPage)
SELECT @remote,${bill.type},'${entryTable}',@new_version,@today,${logText('@user', 'FChangeUser')},${logText('changes.kind', 'FChangeType')},${logText('changes.old_no', 'FoldNo')},${logText('item.FNumber', 'FNumbers')},${logText('item.FName', 'FitemName')},${logText("ISNULL(detail.FModel,'')", 'Fmodel')},${logText('changes.field', 'FChangeField')},${logText('changes.before_value', 'FBChangeValue')},${logText('changes.after_value', 'FEChangeValue')},@change_cause,0 FROM @changes changes JOIN dbo.t_Item item ON item.FItemID=changes.item_id LEFT JOIN dbo.t_ICItem detail ON detail.FItemID=changes.item_id;
IF @@ROWCOUNT<>(SELECT COUNT(*) FROM @changes) ${fail('Source change log is incomplete')}
IF NOT EXISTS(SELECT 1 FROM dbo.${bill.order} actual CROSS JOIN @header expected WHERE actual.FBrNo=@branch AND actual.FInterID=@remote AND ${editableHeaderMatches}) OR (SELECT COUNT(*) FROM dbo.${entryTable} WHERE FBrNO=@branch AND FInterID=@remote)<>(SELECT COUNT(*) FROM @lines) OR EXISTS(SELECT 1 FROM @lines expected WHERE NOT EXISTS(SELECT 1 FROM dbo.${entryTable} actual WHERE actual.FBrNO=@branch AND actual.FInterID=@remote AND ${targetMatches})) ${fail('Source amendment did not preserve the full target order')}
SELECT CONVERT(varchar(32),@remote) AS remote,@fingerprint AS hash;`;
}

export const sourceAmendmentSql = orderAmendmentSql('sales');
export const purchaseAmendmentSql = orderAmendmentSql('purchasing');

export function amendmentFingerprint(payload: OrderPayload, batch: SourceOrderBatch) {
	return JSON.stringify({
		order: payload.order_id,
		previous: payload.previous,
		header: batch.header,
		items: batch.items
	});
}
