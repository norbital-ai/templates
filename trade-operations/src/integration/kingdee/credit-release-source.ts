// Which unaudited delivery orders Kingdee would refuse to audit for credit. It never says that it refused one, so each
// is judged here as Kingdee would: by its own setting (the credit balance, overdue receivables, or both), for customers
// whose credit switch is on, against what they owe now. One release stands for one DO until the DO is audited.
import { BigDecimal, Effect, Schema } from 'effect';
import type { Id, InstanceId, Json, PlainDate, SyncCtx } from '@norbital-ai/fuselage';
import { hash } from '../../lib/commercial.js';
import {
	computeCreditExposure,
	effectiveCustomerControlRange,
	evaluateCreditBlock,
	hashBillLines,
	releaseMove,
	resolveGlobalCreditPolicy,
	type CreditBlockVerdict,
	type DeliveryNow
} from '../../lib/credit-release.js';
import { fixedDecimal } from '../../lib/purchase-listing.js';
import {
	kingdeeCreditAccount,
	kingdeeCreditPolicyOf,
	kingdeeOrgCreditPolicy
} from './configuration.js';
import {
	orgCreditLimit,
	orgCreditManaged,
	populateExposureSql,
	populateOverdueItemsSql,
	READ_CREDIT_ENABLED_SQL
} from './credit-sql.js';
import { checked, inChunks } from './order-source.js';
import {
	columns,
	Instant,
	PlainDate as decodePlainDate,
	query,
	SourceRowInvalid,
	SourceUnavailable,
	type DatabaseContext
} from './polling.js';
import { requireReadAccount } from './sql.js';

/** The most unaudited DOs, and the most customers, one read judges. */
const DELIVERIES = 500;
const CUSTOMERS = 2000;

/** Where a customer's limit and credit days are kept: on the customer's card, or in Kingdee's credit table. */
const limits = {
	card: {
		customer: 'o.FItemID',
		from: `dbo.t_Organization o OUTER APPLY (SELECT TOP (1) c.FCreditDays,c.FDayControl FROM dbo.ICCreditObject c WHERE c.FItemID=o.FItemID AND ISNULL(c.FCreditClass,0)=0) c`,
		managed: orgCreditManaged,
		currency: "'CNY'",
		limit: orgCreditLimit
	},
	table: {
		customer: 'c.FItemID',
		from: 'dbo.ICCreditObject c LEFT JOIN dbo.t_Currency u ON u.FCurrencyID=c.FCurrencyID',
		managed: '1=1',
		currency:
			"CASE WHEN u.FDeleted=0 AND u.FNumber IN ('CNY','RMB') THEN 'CNY' ELSE LTRIM(RTRIM(ISNULL(u.FNumber,''))) END",
		limit: 'CONVERT(varchar(100),c.FAmount)'
	}
} as const;

const amounts = [
	'invoices_audited',
	'invoices_paid',
	'refunds_unsettled',
	'receipts_unsettled',
	'advances_unsettled',
	'stock_out_audited',
	'stock_out_hooked'
] as const;

