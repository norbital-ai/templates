// Which unaudited delivery orders Kingdee would refuse to audit for credit. It never says that it refused one, so each
// is judged here as Kingdee would: by its own setting (the credit balance, overdue receivables, or both), for customers
// whose credit switch is on, against what they owe now. One release stands for one DO until the DO is audited.
import { BigDecimal, Effect, Schema } from 'effect';
import type {
	Id,
	InstanceId,
	Json,
	PlainDate,
	SnapshotQuery,
	SyncCtx
} from '@norbital-ai/fuselage';
import { hash } from '../../lib/commercial.js';
import {
	computeCreditExposure,
	creditBlockReasons,
	creditNeeded,
	effectiveCustomerControlRange,
	raiseAgreed,
	releaseMove,
	resolveGlobalCreditPolicy,
	type AgreedRaise,
	type CreditBlockReason,
	type DeliveryNow
} from '../../lib/credit-release.js';
import {
	kingdeeCreditAccount,
	kingdeeCreditPolicyOf,
	kingdeeOrgCreditPolicy,
	oneLedgerPerAccount
} from './configuration.js';
import {
	creditAmounts,
	deliveryContents,
	deliveryTotal,
	deliveryWaits,
	orgCreditLimit,
	orgCreditManaged,
	populateExposureSql,
	populateOverdueSummarySql,
	READ_CREDIT_ENABLED_SQL
} from './credit-sql.js';
import { checked, inChunks } from './order-source.js';
import {
	columns,
	Instant,
	PlainDate as decodePlainDate,
	query,
	SourceRowInvalid,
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

/** The settings, every unaudited DO of a customer under credit control, what those customers owe, and the DOs watched. */
const releaseSnapshot = (kept: keyof typeof limits) => {
	const { customer, from, managed, currency, limit } = limits[kept];
	const judged = `SELECT DISTINCT ${customer} AS FItemID FROM ${from} WHERE ${managed}
 AND EXISTS (SELECT 1 FROM dbo.ICStockBill b WHERE ${deliveryWaits} AND b.FSupplyID=${customer})`;
	const delivery = `CONVERT(varchar(20),b.FInterID) AS fid,ISNULL(b.FCheckerID,0) AS checker_id,
   LTRIM(RTRIM(ISNULL((SELECT TOP (1) FName FROM dbo.t_User WHERE FUserID=b.FCheckerID),''))) AS checker,b.FCancellation AS cancelled,
   LTRIM(RTRIM(ISNULL(b.FBillNo,''))) AS bill_no,CONVERT(varchar(10),b.FDate,23) AS bill_on,CONVERT(varchar(20),b.FSupplyID) AS customer_id,
   ${deliveryContents} AS contents,CONVERT(varchar(40),${deliveryTotal}) AS total,first_so.order_fid`;
	const bills = `dbo.ICStockBill b OUTER APPLY (
    SELECT TOP (1) CONVERT(varchar(20),e.FSourceInterId) AS order_fid FROM dbo.ICStockBillEntry e
    WHERE e.FInterID=b.FInterID AND e.FSourceTranType=81 ORDER BY e.FEntryID) first_so`;
	return `${requireReadAccount}
${READ_CREDIT_ENABLED_SQL}
${populateExposureSql(judged)}
${populateOverdueSummarySql(judged)}
DECLARE @data nvarchar(max) = (
 SELECT ISNULL(@credit_enabled,'0') AS credit_enabled,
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
    ${creditAmounts.map((name) => `CONVERT(varchar(100),ISNULL(x.${name},0)) AS ${name}`).join(',')},
    v.oldest_days,ISNULL(v.invalid_terms,0) AS invalid_terms
   FROM ${from} LEFT JOIN @exp x ON x.customer_id=${customer} LEFT JOIN @ovSummary v ON v.customer_id=${customer}
   WHERE ${customer} IN (${judged}) ORDER BY ${customer} FOR JSON PATH, INCLUDE_NULL_VALUES),'[]')) AS customers,
  JSON_QUERY(COALESCE((
   SELECT TOP (${DELIVERIES + 1}) ${delivery}
   FROM ${bills} WHERE ${deliveryWaits} AND b.FSupplyID IN (${judged})
   ORDER BY b.FInterID FOR JSON PATH, INCLUDE_NULL_VALUES),'[]')) AS unaudited,
  JSON_QUERY(COALESCE((
   SELECT ${delivery}
   FROM ${bills} WHERE b.FTranType=21 AND b.FInterID IN (SELECT CONVERT(int,n.value('.','varchar(20)')) FROM @ids.nodes('/ids/id') AS w(n))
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
	/** The hash of what is on it, and what it adds to what its customer owes. */
	contents: Schema.String.check(Schema.isPattern(/^[0-9A-F]{64}$/)),
	total: decimal,
	order_fid: Schema.NullOr(Schema.String)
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
	oldest_days: Schema.NullOr(whole),
	invalid_terms: whole
});
const Snapshot = Schema.fromJsonString(
	Schema.Struct({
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
const isAmount = (typed: string) => /^\d+(\.\d+)?$/.test(typed);

/** Asks for nothing that changes: it proves that the login may read all a release is judged by. */
export const testCreditReleaseSource = (
	ctx: DatabaseContext,
	account: string,
	kept: keyof typeof limits
) =>
	query(ctx, {
		op: 'call',
		procedure: { schema: 'sys', name: 'sp_executesql' },
		transaction: 'serializable',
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
	| { readonly kind: 'judged'; readonly reasons: readonly CreditBlockReason[] }
	| { readonly kind: 'unjudged'; readonly reason: string };
/** What Kingdee would say of one DO, were it audited now: why it would refuse it, or nothing. */
export const judge = (
	policy: Extract<ReturnType<typeof resolveGlobalCreditPolicy>, { readonly ok: true }>,
	customer: typeof Customer.Type | undefined,
	total: string
): Judged => {
	const passes = { kind: 'judged', reasons: [] } as const;
	if (!customer || !policy.blocking) return passes;
	const { controlRange } = effectiveCustomerControlRange(policy, {
		dayControl: isOn(customer.day_control)
	});
	if (controlRange === 0) return passes;
	const unjudged = (reason: string) =>
		({ kind: 'unjudged', reason: `Kingdee customer ${customer.customer_id}: ${reason}` }) as const;
	if (customer.currency !== 'CNY') return unjudged('its credit is not in CNY');
	if (!isAmount(customer.credit_limit)) return unjudged('its credit limit is no amount');
	if (customer.credit_days < 0) return unjudged('its credit days are below zero');
	if ((controlRange & 2) !== 0 && customer.invalid_terms > 0)
		return unjudged('an open invoice has no valid due date');
	return {
		kind: 'judged',
		reasons: creditBlockReasons({
			controlRange,
			limit: customer.credit_limit,
			used: computeCreditExposure(policy.plan, customer, total),
			creditDays: customer.credit_days,
			oldestDays: customer.oldest_days
		})
	};
};

export const readCreditReleaseSource = Effect.fnUntraced(function* (
	instance: InstanceId<'kingdee'>,
	cursor: Json | null,
	ctx: Pick<SyncCtx<'kingdee'>, 'configuration' | 'request'> & SnapshotQuery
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
			fields: [
				'external_code',
				'delivery_fid',
				'approval_status',
				'approved_content_hash',
				'raise_from',
				'raise_to'
			],
			limit: 5000
		}
	});
	const watched =
		prior?.watched ??
		(yield* openReleases).credit_releases.rows.map(({ delivery_fid }) => delivery_fid);
	const before = prior?.policy === policy ? prior.fingerprint : '';
	const [row] = yield* query(ctx, {
		op: 'call',
		procedure: { schema: 'sys', name: 'sp_executesql' },
		transaction: 'serializable',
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
	yield* oneLedgerPerAccount(
		ctx,
		instance,
		(configuration) => kingdeeCreditAccount(configuration) === account,
		'Enable account-wide credit on one ledger per account set'
	);
	const { credit_releases: releases } = yield* openReleases;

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

	/** The approval a DO's release has, once its approvers have decided it. */
	const approvalOf = (fid: string) => {
		const release = open.get(fid);
		return release?.approval_status === 'approved' && !release.$approval ? release : null;
	};
	const waits = (delivery: typeof Delivery.Type) =>
		delivery.checker_id === 0 && !isOn(delivery.cancelled);
	/** Each customer's DOs that are approved and still to be audited: a raise of the limit is for all of them. */
	const approved = Map.groupBy(
		[...deliveries.values()].flatMap((delivery) => {
			const release = approvalOf(delivery.fid);
			return release && waits(delivery) && release.approved_content_hash === delivery.contents
				? [{ delivery, release }]
				: [];
		}),
		({ delivery }) => delivery.customer_id
	);
	const raiseOf = ({
		raise_from,
		raise_to
	}: Pick<(typeof releases.rows)[number], 'raise_from' | 'raise_to'>): AgreedRaise | null =>
		raise_from === null || raise_to === null ? null : { raise_from, raise_to };
	/** Whether what was agreed for this customer still covers its approved DOs, by the rule the write goes by. */
	const agreed = (customer: typeof Customer.Type | undefined) => {
		if (!customer || !settings.ok || !isAmount(customer.credit_limit)) return true;
		const own = approved.get(customer.customer_id) ?? [];
		return raiseAgreed(
			customer.credit_limit,
			creditNeeded(
				computeCreditExposure(settings.plan, customer, null),
				own.map(({ delivery }) => delivery.total)
			),
			own.flatMap(({ release }) => raiseOf(release) ?? [])
		);
	};

	const moves = [...new Set([...watched, ...deliveries.keys()])].flatMap((fid) => {
		const delivery = deliveries.get(fid);
		const held = open.get(fid);
		const customer = delivery && customers.get(delivery.customer_id);
		const judged: Judged | null =
			delivery && settings.ok && waits(delivery) ? judge(settings, customer, delivery.total) : null;
		if (judged?.kind === 'unjudged') issues.push(judged.reason);
		const approval = approvalOf(fid);
		const state: DeliveryNow =
			!delivery || isOn(delivery.cancelled)
				? { kind: 'void' }
				: delivery.checker_id > 0
					? { kind: 'audited', content_hash: delivery.contents }
					: judged?.kind === 'judged'
						? {
								kind: 'unaudited',
								content_hash: delivery.contents,
								blocked: judged.reasons.length > 0,
								agreed: approval === null || raiseOf(approval) === null || agreed(customer)
							}
						: { kind: 'unjudged' };
		const move = releaseMove(
			held
				? approval
					? { state: 'approved', approved_content_hash: approval.approved_content_hash }
					: { state: 'blocked' }
				: null,
			state
		);
		// one its approvers have yet to decide is theirs, and a write to it would refuse every other release with it
		return move === 'none' || held?.$approval ? [] : [{ fid, move, delivery, judged }];
	});
	const blocked = moves.flatMap(({ delivery, move }) =>
		delivery && move === 'block' ? [delivery] : []
	);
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
			blocked.flatMap(({ order_fid }) => order_fid ?? []),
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
	// a previously closed DO blocked again starts a new cycle row; applied rows remain permanently locked
	const openingFids = blocked.filter(({ fid }) => !open.has(fid)).map(({ fid }) => fid);
	const priorCodes = new Map<string, Set<string>>();
	for (const {
		credit_releases: { rows }
	} of yield* chunked(openingFids, (fids) =>
		ctx.query({
			credit_releases: {
				where: { source: { eq: instance }, delivery_fid: { in: fids } },
				fields: ['delivery_fid', 'external_code'],
				limit: 5000
			}
		})
	)) {
		for (const { delivery_fid, external_code } of rows) {
			const codes = priorCodes.get(delivery_fid) ?? new Set<string>();
			codes.add(external_code);
			priorCodes.set(delivery_fid, codes);
		}
	}
	const nextCode = (fid: string) => {
		const existing = priorCodes.get(fid);
		const base = `do:${fid}`;
		if (!existing || !existing.has(base)) return base;
		let cycle = existing.size + 1;
		while (existing.has(`${base}:${cycle}`)) cycle += 1;
		return `${base}:${cycle}`;
	};
	const billDate = (value: string | null): PlainDate | null =>
		value === null || value <= '1901-01-01' ? null : decodePlainDate(value);

	const identity = (code: string) => ({ $id: code, external_code: code, observed_at });
	const done = new Set<string>();
	const closed = moves.flatMap(({ fid, move, delivery }) => {
		const code = open.get(fid)?.external_code;
		if (!code) return [];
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
		if (source_status === null) return [];
		done.add(fid);
		return [
			{
				...identity(code),
				$version: hash([source_status]),
				source_status,
				...(move === 'release' || move === 'bypass'
					? { released_by: delivery?.checker || null, released_at: observed_at }
					: {})
			}
		];
	});
	// the highest limit seen since a raise was agreed: one lower than it was lowered on purpose
	const seenLimits = [...approved].flatMap(([customer_id, own]) => {
		const limit = customers.get(customer_id)?.credit_limit;
		return limit === undefined || !isAmount(limit)
			? []
			: own.flatMap(({ delivery: { fid }, release }) =>
					release.raise_from !== null &&
					!moves.some((move) => move.fid === fid) &&
					BigDecimal.isGreaterThan(
						BigDecimal.fromStringUnsafe(limit),
						BigDecimal.fromStringUnsafe(release.raise_from)
					)
						? [
								{
									...identity(release.external_code),
									$version: hash(['raise_from', limit]),
									raise_from: limit
								}
							]
						: []
				);
	});
	const opened = yield* checked(() =>
		moves.flatMap(({ fid, move, delivery, judged }) => {
			if (move !== 'block' || !delivery || judged?.kind !== 'judged') return [];
			const party = parties.get(delivery.customer_id);
			if (!party) {
				issues.push(
					`Kingdee customer ${delivery.customer_id} of ${delivery.bill_no} is not synchronized.`
				);
				return [];
			}
			const document = documents.get(`delivery:${fid}`);
			const said = {
				delivery_fid: fid,
				bill_number: delivery.bill_no,
				bill_on: billDate(delivery.bill_on),
				party,
				order:
					document?.order ??
					(delivery.order_fid === null ? null : (orders.get(delivery.order_fid) ?? null)),
				delivery: document?.id ?? null,
				currency: 'CNY' as const,
				source_status: 'blocked' as const,
				bill_amount: delivery.total,
				block_reasons: [...judged.reasons],
				content_hash: delivery.contents,
				released_by: null,
				released_at: null
			};
			const held = open.get(fid);
			const code = held?.external_code ?? nextCode(fid);
			// Derive approval resets from openReleases alone so a concurrent approval committed during the poll is not wiped.
			const resetApproval = held?.approval_status === 'approved';
			return [
				{
					...identity(code),
					// an approval may be taken back twice for the same reason, and each time is news
					$version: hash([said, resetApproval ? observed_at : null]),
					...said,
					...(resetApproval
						? {
								approval_status: 'none' as const,
								route: null,
								raise_from: null,
								raise_to: null,
								approved_content_hash: null
							}
						: {})
				}
			];
		})
	);
	return {
		rows: [...closed, ...seenLimits, ...opened],
		cursor: {
			account,
			policy,
			// a release left to its approvers is looked at again, until what they decide meets what Kingdee holds then
			fingerprint:
				issues.length > 0 || releases.rows.some(({ $approval }) => $approval)
					? ''
					: seen.fingerprint,
			watched: [...new Set([...open.keys(), ...opened.map(({ delivery_fid }) => delivery_fid)])]
				.filter((fid) => !done.has(fid))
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
