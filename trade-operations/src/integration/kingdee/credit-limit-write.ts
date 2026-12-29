// Lets delivery orders through that Kingdee holds for credit: its customer's limit is raised where that was agreed
// (up to the approved cap, fitting as many ordered DOs as the cap allows), and each fitting DO is audited in one
// transaction. The audit mirrors Kingdee's own program (read off 39,000 audited DOs): the DO is marked, the stock of
// each lot goes down, what its order line has shipped goes up, the order closes once nothing of it is left to ship,
// Kingdee's running credit totals count it as audited, and the audit is logged with a per-DO release tag so retries
// change nothing more and an out-of-band un-audit before readback cannot apply one approval twice.
import { Effect, Schema } from 'effect';
import { msg } from '@norbital-ai/fuselage';
import { FacilityFailure, type Unavailable } from '@norbital-ai/fuselage/errors';
import type { AgreedRaise } from '../../service/credit_release/+service.js';
import {
	kingdeeCreditPolicy,
	kingdeeCreditPolicyOf,
	kingdeeOrgCreditPolicy,
	kingdeeWriteTarget,
	type KingdeeCreditPolicy
} from './configuration.js';
import { creditSettings } from './credit-source.js';
import {
	creditAmounts,
	deliveryContents,
	deliveryTotal,
	deliveryWaits,
	orgCreditLimit,
	orgCreditManaged,
	populateExposureSql
} from './credit-sql.js';
import { sourceInteger } from './order-batch.js';
import {
	columns,
	query,
	SourceRowInvalid,
	SourceUnavailable,
	type DatabaseContext
} from './polling.js';
import { openStockMonth, requireWriteAccount } from './sql.js';

const outcomes = [
	'audited',
	'already_audited',
	'already_used',
	'denied',
	'gone',
	'void',
	'changed',
	'return',
	'closed_period',
	'no_stock',
	'kept_for_others',
	'no_user',
	'no_limit',
	'limit_lowered',
	'more_needed'
] as const;
export type CreditWriteRefusal = Exclude<(typeof outcomes)[number], 'audited' | 'already_audited'>;
/** Why Kingdee was left as it is, for the logs and whoever reads them; `errors.credit_write.*` says it to a person. */
const refusals: Readonly<Record<CreditWriteRefusal, string>> = {
	already_used:
		'This credit release approval was already used to audit the delivery order in Kingdee. Ask for approval again.',
	denied: 'The Kingdee login may not write credit limits or audit delivery orders.',
	gone: 'Kingdee no longer holds this delivery order.',
	void: 'The delivery order is void in Kingdee.',
	changed:
		'The delivery order was changed in Kingdee after it was approved. Ask for approval again.',
	return: 'A return is not audited from here.',
	closed_period: 'The delivery order is dated in a month that is closed in Kingdee.',
	no_stock: 'Kingdee does not have the stock of every lot on the delivery order.',
	kept_for_others: 'Stock on the delivery order is reserved in Kingdee for another order.',
	no_user: 'The Kingdee user who audits is not set up on the connection.',
	no_limit: 'The customer’s credit limit in Kingdee is not an amount.',
	limit_lowered:
		'The customer’s credit limit was lowered in Kingdee after the approval. Ask for approval again.',
	more_needed:
		'The customer now needs a higher credit limit than was approved. Ask for approval again.'
};

/** Each table a release writes, and the right it takes. The limit is kept on the customer's card, or in the credit table. */
const grants = (policy: KingdeeCreditPolicy) =>
	[
		...(policy === kingdeeOrgCreditPolicy ? ([['t_Organization', 'UPDATE']] as const) : []),
		['ICCreditObject', 'SELECT'],
		['ICCreditObject', 'UPDATE'],
		['ICStockBill', 'UPDATE'],
		['ICInventory', 'UPDATE'],
		['SEOrderEntry', 'UPDATE'],
		['SEOrder', 'UPDATE'],
		['ICCreditInstant', 'UPDATE'],
		['ICCreditInstantEntry', 'UPDATE'],
		['t_Log', 'SELECT'],
		['t_Log', 'INSERT']
	] as const;
const missingGrant = (policy: KingdeeCreditPolicy) =>
	grants(policy)
		.map(([table, right]) => `ISNULL(HAS_PERMS_BY_NAME('dbo.${table}','OBJECT','${right}'),0)<>1`)
		.join(' OR ');