/** The settings, every unaudited DO of a customer under credit control, what those customers owe, and the DOs watched. */
const releaseSnapshot = (kept: keyof typeof limits) => {
	const { customer, from, managed, currency, limit } = limits[kept];
	const unaudited = `b.FTranType=21 AND b.FStatus=0 AND b.FCancellation=0 AND b.FROB<>-1`;
	const judged = `SELECT DISTINCT ${customer} AS FItemID FROM ${from} WHERE ${managed}
 AND EXISTS (SELECT 1 FROM dbo.ICStockBill b WHERE ${unaudited} AND b.FSupplyID=${customer})`;
	const delivery = `CONVERT(varchar(20),b.FInterID) AS fid,ISNULL(b.FCheckerID,0) AS checker_id,
   LTRIM(RTRIM(ISNULL((SELECT TOP (1) FName FROM dbo.t_User WHERE FUserID=b.FCheckerID),''))) AS checker,b.FCancellation AS cancelled,
   LTRIM(RTRIM(ISNULL(b.FBillNo,''))) AS bill_no,CONVERT(varchar(10),b.FDate,23) AS bill_on,CONVERT(varchar(20),b.FSupplyID) AS customer_id,
   CONVERT(varchar(18),CONVERT(binary(8),b.FOperDate),1) AS oper_date,
   JSON_QUERY(COALESCE((
    SELECT e.FEntryID AS entry_id,CONVERT(varchar(20),e.FItemID) AS item_id,CONVERT(varchar(100),e.FQty) AS quantity,
     CONVERT(varchar(100),e.FConsignAmount) AS amount,CASE WHEN e.FSourceTranType=81 THEN CONVERT(varchar(20),e.FSourceInterId) END AS order_fid,
     LTRIM(RTRIM(ISNULL(st.FName,''))) AS settle_name
    FROM dbo.ICStockBillEntry e LEFT JOIN dbo.SEOrder so ON e.FSourceTranType=81 AND so.FInterID=e.FSourceInterId
     LEFT JOIN dbo.t_Settle st ON st.FItemID=so.FSettleID
    WHERE e.FInterID=b.FInterID ORDER BY e.FEntryID FOR JSON PATH, INCLUDE_NULL_VALUES),'[]')) AS lines`;
	return `${requireReadAccount}
${READ_CREDIT_ENABLED_SQL}
${populateExposureSql(judged)}
${populateOverdueItemsSql(judged)}
DECLARE @data nvarchar(max) = (
 SELECT CONVERT(varchar(10),GETDATE(),23) AS today,ISNULL(@credit_enabled,'0') AS credit_enabled,
  JSON_QUERY(COALESCE((
   SELECT TOP (2) LTRIM(RTRIM(CONVERT(varchar(1000),FMainAmtCustom))) AS mask,LTRIM(RTRIM(CONVERT(varchar(1000),FRangeCustom))) AS control_range,
    ISNULL(FCreditControl,0) AS control,ISNULL(FCreditObject,0) AS credit_object
   FROM dbo.ICCreditOption WHERE FGroupID=2 FOR JSON PATH, INCLUDE_NULL_VALUES),'[]')) AS options,
  JSON_QUERY(COALESCE((
   SELECT TOP (65) FBitMask AS bit,LTRIM(RTRIM(FCaption)) AS caption,LTRIM(RTRIM(FOperator)) AS operator
   FROM dbo.ICCreditField WHERE FPreFixPara='0' ORDER BY FBitMask,FCaption FOR JSON PATH, INCLUDE_NULL_VALUES),'[]')) AS fields,
  JSON_QUERY(COALESCE((
   SELECT TOP (${CUSTOMERS + 1}) CONVERT(varchar(20),${customer}) AS customer_id,${currency} AS currency,${limit} AS credit_limit,
    ISNULL(c.FCreditDays,0) AS credit_days,CONVERT(bit,CASE WHEN ISNULL(c.FDayControl,0)<>0 THEN 1 ELSE 0 END) AS day_control,
    ${amounts.map((name) => `CONVERT(varchar(100),ISNULL(x.${name},0)) AS ${name}`).join(',')},
    COALESCE((SELECT SUM(CASE WHEN v.invalid_term=1 THEN 1 ELSE 0 END) FROM @ovItems v WHERE v.customer_id=${customer}),0) AS invalid_terms,
    JSON_QUERY(COALESCE((
     SELECT TOP (100) v.bill_no,v.basis_date,CONVERT(varchar(100),v.amount) AS amount FROM @ovItems v
     WHERE v.customer_id=${customer} AND v.basis_date IS NOT NULL AND DATEDIFF(day,CONVERT(date,v.basis_date),GETDATE())>ISNULL(c.FCreditDays,0)
     ORDER BY v.basis_date,v.bill_no FOR JSON PATH, INCLUDE_NULL_VALUES),'[]')) AS overdue_invoices
   FROM ${from} LEFT JOIN @exp x ON x.customer_id=${customer}
   WHERE ${customer} IN (${judged}) ORDER BY ${customer} FOR JSON PATH, INCLUDE_NULL_VALUES),'[]')) AS customers,
  JSON_QUERY(COALESCE((
   SELECT TOP (${DELIVERIES + 1}) ${delivery}
   FROM dbo.ICStockBill b WHERE ${unaudited} AND b.FSupplyID IN (${judged})
   ORDER BY b.FInterID FOR JSON PATH, INCLUDE_NULL_VALUES),'[]')) AS unaudited,
  JSON_QUERY(COALESCE((
   SELECT ${delivery}
   FROM dbo.ICStockBill b WHERE b.FTranType=21 AND b.FInterID IN (SELECT CONVERT(int,n.value('.','varchar(20)')) FROM @ids.nodes('/ids/id') AS w(n))
   ORDER BY b.FInterID FOR JSON PATH, INCLUDE_NULL_VALUES),'[]')) AS watched
 FOR JSON PATH, WITHOUT_ARRAY_WRAPPER);
SET @data=COALESCE(@data,N'{}');
DECLARE @fingerprint varchar(64)=CONVERT(varchar(64),HASHBYTES('SHA2_256',@data),2);
SELECT @fingerprint AS fingerprint,CONVERT(bit,CASE WHEN DATALENGTH(@data)>1000000 THEN 1 ELSE 0 END) AS oversized,
 CASE WHEN DATALENGTH(@data)<=1000000 AND @fingerprint<>@prior THEN @data END AS entries,
 CONVERT(varchar(33),SYSUTCDATETIME(),126)+'Z' AS observed_at; /* kingdee-credit-release */`;
};

