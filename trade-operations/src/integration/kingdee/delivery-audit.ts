// Audits one delivery order in Kingdee, as its own program does. Read off 39,000 audited DOs: the DO is marked, the
// stock of each lot goes down, what its order line has shipped goes up, the order closes once nothing of it is left to
// ship, and the audit is logged. Asked again for a DO already audited, it changes nothing.
import { Effect, Schema } from 'effect';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import { kingdeeWriteTarget } from './configuration.js';
import { sourceInteger } from './order-batch.js';
import { columns, query, SourceRowInvalid, type DatabaseContext } from './polling.js';
import { requireWriteAccount } from './sql.js';

const outcomes = [
	'audited',
	'already_audited',
	'gone',
	'void',
	'changed',
	'return',
	'closed_period',
	'no_stock',
	'kept_for_others',
	'no_user'
] as const;
/** Why a DO was not audited, for the person who approved it. */
const refusals: Readonly<
	Record<Exclude<(typeof outcomes)[number], 'audited' | 'already_audited'>, string>
> = {
	gone: 'Kingdee no longer holds this delivery order.',
	void: 'The delivery order is void in Kingdee.',
	changed: 'The delivery order was changed in Kingdee after it was approved. Approve it again.',
	return: 'A return is not audited from here.',
	closed_period: 'The delivery order is dated in a month that is closed in Kingdee.',
	no_stock: 'Kingdee does not have the stock of every lot on the delivery order.',
	kept_for_others: 'Stock on the delivery order is reserved in Kingdee for another order.',
	no_user: 'The Kingdee user who audits is not set up on the connection.'
};

const say = (outcome: (typeof outcomes)[number]) =>
	`BEGIN SELECT '${outcome}' AS outcome; RETURN; END;`;
const lot = (stock: string, need: string) =>
	`${stock}.FItemID=${need}.item AND ${stock}.FStockID=${need}.stock AND ${stock}.FStockPlaceID=${need}.place AND ${stock}.FBatchNo=${need}.batch AND ${stock}.FAuxPropID=${need}.prop AND ISNULL(${stock}.FMTONo,'')=${need}.mto`;

export const auditDeliverySql = `/* kingdee-delivery-audit */
SET XACT_ABORT ON;
SET LOCK_TIMEOUT 5000;
${requireWriteAccount}
DECLARE @id int=CONVERT(int,@fid),@user int=CONVERT(int,@auditor),@number nvarchar(255),@checker int,@void int,@sign int,@on datetime,@version varchar(18),@at_save bit,@opens datetime;
SELECT @number=FBillNo,@checker=ISNULL(FCheckerID,0),@void=FCancellation,@sign=FROB,@on=FDate,@at_save=ISNULL(FUpStockWhenSave,0),
 @version=CONVERT(varchar(18),CONVERT(binary(8),FOperDate),1)
FROM dbo.ICStockBill WITH (UPDLOCK,HOLDLOCK) WHERE FInterID=@id AND FTranType=21;
IF @number IS NULL ${say('gone')}
IF @void<>0 ${say('void')}
IF @checker>0 ${say('already_audited')}
IF LOWER(@version)<>LOWER(@seen) ${say('changed')}
IF @sign<>1 ${say('return')}
IF NOT EXISTS(SELECT 1 FROM dbo.t_User WHERE FUserID=@user) ${say('no_user')}
SELECT @opens=CONVERT(datetime,MAX(CASE WHEN FKey='CurrentYear' THEN CONVERT(varchar(4),FValue) END)+RIGHT('0'+MAX(CASE WHEN FKey='CurrentPeriod' THEN CONVERT(varchar(2),FValue) END),2)+'01',112)
FROM dbo.t_SystemProfile WHERE FCategory='IC' AND FKey IN ('CurrentYear','CurrentPeriod');
IF @opens IS NULL OR @on<@opens ${say('closed_period')}
DECLARE @need TABLE (item int,stock int,place int,batch nvarchar(255),prop int,mto nvarchar(100),quantity decimal(28,10),second decimal(28,10));
INSERT INTO @need SELECT FItemID,FDCStockID,ISNULL(FDCSPID,0),ISNULL(FBatchNo,''),ISNULL(FAuxPropID,0),ISNULL(FMTONo,''),SUM(FQty),SUM(ISNULL(FSecQty,0))
FROM dbo.ICStockBillEntry WHERE FInterID=@id GROUP BY FItemID,FDCStockID,ISNULL(FDCSPID,0),ISNULL(FBatchNo,''),ISNULL(FAuxPropID,0),ISNULL(FMTONo,'');
-- a DO saved under the other stock setting moved its stock then
IF @at_save=0 BEGIN
 IF EXISTS(SELECT 1 FROM @need n LEFT JOIN dbo.ICInventory i WITH (UPDLOCK,HOLDLOCK) ON ${lot('i', 'n')} WHERE ISNULL(i.FQty,0)<n.quantity) ${say('no_stock')}
 IF EXISTS(SELECT 1 FROM (SELECT item,stock,SUM(quantity) AS quantity FROM @need GROUP BY item,stock) n
  CROSS APPLY (SELECT ISNULL(SUM(FQty),0) AS held FROM dbo.ICInventory WHERE FItemID=n.item AND FStockID=n.stock) i
  CROSS APPLY (SELECT ISNULL(SUM(k.FQty),0) AS kept FROM dbo.t_LockStock k WHERE k.FItemID=n.item AND k.FStockID=n.stock
   AND NOT EXISTS(SELECT 1 FROM dbo.ICStockBillEntry e WHERE e.FInterID=@id AND e.FSourceTranType=k.FTranType AND e.FSourceInterId=k.FInterID)) l
  WHERE i.held-n.quantity<l.kept) ${say('kept_for_others')}
 UPDATE i SET FQty=i.FQty-n.quantity,FSecQty=ISNULL(i.FSecQty,0)-n.second FROM dbo.ICInventory i JOIN @need n ON ${lot('i', 'n')};
END;
DECLARE @lines TABLE (so int,entry int,quantity decimal(28,10),aux decimal(28,10));
INSERT INTO @lines SELECT FSourceInterId,FSourceEntryID,SUM(FQty),SUM(FAuxQty) FROM dbo.ICStockBillEntry
WHERE FInterID=@id AND FSourceTranType=81 GROUP BY FSourceInterId,FSourceEntryID;
UPDATE l SET FStockQty=ISNULL(l.FStockQty,0)+d.quantity,FAuxStockQty=ISNULL(l.FAuxStockQty,0)+d.aux FROM dbo.SEOrderEntry l JOIN @lines d ON d.so=l.FInterID AND d.entry=l.FEntryID;
UPDATE l SET FMrpClosed=1 FROM dbo.SEOrderEntry l JOIN @lines d ON d.so=l.FInterID AND d.entry=l.FEntryID WHERE l.FStockQty>=l.FQty AND ISNULL(l.FMrpClosed,0)=0;
UPDATE o SET FStatus=CASE WHEN left_open.n=0 THEN 3 ELSE 2 END,FClosed=CASE WHEN left_open.n=0 THEN 1 ELSE o.FClosed END FROM dbo.SEOrder o
CROSS APPLY (SELECT COUNT(*) AS n FROM dbo.SEOrderEntry l WHERE l.FInterID=o.FInterID AND ISNULL(l.FMrpClosed,0)=0) left_open
WHERE o.FInterID IN (SELECT so FROM @lines) AND o.FCancellation=0;
UPDATE dbo.ICStockBill SET FStatus=1,FCheckerID=@user,FCheckDate=CONVERT(datetime,CONVERT(date,GETDATE())) WHERE FInterID=@id;
INSERT INTO dbo.t_Log (FDate,FUserID,FFunctionID,FStatement,FDescription,FMachineName,FIPAddress) VALUES (GETDATE(),@user,'K030501',3,N'编号为'+@number+N'的单据审核成功！','Trade Operations','');
SELECT 'audited' AS outcome;`;