const say = (outcome: (typeof outcomes)[number]) =>
	`BEGIN SELECT '${outcome}' AS outcome; RETURN; END;`;
const lot = (stock: string, need: string) =>
	`${stock}.FItemID=${need}.item AND ${stock}.FStockID=${need}.stock AND ${stock}.FStockPlaceID=${need}.place AND ${stock}.FBatchNo=${need}.batch AND ${stock}.FAuxPropID=${need}.prop AND ISNULL(${stock}.FMTONo,'')=${need}.mto`;

/** The running credit totals `t` that count the delivery order `b`. */
const creditTotals =
	'dbo.ICCreditInstant t ON t.FItemID IN (b.FSupplyID,b.FEmpID,b.FDeptID) AND t.FGroupID=2 AND t.FStatus=0';

const typedLimit = {
	[kingdeeOrgCreditPolicy]: `SELECT @typed=${orgCreditLimit} FROM dbo.t_Organization o WHERE o.FItemID=@customer AND ${orgCreditManaged};`,
	[kingdeeCreditPolicy]: `SELECT @typed=CONVERT(varchar(100),FAmount) FROM dbo.ICCreditObject WITH (UPDLOCK,HOLDLOCK) WHERE FItemID=@customer AND ISNULL(FCreditClass,0)=0;`
} as const satisfies Record<KingdeeCreditPolicy, string>;

/**
 * The limit is worked out here and now, while the customer is locked: what the customer owes, plus this DO and any
 * other still-waiting approved DOs in order that fit within the approved ceiling `raise_to`. The limit is raised just
 * enough for the fitting DOs (never lowered, never past `raise_to`, and never if lowered below `raise_from`).
 * All checks that can refuse come before the first write.
 */