const decimal = Schema.String.check(Schema.isPattern(/^-?\d+(\.\d+)?$/));
const whole = Schema.Number.check(Schema.isInt());
const id = Schema.String.check(Schema.isPattern(/^[1-9]\d*$/));
const bit = Schema.Union([Schema.Boolean, whole]);
const isOn = (value: typeof bit.Type) => value !== false && value !== 0;
const Delivery = Schema.Struct({
	fid: id,
	checker_id: whole,
	checker: Schema.String,
	cancelled: bit,
	bill_no: Schema.String,
	bill_on: Schema.NullOr(Schema.String),
	customer_id: Schema.String,
	oper_date: Schema.String.check(Schema.isPattern(/^0x[0-9a-fA-F]{16}$/)),
	lines: Schema.Array(
		Schema.Struct({
			entry_id: whole,
			item_id: Schema.String,
			quantity: decimal,
			amount: decimal,
			order_fid: Schema.NullOr(Schema.String),
			settle_name: Schema.String
		})
	)
});
const Customer = Schema.Struct({
	customer_id: id,
	currency: Schema.String,
	// typed on the card by hand
	credit_limit: Schema.String,
	credit_days: whole,
	day_control: bit,
	invoices_audited: decimal,
	invoices_paid: decimal,
	refunds_unsettled: decimal,
	receipts_unsettled: decimal,
	advances_unsettled: decimal,
	stock_out_audited: decimal,
	stock_out_hooked: decimal,
	invalid_terms: whole,
	overdue_invoices: Schema.Array(
		Schema.Struct({ bill_no: Schema.String, basis_date: Schema.String, amount: decimal })
	)
});
const Snapshot = Schema.fromJsonString(
	Schema.Struct({
		today: Schema.String,
		credit_enabled: Schema.String,
		options: Schema.Array(
			Schema.Struct({
				mask: Schema.String,
				control_range: Schema.String,
				control: whole,
				credit_object: whole
			})
		),
		fields: Schema.Array(
			Schema.Struct({ bit: whole, caption: Schema.String, operator: Schema.String })
		),
		customers: Schema.Array(Customer),
		unaudited: Schema.Array(Delivery),
		watched: Schema.Array(Delivery)
	})
);
const Cursor = Schema.Struct({
	account: Schema.String,
	policy: Schema.String,
	fingerprint: Schema.String,
	/** The DOs with an open release: each is looked at until it is audited or void. */
	watched: Schema.Array(id)
});
const invalid = (column: string, reason: string) => new SourceRowInvalid({ column, reason });

/** Asks for nothing that changes: it proves that the login may read all a release is judged by. */
export const testCreditReleaseSource = (
	ctx: DatabaseContext,
	account: string,
	kept: keyof typeof limits
) =>
	query(ctx, {
		op: 'call',
		procedure: { schema: 'sys', name: 'sp_executesql' },
		max_rows: 1,
		arguments: {
			stmt: releaseSnapshot(kept),
			params: '@read_account nvarchar(73),@prior varchar(64),@ids xml',
			read_account: account,
			prior: '',
			ids: '<ids/>'
		}
	});