const Auditor = Schema.Struct({
	approverId: Schema.optionalKey(Schema.NullOr(Schema.String)),
	billerId: Schema.optionalKey(Schema.NullOr(Schema.String))
});
const invalid = (message: string) => new FacilityFailure({ kind: 'invalid', message });

/** Audits the DO as `seen`, its row version when it was approved. One changed since is left for another approval. */
export const auditDelivery = Effect.fnUntraced(function* (
	{ fid, seen }: { readonly fid: string; readonly seen: string },
	ctx: DatabaseContext & { readonly configuration: unknown }
) {
	const target = kingdeeWriteTarget(ctx.configuration);
	if (target === null)
		return yield* invalid('This Kingdee connection is not set up to write documents.');
	const { approverId, billerId } = yield* Schema.decodeUnknownEffect(Auditor)(
		ctx.configuration
	).pipe(Effect.mapError((cause) => invalid(String(cause))));
	const auditor = approverId?.trim() || billerId?.trim();
	if (!auditor) return yield* invalid(refusals.no_user);
	const arguments_ = yield* Effect.try({
		try: () => ({
			stmt: auditDeliverySql,
			params: '@write_account nvarchar(73),@fid varchar(20),@seen varchar(18),@auditor varchar(20)',
			write_account: target.account,
			fid: sourceInteger(fid, 'FInterID'),
			seen,
			auditor: sourceInteger(auditor, 'approverId')
		}),
		catch: (cause) => invalid(cause instanceof SourceRowInvalid ? cause.message : String(cause))
	});
	const [row] = yield* query(ctx, {
		op: 'call',
		procedure: { schema: 'sys', name: 'sp_executesql' },
		transaction: 'serializable',
		max_rows: 1,
		arguments: arguments_
	}).pipe(Effect.catchTag('SourceRowInvalid', (cause) => Effect.fail(invalid(cause.message))));
	const outcome = yield* Effect.try({
		try: () => columns(row ?? {}).one('outcome', outcomes),
		catch: (cause) => invalid(String(cause))
	});
	if (outcome !== 'audited' && outcome !== 'already_audited')
		return yield* invalid(refusals[outcome]);
	return outcome;
});
