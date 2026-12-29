// Which unaudited delivery orders Kingdee would refuse to audit for credit, grouped into one open credit release case
// per customer. Newly blocked DOs for a customer append into that customer's open case; once approved DOs are audited
// (or bypassed), that cycle closes and locks permanently, and any remaining blocked DOs open a fresh cycle on the next
// page so `one_open_per_party` holds natively in PostgreSQL.
import { BigDecimal, Effect, Schema } from 'effect';
import type { Id, InstanceId, Json, SnapshotQuery, SyncCtx } from '@norbital-ai/fuselage';
import { hash } from '../../service/commercial/io.js';
import {
	allocateDeliverySlots,
	approvedHashByFid,
	computeCreditExposure,
	creditBlockReasons,
	effectiveCustomerControlRange,
	formatBillNumbers,
	releaseMove,
	resolveGlobalCreditPolicy,
	sortCreditDeliveries,
	sumDeliveryAmounts,
	type CreditBlockReason,
	type CreditReleaseDeliveryAmount,
	type CreditReleaseDeliveryItem,
	type DeliveryNow
} from '../../service/credit_release/+service.js';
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
import { columns, Instant, query, SourceRowInvalid, type DatabaseContext } from './polling.js';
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

const billDateText = (value: string | null): string | null =>
	value === null || value <= '1901-01-01' ? null : value;

const unionReasons = (
	items: readonly { readonly block_reasons: readonly CreditBlockReason[] }[]
): CreditBlockReason[] => {
	const set = new Set<CreditBlockReason>();
	for (const item of items) for (const reason of item.block_reasons) set.add(reason);
	return (['over_limit', 'overdue'] as const).filter((r) => set.has(r));
};

const amountsFor = (
	items: readonly CreditReleaseDeliveryItem[],
	byFid: ReadonlyMap<string, string>
): CreditReleaseDeliveryAmount[] =>
	items.flatMap(({ fid }) => {
		const amount = byFid.get(fid);
		return amount === undefined ? [] : [{ fid, amount }];
	});