type Judged =
	| {
			readonly kind: 'judged';
			readonly verdict: CreditBlockVerdict;
			readonly used: string;
			readonly limit: string;
			readonly days: number;
	  }
	| { readonly kind: 'unjudged'; readonly reason: string };
/** What Kingdee would say of one DO, were it audited now. */
export const judge = (
	policy: Extract<ReturnType<typeof resolveGlobalCreditPolicy>, { readonly ok: true }>,
	customer: typeof Customer.Type | undefined,
	total: string,
	today: string
): Judged => {
	const passes = {
		kind: 'judged',
		verdict: { blocked: false },
		used: '0',
		limit: '0',
		days: 0
	} as const;
	if (!customer || !policy.blocking) return passes;
	const { controlRange } = effectiveCustomerControlRange(policy, {
		dayControl: isOn(customer.day_control)
	});
	if (controlRange === 0) return passes;
	const unjudged = (reason: string) =>
		({ kind: 'unjudged', reason: `Kingdee customer ${customer.customer_id}: ${reason}` }) as const;
	if (customer.currency !== 'CNY') return unjudged('its credit is not in CNY');
	if (!/^\d+(\.\d+)?$/.test(customer.credit_limit))
		return unjudged('its credit limit is no amount');
	if (customer.credit_days < 0) return unjudged('its credit days are below zero');
	if ((controlRange & 2) !== 0 && customer.invalid_terms > 0)
		return unjudged('an open invoice has no valid due date');
	const used = computeCreditExposure(policy.plan, customer, total);
	return {
		kind: 'judged',
		used,
		limit: fixedDecimal(BigDecimal.fromStringUnsafe(customer.credit_limit), 2),
		days: customer.credit_days,
		verdict: evaluateCreditBlock({
			controlRange,
			limit: customer.credit_limit,
			used,
			creditDays: customer.credit_days,
			overdueInvoices: customer.overdue_invoices,
			today
		})
	};
};