const releaseSql = (policy: KingdeeCreditPolicy) => `/* kingdee-credit-write */
SET XACT_ABORT ON;
SET LOCK_TIMEOUT 5000;
${requireWriteAccount}
IF ${missingGrant(policy)} ${say('denied')}
DECLARE @id int=CONVERT(int,@fid),@customer int=CONVERT(int,@party),@user int=CONVERT(int,@auditor),@locked int,@number nvarchar(255),@status int,@checker int,@void int,@sign int,@on datetime,@contents varchar(64),@at_save bit,@opens datetime,
 @typed varchar(100),@limit decimal(28,4),@owed decimal(28,2),@self_total decimal(28,2),@agreed_from decimal(28,4),@agreed_to decimal(28,2),@raise decimal(28,2),@tag nvarchar(80)=N'[release:'+@release_id+N']';
-- one release of a customer at a time: the next DO sees the limit and the audits this one leaves
SELECT @locked=FItemID FROM dbo.t_Organization WITH (UPDLOCK,HOLDLOCK) WHERE FItemID=@customer;
SELECT @number=b.FBillNo,@status=ISNULL(b.FStatus,0),@checker=ISNULL(b.FCheckerID,0),@void=b.FCancellation,@sign=b.FROB,@on=b.FDate,@at_save=ISNULL(b.FUpStockWhenSave,0),
 @contents=${deliveryContents},@self_total=${deliveryTotal}
FROM dbo.ICStockBill b WITH (UPDLOCK,HOLDLOCK) WHERE b.FInterID=@id AND b.FTranType=21;
IF @number IS NULL ${say('gone')}
IF @void<>0 ${say('void')}
IF @status>0 OR @checker>0 ${say('already_audited')}
IF EXISTS(SELECT 1 FROM dbo.t_Log WHERE FFunctionID='K030501' AND CHARINDEX(@tag,FDescription)>0) ${say('already_used')}
IF @contents<>@seen ${say('changed')}
IF @sign<>1 ${say('return')}
IF NOT EXISTS(SELECT 1 FROM dbo.t_User WHERE FUserID=@user) ${say('no_user')}
SELECT @opens=${openStockMonth};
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
END;
DECLARE @waiting TABLE (seq int NOT NULL,fid int PRIMARY KEY,contents varchar(64) NOT NULL,raise_from decimal(28,4) NULL,raise_to decimal(28,2) NULL);
INSERT INTO @waiting SELECT n.value('@seq','int'),n.value('@id','int'),n.value('@contents','varchar(64)'),n.value('@from','decimal(28,4)'),n.value('@to','decimal(28,2)')
FROM @approved.nodes('/dos/do') AS w(n);
-- a DO let through once leaves the limit alone, and a customer without credit control has none to raise
SELECT @agreed_from=raise_from,@agreed_to=raise_to FROM @waiting WHERE fid=@id AND raise_to IS NOT NULL;
IF @agreed_to IS NOT NULL ${typedLimit[policy]}
IF @typed IS NOT NULL BEGIN
 IF @typed LIKE '%[^0-9.]%' OR @typed LIKE '%.%.%' OR @typed NOT LIKE '%[0-9]%' ${say('no_limit')}
 SET @limit=CONVERT(decimal(28,4),@typed);
 SELECT @customer AS FItemID INTO #customer;
 ${populateExposureSql('SELECT FItemID FROM #customer')}
 SELECT @owed=ISNULL(SUM(f.sign*a.amount),0) FROM @exp x
 CROSS APPLY (VALUES ${creditAmounts.map((name) => `('${name}',x.${name})`).join(',')}) a(name,amount)
 JOIN (SELECT n.value('@name','varchar(40)') AS name,n.value('@sign','int') AS sign FROM @formula.nodes('/formula/item') AS i(n)) f ON f.name=a.name;
 DELETE w FROM @waiting w WHERE NOT EXISTS(SELECT 1 FROM dbo.ICStockBill b WHERE b.FInterID=w.fid AND ${deliveryWaits} AND b.FSupplyID=@customer AND ${deliveryContents}=w.contents);
 DECLARE @after_self decimal(28,2)=ISNULL(@owed,0)+ISNULL(@self_total,0);
 IF @after_self>@limit BEGIN
  IF @agreed_from>@limit ${say('limit_lowered')}
  IF @after_self>@agreed_to ${say('more_needed')}
 END;
 IF @agreed_from<=@limit AND @agreed_to>@limit AND @after_self<=@agreed_to BEGIN
  DECLARE @run decimal(28,2)=@after_self,@next_seq int=0,@next_amt decimal(28,2);
  WHILE 1=1 BEGIN
   SELECT TOP (1) @next_seq=w.seq,@next_amt=d.total FROM @waiting w
   JOIN dbo.ICStockBill b ON b.FInterID=w.fid CROSS APPLY (SELECT ${deliveryTotal} AS total) d
   WHERE w.fid<>@id AND w.seq>@next_seq ORDER BY w.seq;
   IF @@ROWCOUNT=0 BREAK;
   IF @run+ISNULL(@next_amt,0)<=@agreed_to SET @run=@run+ISNULL(@next_amt,0);
  END;
  IF @run>@limit SET @raise=@run;
 END;
END;
-- nothing is refused from here on
IF @raise IS NOT NULL BEGIN
 ${policy === kingdeeOrgCreditPolicy ? 'UPDATE dbo.t_Organization SET FCreditLimit=CONVERT(varchar(100),@raise) WHERE FItemID=@customer;' : ''}
 -- the limit on Kingdee's credit screen is the one Kingdee holds a delivery to: it only ever goes up, also where the
 -- customer card is what was judged and the screen already allows more
 UPDATE dbo.ICCreditObject SET FAmount=@raise WHERE FItemID=@customer AND ISNULL(FCreditClass,0)=0 AND FAmount<@raise;
END;
IF @at_save=0 UPDATE i SET FQty=i.FQty-n.quantity,FSecQty=ISNULL(i.FSecQty,0)-n.second FROM dbo.ICInventory i JOIN @need n ON ${lot('i', 'n')};
DECLARE @lines TABLE (so int,entry int,quantity decimal(28,10),aux decimal(28,10));
INSERT INTO @lines SELECT FSourceInterId,FSourceEntryID,SUM(FQty),SUM(FAuxQty) FROM dbo.ICStockBillEntry
WHERE FInterID=@id AND FSourceTranType=81 GROUP BY FSourceInterId,FSourceEntryID;
UPDATE l SET FStockQty=ISNULL(l.FStockQty,0)+d.quantity,FAuxStockQty=ISNULL(l.FAuxStockQty,0)+d.aux FROM dbo.SEOrderEntry l JOIN @lines d ON d.so=l.FInterID AND d.entry=l.FEntryID;
UPDATE l SET FMrpClosed=1 FROM dbo.SEOrderEntry l JOIN @lines d ON d.so=l.FInterID AND d.entry=l.FEntryID WHERE l.FStockQty>=l.FQty AND ISNULL(l.FMrpClosed,0)=0;
UPDATE o SET FStatus=CASE WHEN left_open.n=0 THEN 3 ELSE 2 END,FClosed=CASE WHEN left_open.n=0 THEN 1 ELSE o.FClosed END FROM dbo.SEOrder o
CROSS APPLY (SELECT COUNT(*) AS n FROM dbo.SEOrderEntry l WHERE l.FInterID=o.FInterID AND ISNULL(l.FMrpClosed,0)=0) left_open
WHERE o.FInterID IN (SELECT so FROM @lines) AND o.FCancellation=0;
UPDATE dbo.ICStockBill SET FStatus=1,FCheckerID=@user,FCheckDate=CONVERT(datetime,CONVERT(date,GETDATE())) WHERE FInterID=@id;
-- Kingdee checks credit against running totals of the customer, the salesperson and the department (group 2 is deliveries,
-- status 0 no returns): saving the DO put it under 1, unaudited and not counted, and its audit moves it to 2, audited
UPDATE t SET FMainAmtPara1=t.FMainAmtPara1-d.total,FMainAmtPara2=t.FMainAmtPara2+d.total FROM dbo.ICStockBill b
CROSS APPLY (SELECT ${deliveryTotal} AS total) d JOIN ${creditTotals} WHERE b.FInterID=@id;
UPDATE l SET FEntryQtyPara1=l.FEntryQtyPara1-n.quantity,FEntryQtyPara2=l.FEntryQtyPara2+n.quantity FROM dbo.ICStockBill b
JOIN ${creditTotals} JOIN dbo.ICCreditInstantEntry l ON l.FInterID=t.FInterID
JOIN (SELECT item,SUM(quantity) AS quantity FROM @need GROUP BY item) n ON n.item=l.FItemID WHERE b.FInterID=@id;
INSERT INTO dbo.t_Log (FDate,FUserID,FFunctionID,FStatement,FDescription,FMachineName,FIPAddress) VALUES (GETDATE(),@user,'K030501',3,LEFT(N'编号为'+@number+N'的单据审核成功！',180)+N' '+@tag,'Trade Operations','');
SELECT 'audited' AS outcome;`;