const payloadSignature = (input: {
	readonly source_status: string;
	readonly deliveries: readonly CreditReleaseDeliveryItem[];
	readonly delivery_amounts: readonly CreditReleaseDeliveryAmount[];
	readonly block_reasons: readonly CreditBlockReason[];
	readonly total_amount: string | null;
	readonly bill_numbers: string;
}) => hash([input]);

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

	const openReleasesQuery = ctx.query.credit_releases({
		name: 'default',
		where: { source: { eq: instance }, source_status: { eq: 'blocked' } },
		limit: 5000,
		omit: ['source', 'order_links']
	});
	const initialOpen = prior ? null : yield* openReleasesQuery;
	const watched =
		prior?.watched ??
		[
			...new Set(
				(initialOpen?.rows ?? []).flatMap((row) =>
					row.deliveries.filter((d) => d.status === 'blocked').map((d) => d.fid)
				)
			)
		].sort();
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
	const releases = yield* openReleasesQuery;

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
	const openByCustomerCode = new Map<string, (typeof releases.rows)[number]>();
	for (const rel of releases.rows) {
		const code = rel.party?.external_code;
		if (code) openByCustomerCode.set(code, rel);
	}
	const deliveriesByFid = new Map(
		[...now.watched, ...now.unaudited.slice(0, DELIVERIES)].map((one) => [one.fid, one])
	);
	const waits = (delivery: typeof Delivery.Type) =>
		delivery.checker_id === 0 && !isOn(delivery.cancelled);

	// Judge all unaudited DOs once and group blocked DOs by customer_id
	const judgedByFid = new Map<string, Judged>();
	const blockedDeliveriesByCustomer = new Map<string, (typeof Delivery.Type)[]>();
	for (const delivery of deliveriesByFid.values()) {
		if (!settings.ok || !waits(delivery)) continue;
		const customer = customers.get(delivery.customer_id);
		const judged = judge(settings, customer, delivery.total);
		judgedByFid.set(delivery.fid, judged);
		if (judged.kind === 'unjudged') issues.push(judged.reason);
		if (judged.kind === 'judged' && judged.reasons.length > 0) {
			const list = blockedDeliveriesByCustomer.get(delivery.customer_id) ?? [];
			list.push(delivery);
			blockedDeliveriesByCustomer.set(delivery.customer_id, list);
		}
	}

	const allCustomerCodes = new Set<string>([
		...openByCustomerCode.keys(),
		...blockedDeliveriesByCustomer.keys()
	]);
	const relevantDeliveries = [...allCustomerCodes].flatMap((code) => {
		const list = blockedDeliveriesByCustomer.get(code) ?? [];
		const open = openByCustomerCode.get(code);
		const extra = (open?.deliveries ?? []).flatMap((d) => {
			const live = deliveriesByFid.get(d.fid);
			return live ? [live] : [];
		});
		return [...list, ...extra];
	});

	const chunked = <T, A, E, R>(
		values: readonly T[],
		read: (chunk: T[]) => Effect.Effect<A, E, R>
	) => Effect.forEach(inChunks([...new Set(values)]), read);

	const parties = new Map(
		(yield* chunked([...allCustomerCodes], (codes) =>
			ctx.query.parties({
				name: 'default',
				where: {
					source: { eq: instance },
					kind: { ne: 'supplier' },
					external_code: { in: codes }
				},
				limit: codes.length
			})
		)).flatMap(({ rows }) => rows.map((party) => [party.external_code, party.id]))
	);
	const documents = new Map(
		(yield* chunked(
			relevantDeliveries.map(({ fid }) => `delivery:${fid}`),
			(erpIds) =>
				ctx.query.transactions({
					name: 'row',
					where: { source: { eq: instance }, erp_id: { in: erpIds } },
					limit: erpIds.length
				})
		)).flatMap(({ rows }) => rows.map((one) => [one.erp_id, one]))
	);
	const ordersByFid = new Map<string, { readonly id: Id<'orders'>; readonly number: string }>();
	for (const { rows } of yield* chunked(
		relevantDeliveries.flatMap(({ order_fid }) => order_fid ?? []),
		(fids) =>
			ctx.query.orders({
				name: 'row',
				where: {
					ledger: { eq: instance },
					direction: { eq: 'sales' },
					kingdee_fid: { in: fids }
				},
				limit: fids.length
			})
	)) {
		for (const one of rows) {
			if (one.kingdee_fid) ordersByFid.set(one.kingdee_fid, { id: one.id, number: one.number });
		}
	}
	const ordersById = new Map<string, string>(
		[...ordersByFid.values()].map(({ id: oid, number }) => [oid, number])
	);
	const docOrderIds = [
		...new Set(
			[...documents.values()].flatMap(({ order }) =>
				order && !ordersById.has(order) ? [order] : []
			)
		)
	];
	for (const { rows } of yield* chunked(docOrderIds, (ids) =>
		ctx.query.orders({
			name: 'row',
			where: { id: { in: ids } },
			limit: ids.length
		})
	)) {
		for (const one of rows) ordersById.set(one.id, one.number);
	}

	// Find prior cycle codes for customers opening a fresh credit release cycle
	const openingPartyIds = [...allCustomerCodes].flatMap((code) => {
		if (openByCustomerCode.has(code)) return [];
		const partyId = parties.get(code);
		return partyId ? [partyId] : [];
	});
	const priorCodesByParty = new Map<string, Set<string>>();
	for (const { rows } of yield* chunked(openingPartyIds, (partyIds) =>
		ctx.query.credit_releases({
			name: 'row',
			where: { source: { eq: instance }, party: { in: partyIds } },
			limit: 5000
		})
	)) {
		for (const { party, external_code } of rows) {
			const codes = priorCodesByParty.get(party) ?? new Set<string>();
			codes.add(external_code);
			priorCodesByParty.set(party, codes);
		}
	}
	const nextCycleCode = (customerCode: string, partyId: Id<'parties'>) => {
		const existing = priorCodesByParty.get(partyId);
		const base = `party:${customerCode}`;
		if (!existing || !existing.has(base)) return base;
		let cycle = existing.size + 1;
		while (existing.has(`${base}:${cycle}`)) cycle += 1;
		return `${base}:${cycle}`;
	};

	const toDeliveryItem = (
		delivery: typeof Delivery.Type,
		reasons: readonly CreditBlockReason[],
		prev?: CreditReleaseDeliveryItem
	): CreditReleaseDeliveryItem => {
		const doc = documents.get(`delivery:${delivery.fid}`);
		const fromOrderFid =
			delivery.order_fid !== null ? (ordersByFid.get(delivery.order_fid)?.id ?? null) : null;
		const linkedOrder = doc?.order ?? fromOrderFid ?? prev?.order ?? null;
		const fromOrderMap = linkedOrder !== null ? (ordersById.get(linkedOrder) ?? null) : null;
		const orderNumber = fromOrderMap ?? prev?.order_number ?? null;
		return {
			fid: delivery.fid,
			bill_number: delivery.bill_no,
			bill_on: billDateText(delivery.bill_on),
			order: linkedOrder,
			order_number: orderNumber,
			delivery: doc?.id ?? prev?.delivery ?? null,
			block_reasons: [...reasons],
			content_hash: delivery.contents,
			status: 'blocked',
			released_by: null,
			released_at: null
		};
	};

	const identity = (code: string) => ({ $id: code, external_code: code, observed_at });
	const emittedRows: Record<string, Json>[] = [];
	const nextWatched = new Set<string>();
	let hasFollowUpCycle = false;

	for (const customerCode of [...allCustomerCodes].sort()) {
		const open = openByCustomerCode.get(customerCode);
		const liveBlocked = blockedDeliveriesByCustomer.get(customerCode) ?? [];
		const customer = customers.get(customerCode);
		const partyId = open?.party ? open.party.id : parties.get(customerCode);
		if (!partyId) {
			for (const delivery of liveBlocked) {
				issues.push(
					`Kingdee customer ${delivery.customer_id} of ${delivery.bill_no} is not synchronized.`
				);
			}
			continue;
		}

		// Case 1: No currently open release for this customer -> open a fresh cycle if any DO is blocked.
		if (!open) {
			if (liveBlocked.length === 0) continue;
			const items = sortCreditDeliveries(
				liveBlocked.map((delivery) => {
					const judged = judgedByFid.get(delivery.fid);
					return toDeliveryItem(delivery, judged?.kind === 'judged' ? judged.reasons : []);
				})
			);
			const amountsMap = new Map(liveBlocked.map((d) => [d.fid, d.total]));
			const delivery_amounts = amountsFor(items, amountsMap);
			const total_amount = sumDeliveryAmounts(delivery_amounts.map((a) => a.amount));
			const block_reasons = unionReasons(items);
			const bill_numbers = formatBillNumbers(items);
			const code = nextCycleCode(customerCode, partyId);
			for (const d of items) nextWatched.add(d.fid);
			emittedRows.push({
				...identity(code),
				$version: hash(['open', items, delivery_amounts]),
				party: partyId,
				currency: 'CNY',
				source_status: 'blocked',
				deliveries: items,
				delivery_amounts,
				delivery_count: items.length,
				bill_numbers,
				total_amount,
				block_reasons,
				released_by: null,
				released_at: null
			});
			continue;
		}

		// Case 2: Customer already has an open release row -> evaluate every existing DO + any newly blocked DOs.
		const isApproved = open.approval_status === 'approved' && !open.$approval;
		const approvedFids = new Set(open.approved_fids ?? []);
		const approvedHashes = approvedHashByFid(open.approved_hashes);
		const amountsMap = new Map<string, string>(
			(open.delivery_amounts ?? []).map((a) => [a.fid, a.amount])
		);
		for (const delivery of deliveriesByFid.values()) {
			if (delivery.customer_id === customerCode) amountsMap.set(delivery.fid, delivery.total);
		}

		// Pre-evaluate live fit for approved permanent raises
		const permanentAgreedLimit =
			isApproved &&
			open.route === 'permanent' &&
			open.raise_from !== null &&
			open.raise_to !== null &&
			customer &&
			settings.ok &&
			isAmount(customer.credit_limit)
				? !BigDecimal.isLessThan(
						BigDecimal.fromStringUnsafe(customer.credit_limit),
						BigDecimal.fromStringUnsafe(open.raise_from)
					)
					? open.raise_to
					: null
				: undefined;
		const owedBaseline =
			customer && settings.ok ? computeCreditExposure(settings.plan, customer, null) : null;

		const existingByFid = new Map(open.deliveries.map((d) => [d.fid, d]));
		const resolvedItems: CreditReleaseDeliveryItem[] = [];
		const remainingBlocked: CreditReleaseDeliveryItem[] = [];
		let anyApprovedEdited = false;
		let anyUnjudged = false;

		for (const prev of open.deliveries) {
			if (prev.status !== 'blocked') {
				resolvedItems.push(prev);
				continue;
			}
			const delivery = deliveriesByFid.get(prev.fid);
			const judged = delivery ? (judgedByFid.get(prev.fid) ?? null) : null;
			const prevApprovedHash = approvedHashes.get(prev.fid) ?? null;
			const wasApproved =
				isApproved &&
				(approvedFids.size === 0 || approvedFids.has(prev.fid)) &&
				prevApprovedHash !== null;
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
									agreed: true
								}
							: { kind: 'unjudged' };
			if (state.kind === 'unjudged') {
				anyUnjudged = true;
				remainingBlocked.push(prev);
				continue;
			}
			const move = releaseMove(
				wasApproved
					? { state: 'approved', approved_content_hash: prevApprovedHash }
					: { state: 'blocked' },
				state
			);
			if (move === 'release') {
				resolvedItems.push({
					...prev,
					status: 'released',
					released_by: delivery?.checker || null,
					released_at: observed_at
				});
			} else if (move === 'bypass') {
				resolvedItems.push({
					...prev,
					status: 'bypassed',
					released_by: delivery?.checker || null,
					released_at: observed_at
				});
			} else if (move === 'clear') {
				resolvedItems.push({ ...prev, status: 'cleared' });
			} else if (move === 'withdraw') {
				resolvedItems.push({ ...prev, status: 'withdrawn' });
			} else if (move === 'none') {
				// Still waiting as approved (unchanged)
				remainingBlocked.push(prev);
			} else if (move === 'block' && delivery) {
				if (wasApproved && delivery.contents !== prevApprovedHash) {
					anyApprovedEdited = true;
				}
				const reasons = judged?.kind === 'judged' ? judged.reasons : prev.block_reasons;
				remainingBlocked.push(toDeliveryItem(delivery, reasons, prev));
			}
		}

		// Append any newly blocked DOs for this customer that aren't already in open.deliveries
		for (const delivery of liveBlocked) {
			if (existingByFid.has(delivery.fid)) continue;
			const judged = judgedByFid.get(delivery.fid);
			remainingBlocked.push(
				toDeliveryItem(delivery, judged?.kind === 'judged' ? judged.reasons : [])
			);
		}

		const releasedCount = resolvedItems.filter((d) => d.status === 'released').length;
		const bypassedCount = resolvedItems.filter((d) => d.status === 'bypassed').length;

		// For an approved permanent release, determine which remaining approved DOs still fit under the approved ceiling.
		const waitingApproved = isApproved
			? sortCreditDeliveries(
					remainingBlocked.filter((d) => {
						const expected = approvedHashes.get(d.fid);
						return (
							(approvedFids.size === 0 || approvedFids.has(d.fid)) &&
							expected !== undefined &&
							d.content_hash === expected
						);
					})
				)
			: [];
		let stillWaitingFits = waitingApproved.length > 0;
		let limitLowered = false;
		if (
			isApproved &&
			open.route === 'permanent' &&
			waitingApproved.length > 0 &&
			customer &&
			owedBaseline !== null
		) {
			if (permanentAgreedLimit === null) {
				limitLowered = true;
				stillWaitingFits = false;
			} else if (permanentAgreedLimit !== undefined && isAmount(customer.credit_limit)) {
				const slots = allocateDeliverySlots(
					customer.credit_limit,
					permanentAgreedLimit,
					owedBaseline,
					waitingApproved.map((d) => ({ fid: d.fid, amount: amountsMap.get(d.fid) ?? null }))
				);
				stillWaitingFits = slots.fitting.length > 0;
			}
		}

		const shouldCloseAsReleased =
			isApproved &&
			releasedCount > 0 &&
			(!stillWaitingFits || waitingApproved.length === 0) &&
			!anyUnjudged;
		const shouldCloseAsBypassed = !shouldCloseAsReleased && bypassedCount > 0 && !anyUnjudged;
		const shouldCloseAsClearedOrWithdrawn =
			!shouldCloseAsReleased &&
			!shouldCloseAsBypassed &&
			remainingBlocked.length === 0 &&
			!anyUnjudged;

		if (shouldCloseAsReleased || shouldCloseAsBypassed || shouldCloseAsClearedOrWithdrawn) {
			const closedStatus = shouldCloseAsReleased
				? ('released' as const)
				: shouldCloseAsBypassed
					? ('bypassed' as const)
					: resolvedItems.some((d) => d.status === 'cleared')
						? ('cleared' as const)
						: ('withdrawn' as const);
			const closedDeliveries = sortCreditDeliveries(resolvedItems);
			const closedAmounts = amountsFor(closedDeliveries, amountsMap);
			const checkers = [
				...new Set(closedDeliveries.flatMap((d) => (d.released_by ? [d.released_by] : [])))
			];
			emittedRows.push({
				...identity(open.external_code),
				$version: hash(['close', closedStatus, closedDeliveries]),
				source_status: closedStatus,
				deliveries: closedDeliveries,
				delivery_amounts: closedAmounts,
				delivery_count: closedDeliveries.length,
				bill_numbers: formatBillNumbers(closedDeliveries),
				total_amount: sumDeliveryAmounts(closedAmounts.map((a) => a.amount)),
				block_reasons: unionReasons(closedDeliveries),
				...(closedStatus === 'released' || closedStatus === 'bypassed'
					? {
							released_by: checkers.length > 0 ? checkers.join(', ') : null,
							released_at: observed_at
						}
					: {})
			});
			// Remaining blocked DOs (e.g. overflow DOs or newly blocked DOs) open a fresh cycle on the immediate next page!
			if (remainingBlocked.length > 0) {
				hasFollowUpCycle = true;
				for (const d of remainingBlocked) nextWatched.add(d.fid);
			}
			continue;
		}

		// Case 2b: Release stays open (`source_status: 'blocked'`).
		// Drop cleared/withdrawn DOs from an unapproved open case; keep resolved released DOs during an in-flight approved case.
		const keptItems = sortCreditDeliveries([
			...(isApproved ? resolvedItems : []),
			...remainingBlocked
		]);
		for (const d of remainingBlocked) nextWatched.add(d.fid);

		// Determine if an active approval must be reset (DO changed in Kingdee, limit lowered, or zero approved DOs fit).
		const mustResetApproval =
			isApproved && releasedCount === 0 && (anyApprovedEdited || limitLowered || !stillWaitingFits);

		const finalDeliveries = keptItems;
		const finalAmounts = amountsFor(finalDeliveries, amountsMap);
		const activeForTotals = finalDeliveries.filter(
			(d) => d.status === 'blocked' || d.status === 'released'
		);
		const finalTotal = sumDeliveryAmounts(
			activeForTotals.map((d) => amountsMap.get(d.fid) ?? null)
		);
		const finalReasons = unionReasons(remainingBlocked);
		const finalBills = formatBillNumbers(finalDeliveries);

		// Check if live limit rose above `raise_from` while an approved permanent release waits (ratchet high-water mark).
		const raisedLimit =
			isApproved &&
			!mustResetApproval &&
			open.route === 'permanent' &&
			open.raise_from !== null &&
			customer &&
			isAmount(customer.credit_limit) &&
			BigDecimal.isGreaterThan(
				BigDecimal.fromStringUnsafe(customer.credit_limit),
				BigDecimal.fromStringUnsafe(open.raise_from)
			)
				? customer.credit_limit
				: null;

		const prevSig = payloadSignature({
			source_status: open.source_status,
			deliveries: open.deliveries,
			delivery_amounts: open.delivery_amounts ?? [],
			block_reasons: open.block_reasons ?? [],
			total_amount: open.total_amount ?? null,
			bill_numbers: open.bill_numbers
		});
		const nextSig = payloadSignature({
			source_status: 'blocked',
			deliveries: finalDeliveries,
			delivery_amounts: finalAmounts,
			block_reasons: finalReasons,
			total_amount: finalTotal,
			bill_numbers: finalBills
		});

		// Emit NOTHING when nothing on this customer's case actually changed (preserves pending $approval untouched!).
		if (prevSig === nextSig && !mustResetApproval && raisedLimit === null) continue;

		emittedRows.push({
			...identity(open.external_code),
			$version: hash([nextSig, mustResetApproval ? observed_at : null, raisedLimit]),
			source_status: 'blocked',
			deliveries: finalDeliveries,
			delivery_amounts: finalAmounts,
			delivery_count: finalDeliveries.length,
			bill_numbers: finalBills,
			total_amount: finalTotal,
			block_reasons: finalReasons,
			...(raisedLimit !== null ? { raise_from: raisedLimit } : {}),
			...(mustResetApproval
				? {
						approval_status: 'none',
						route: null,
						raise_from: null,
						raise_to: null,
						approved_fids: null,
						approved_hashes: null
					}
				: {})
		});
	}

	return {
		rows: emittedRows,
		cursor: {
			account,
			policy,
			// Clear fingerprint when a follow-up cycle must open on the next page or when issues require re-checking.
			fingerprint: issues.length > 0 || hasFollowUpCycle ? '' : seen.fingerprint,
			watched: [...nextWatched].sort()
		},
		more: hasFollowUpCycle,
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