export const readCreditReleaseSource = Effect.fnUntraced(function* (
	instance: InstanceId<'kingdee'>,
	cursor: Json | null,
	ctx: SyncCtx<'kingdee'>
) {
	const account = kingdeeCreditAccount(ctx.configuration);
	const policy = kingdeeCreditPolicyOf(ctx.configuration.creditPolicy);
	// nothing is judged until the connection says where Kingdee keeps the limits
	if (policy === null || account === null || ctx.configuration.baseCurrency !== 'CNY')
		return { rows: [], cursor, more: false };
	const kept = policy === kingdeeOrgCreditPolicy ? 'card' : 'table';
	const prior = cursor === null ? null : Schema.is(Cursor)(cursor) ? cursor : null;
	if (prior && prior.account !== account)
		return yield* invalid(
			'$cursor',
			'The credit account changed. Review the retained credit releases before resetting.'
		);

	const openReleases = ctx.query({
		credit_releases: {
			where: { source: { eq: instance }, source_status: { eq: 'blocked' } },
			fields: ['delivery_fid', 'approval_status', 'approved_content_hash'],
			limit: 5000
		},
		sys_integration: { where: { integration: { eq: 'kingdee' } }, fields: ['configuration'] }
	});
	const watched =
		prior?.watched ??
		(yield* openReleases).credit_releases.rows.map(({ delivery_fid }) => delivery_fid);
	const before = prior?.policy === policy ? prior.fingerprint : '';
	const [row] = yield* query(ctx, {
		op: 'call',
		procedure: { schema: 'sys', name: 'sp_executesql' },
		max_rows: 1,
		arguments: {
			stmt: releaseSnapshot(kept),
			params: '@read_account nvarchar(73),@prior varchar(64),@ids xml',
			read_account: account,
			prior: before,
			ids: `<ids>${watched.map((fid) => `<id>${Number(fid)}</id>`).join('')}</ids>`
		}
	});
	const seen = yield* checked(() => {
		const r = columns(row ?? {});
		if (r.bool('oversized')) throw invalid('$result', 'The credit snapshot is over 1 MB');
		const entries = r.text('entries', null);
		const fingerprint = r.text('fingerprint');
		if (entries === null && fingerprint !== before)
			throw invalid('$result', 'The credit snapshot came back without its rows');
		return {
			fingerprint,
			observed_at: Instant(r.text('observed_at')),
			now: entries === null ? null : Schema.decodeUnknownSync(Snapshot)(entries)
		};
	});
	if (seen.now === null) return { rows: [], cursor, more: false };
	const { now, observed_at } = seen;
	const { credit_releases: releases, sys_integration: ledgers } = yield* openReleases;
	if (
		ledgers.rows.some(
			(row) => row.id !== instance && kingdeeCreditAccount(row.configuration) === account
		)
	)
		return yield* new SourceUnavailable({
			reason: 'Enable account-wide credit on one ledger per account set'
		});

	const issues: string[] = [];
	if (now.unaudited.length > DELIVERIES)
		issues.push(`More than ${DELIVERIES} delivery orders are unaudited: the rest are not judged.`);
	if (now.customers.length > CUSTOMERS)
		issues.push(`More than ${CUSTOMERS} customers have an unaudited delivery order.`);
	const settings = resolveGlobalCreditPolicy({
		isOrgPolicy: kept === 'card',
		creditEnabled: now.credit_enabled,
		options: now.options,
		fields: now.fields
	});
	if (!settings.ok) issues.push(`${settings.column}: ${settings.reason}`);
	const customers = new Map(now.customers.map((one) => [one.customer_id, one]));
	const open = new Map(releases.rows.map((one) => [one.delivery_fid, one]));
	const deliveries = new Map(
		[...now.watched, ...now.unaudited.slice(0, DELIVERIES)].map((one) => [one.fid, one])
	);

	const moves = [...new Set([...watched, ...deliveries.keys()])].flatMap((fid) => {
		const delivery = deliveries.get(fid);
		const held = open.get(fid);
		const lines = delivery && hashBillLines(delivery.lines);
		const judged: Judged | null =
			delivery && lines && settings.ok && delivery.checker_id === 0 && !isOn(delivery.cancelled)
				? judge(settings, customers.get(delivery.customer_id), lines.total, now.today)
				: null;
		if (judged?.kind === 'unjudged') issues.push(judged.reason);
		const state: DeliveryNow =
			!delivery || !lines || isOn(delivery.cancelled)
				? { kind: 'void' }
				: delivery.checker_id > 0
					? { kind: 'audited', content_hash: lines.contentHash }
					: judged?.kind === 'judged'
						? {
								kind: 'unaudited',
								content_hash: lines.contentHash,
								blocked: judged.verdict.blocked
							}
						: { kind: 'unjudged' };
		const move = releaseMove(
			held
				? held.approval_status === 'approved' && !held.$approval
					? { state: 'approved', approved_content_hash: held.approved_content_hash }
					: { state: 'blocked' }
				: null,
			state
		);
		return move === 'none' ? [] : [{ fid, move, delivery, lines, judged }];
	});

	const blocked = moves.flatMap(({ delivery, move }) =>
		delivery && (move === 'block' || move === 'block_again') ? [delivery] : []
	);
	const orderFid = (delivery: typeof Delivery.Type) =>
		delivery.lines.find(({ order_fid }) => order_fid !== null)?.order_fid ?? null;
	const chunked = <A, E, R>(
		values: readonly string[],
		read: (chunk: string[]) => Effect.Effect<A, E, R>
	) => Effect.forEach(inChunks([...new Set(values)]), read);
	const parties = new Map(
		(yield* chunked(
			blocked.map(({ customer_id }) => customer_id),
			(codes) =>
				ctx.query({
					parties: {
						where: {
							source: { eq: instance },
							kind: { ne: 'supplier' },
							external_code: { in: codes }
						},
						fields: ['external_code'],
						limit: codes.length
					}
				})
		)).flatMap(({ parties: { rows } }) => rows.map((party) => [party.external_code, party.id]))
	);
	const documents = new Map(
		(yield* chunked(
			blocked.map(({ fid }) => `delivery:${fid}`),
			(erpIds) =>
				ctx.query({
					transactions: {
						where: { source: { eq: instance }, erp_id: { in: erpIds } },
						fields: ['erp_id', 'order'],
						limit: erpIds.length
					}
				})
		)).flatMap(({ transactions: { rows } }) => rows.map((one) => [one.erp_id, one]))
	);
	const orders = new Map(
		(yield* chunked(
			blocked.flatMap((delivery) => orderFid(delivery) ?? []),
			(fids) =>
				ctx.query({
					orders: {
						where: {
							ledger: { eq: instance },
							direction: { eq: 'sales' },
							kingdee_fid: { in: fids }
						},
						fields: ['kingdee_fid'],
						limit: fids.length
					}
				})
		)).flatMap(({ orders: { rows } }) =>
			rows.flatMap((one): (readonly [string, Id<'orders'>])[] =>
				one.kingdee_fid ? [[one.kingdee_fid, one.id]] : []
			)
		)
	);
	// a DO keeps one release: one blocked again takes back the approval it had
	const approvedBefore = new Set(
		(yield* chunked(
			blocked.map(({ fid }) => fid),
			(fids) =>
				ctx.query({
					credit_releases: {
						where: {
							source: { eq: instance },
							delivery_fid: { in: fids },
							approval_status: { eq: 'approved' }
						},
						fields: ['delivery_fid'],
						limit: fids.length
					}
				})
		)).flatMap(({ credit_releases: { rows } }) => rows.map(({ delivery_fid }) => delivery_fid))
	);
	const billDate = (value: string | null): PlainDate | null =>
		value === null || value <= '1901-01-01' ? null : decodePlainDate(value);

	const own = (fid: string) => ({ $id: `do:${fid}`, external_code: `do:${fid}`, observed_at });
	const closed = moves.flatMap(({ fid, move, delivery }) => {
		const source_status =
			move === 'clear'
				? ('cleared' as const)
				: move === 'withdraw'
					? ('withdrawn' as const)
					: move === 'release'
						? ('released' as const)
						: move === 'bypass'
							? ('bypassed' as const)
							: null;
		return source_status === null
			? []
			: [
					{
						...own(fid),
						$version: hash([source_status, delivery?.oper_date ?? null]),
						source_status,
						...(move === 'release' || move === 'bypass'
							? { released_by: delivery?.checker || null, released_at: observed_at }
							: {})
					}
				];
	});
	const opened = yield* checked(() =>
		moves.flatMap(({ fid, move, delivery, lines, judged }) => {
			if (move !== 'block' && move !== 'block_again') return [];
			if (!delivery || !lines || judged?.kind !== 'judged' || !judged.verdict.blocked) return [];
			const party = parties.get(delivery.customer_id);
			if (!party) {
				issues.push(
					`Kingdee customer ${delivery.customer_id} of ${delivery.bill_no} is not synchronized.`
				);
				return [];
			}
			const document = documents.get(`delivery:${fid}`);
			const so = orderFid(delivery);
			const said = {
				delivery_fid: fid,
				bill_number: delivery.bill_no,
				bill_on: billDate(delivery.bill_on),
				party,
				order: document?.order ?? (so === null ? null : (orders.get(so) ?? null)),
				delivery: document?.id ?? null,
				settlement_name: delivery.lines.find(({ settle_name }) => settle_name)?.settle_name ?? null,
				currency: 'CNY' as const,
				source_status: 'blocked' as const,
				bill_amount: lines.total,
				credit_limit: judged.limit,
				credit_days: judged.days,
				credit_used: judged.used,
				over_limit: judged.verdict.over_limit,
				overdue_days: judged.verdict.overdue_days,
				oldest_overdue_bill: judged.verdict.oldest_overdue_bill,
				block_reasons: [...judged.verdict.reasons],
				source_oper_date: delivery.oper_date,
				content_hash: lines.contentHash,
				released_by: null,
				released_at: null
			};
			return [
				{
					...own(fid),
					$version: hash([said, move]),
					...said,
					...(approvedBefore.has(fid)
						? {
								approval_status: 'none' as const,
								route: null,
								proposed_limit: null,
								approved_content_hash: null
							}
						: {})
				}
			];
		})
	);
	const done = new Set(closed.map(({ external_code }) => external_code));
	return {
		rows: [...closed, ...opened],
		cursor: {
			account,
			policy,
			fingerprint: issues.length > 0 ? '' : seen.fingerprint,
			watched: [...new Set([...watched, ...opened.map(({ delivery_fid }) => delivery_fid)])]
				.filter((fid) => !done.has(`do:${fid}`))
				.sort()
		},
		more: false,
		health:
			issues.length > 0
				? {
						state: 'attention' as const,
						code: 'creditDetection',
						message: [...new Set(issues)].slice(0, 5).join(' ')
					}
				: { state: 'ready' as const }
	};
});