/** Proves, changing nothing, that the login may write what a release writes. */
export const testCreditLimitWrite = Effect.fnUntraced(function* (
	ctx: DatabaseContext,
	account: string,
	creditPolicy: string | null | undefined
) {
	const policy = kingdeeCreditPolicyOf(creditPolicy);
	if (policy === null)
		return yield* new SourceUnavailable({
			reason: 'Direct credit limit writes require a supported KIS credit policy'
		});
	const [row] = yield* query(ctx, {
		op: 'call',
		procedure: { schema: 'sys', name: 'sp_executesql' },
		max_rows: 1,
		arguments: {
			stmt: `/* kingdee-credit-write-test */ ${requireWriteAccount}
SELECT CASE WHEN ${missingGrant(policy)} THEN 'denied' ELSE 'granted' END AS outcome;`,
			params: '@write_account nvarchar(73)',
			write_account: account
		}
	});
	const outcome = yield* Effect.try({
		try: () => columns(row ?? {}).one('outcome', ['granted', 'denied']),
		catch: (cause) =>
			new SourceUnavailable({ reason: cause instanceof Error ? cause.message : String(cause) })
	});
	if (outcome === 'denied')
		return yield* new SourceUnavailable({
			reason: `${refusals.denied} Ask the database administrator to run: ${grants(policy)
				.map(([table, right]) => `GRANT ${right} ON dbo.${table} TO <write_login>;`)
				.join(' ')}`
		});
});

/** A DO approved as `contents`, and the raise agreed with it; none where it is let through once. */
export type ApprovedDelivery = {
	readonly fid: string;
	readonly contents: string;
	readonly raise: AgreedRaise | null;
};
const Connection = Schema.Struct({
	approverId: Schema.optionalKey(Schema.NullOr(Schema.String)),
	billerId: Schema.optionalKey(Schema.NullOr(Schema.String)),
	baseCurrency: Schema.String,
	creditPolicy: Schema.optionalKey(Schema.NullOr(Schema.String))
});
const releaseTag = (value: string) => {
	if (!/^[A-Za-z0-9_-]{1,64}$/.test(value))
		throw new SourceRowInvalid({
			column: 'id',
			reason: 'Credit release identifier must be 1-64 ASCII identifier characters'
		});
	return value;
};
const invalid = (message: string) => new FacilityFailure({ kind: 'invalid', message });
/** What cannot be sent as it stands is refused; a dropped link stays as it is, and the release is sent again. */
const refusing = <A, R>(
	effect: Effect.Effect<A, FacilityFailure | Unavailable | SourceRowInvalid | SourceUnavailable, R>
) =>
	effect.pipe(
		Effect.catchTags({
			SourceRowInvalid: ({ message }) => Effect.fail(invalid(message)),
			SourceUnavailable: ({ reason }) => Effect.fail(invalid(reason))
		})
	);

/** Kingdee as this connection's releases are written to it. */
export const creditWriter = Effect.fnUntraced(function* (
	ctx: DatabaseContext & { readonly configuration: unknown }
) {
	const { configuration } = ctx;
	const connection = Effect.gen(function* () {
		const target = kingdeeWriteTarget(configuration);
		const { approverId, billerId, baseCurrency, creditPolicy } = yield* Schema.decodeUnknownEffect(
			Connection
		)(configuration).pipe(Effect.mapError((cause) => invalid(String(cause))));
		const policy = kingdeeCreditPolicyOf(creditPolicy);
		if (target === null || policy === null || baseCurrency !== 'CNY')
			return yield* invalid('This Kingdee connection is not set up to write credit releases.');
		const auditor = approverId?.trim() || billerId?.trim();
		if (!auditor) return yield* invalid(refusals.no_user);
		return { account: target.account, policy, auditor };
	});
	/** The formula goes by the settings as they are now; one batch reads them once. */
	const formula = yield* Effect.cached(
		Effect.gen(function* () {
			const { account, policy } = yield* connection;
			const { settings } = yield* creditSettings(ctx, account, policy);
			if (settings === null) return yield* invalid('Kingdee did not return its credit settings.');
			return `<formula>${settings.plan
				.map(({ key, sign }) => `<item name="${key}" sign="${sign}"/>`)
				.join('')}</formula>`;
		})
	);
	/** Lets `delivery` through; `approved` is every approved DO of this customer release in deterministic slot order. */
	return Effect.fnUntraced(function* (
		delivery: ApprovedDelivery & {
			readonly id: string;
			readonly bill: string;
			readonly customer: string;
		},
		approved: readonly ApprovedDelivery[]
	) {
		const { account, policy, auditor } = yield* connection;
		const arguments_ = {
			stmt: releaseSql(policy),
			params:
				'@write_account nvarchar(73),@fid varchar(20),@party varchar(20),@seen varchar(64),@auditor varchar(20),@release_id nvarchar(64),@approved xml,@formula xml',
			write_account: account,
			...(yield* Effect.try({
				try: () => ({
					fid: sourceInteger(delivery.fid, 'FInterID'),
					party: sourceInteger(delivery.customer, 'FSupplyID'),
					seen: delivery.contents,
					auditor: sourceInteger(auditor, 'approverId'),
					release_id: releaseTag(`${delivery.id}_${delivery.fid}`),
					approved: `<dos>${approved
						.map(
							({ fid, contents, raise }, index) =>
								`<do seq="${index + 1}" id="${sourceInteger(fid, 'FInterID')}" contents="${contents}"${raise ? ` from="${raise.raise_from}" to="${raise.raise_to}"` : ''}/>`
						)
						.join('')}</dos>`
				}),
				catch: (cause) => invalid(cause instanceof SourceRowInvalid ? cause.message : String(cause))
			})),
			formula: delivery.raise === null ? '<formula/>' : yield* formula
		};
		const [row] = yield* query(ctx, {
			op: 'call',
			procedure: { schema: 'sys', name: 'sp_executesql' },
			transaction: 'serializable',
			max_rows: 1,
			arguments: arguments_
		});
		const outcome = yield* Effect.try({
			try: () => columns(row ?? {}).one('outcome', outcomes),
			catch: (cause) => invalid(String(cause))
		});
		return outcome === 'audited' || outcome === 'already_audited'
			? ({ _tag: 'audited' } as const)
			: ({
					_tag: 'refused',
					outcome,
					failed: {
						kind: 'invalid',
						message: `${delivery.bill}: ${refusals[outcome]}`,
						i18n: msg(`errors.credit_write.${outcome}`, { bill: delivery.bill })
					}
				} as const);
	}, refusing);
});
