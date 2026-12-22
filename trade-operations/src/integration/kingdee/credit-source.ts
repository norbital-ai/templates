import { BigDecimal, Effect, Schema } from 'effect';
import type { InstanceId, StoredRow, SyncCtx, Json } from '@norbital-ai/fuselage';
import {
	computeCreditExposure,
	creditBlockReasons,
	effectiveCustomerControlRange,
	resolveGlobalCreditPolicy,
	type CreditControlScope,
	type CreditEnforcementMode
} from '../../lib/credit-release.js';
import {
	kingdeeCreditAccount,
	kingdeeCreditPolicyOf,
	kingdeeOrgCreditPolicy,
	oneLedgerPerAccount,
	type KingdeeCreditPolicy
} from './configuration.js';
import { answer, readChangedSnapshot } from './changed-snapshot.js';
import {
	orgCreditLimit,
	orgCreditManaged,
	populateExposureSql,
	populateOverdueSummarySql,
	READ_CREDIT_ENABLED_SQL
} from './credit-sql.js';
import { checked, inChunks } from './order-source.js';
import { SourceRowInvalid, SourceUnavailable, type DatabaseContext } from './polling.js';
import { requireReadAccount } from './sql.js';

const creditOptionsJsonSql = `JSON_QUERY(COALESCE((SELECT TOP (2) LTRIM(RTRIM(CONVERT(varchar(1000),FMainAmtCustom))) AS mask,
  LTRIM(RTRIM(CONVERT(varchar(1000),FRangeCustom))) AS control_range,
  ISNULL(FCreditControl,0) AS control,
  ISNULL(FCreditObject,0) AS credit_object
  FROM dbo.ICCreditOption WHERE FGroupID=2 FOR JSON PATH, INCLUDE_NULL_VALUES),'[]')) AS options`;

const creditFieldsJsonSql = `JSON_QUERY(COALESCE((SELECT TOP (65) FBitMask AS bit, LTRIM(RTRIM(FCaption)) AS caption, LTRIM(RTRIM(FOperator)) AS operator
  FROM dbo.ICCreditField WHERE FPreFixPara='0' ORDER BY FBitMask,FCaption
  FOR JSON PATH, INCLUDE_NULL_VALUES),'[]')) AS fields`;

// Global KIS sales-out credit control state (mirrors IC/CreditEnable + ICCreditOption FGroupID=2).
const creditControlSnapshot = `${requireReadAccount}
${READ_CREDIT_ENABLED_SQL}
DECLARE @data nvarchar(max) = (/* kingdee-credit-control */
 SELECT ISNULL(@credit_enabled,'0') AS credit_enabled,
 ${creditOptionsJsonSql},
 ${creditFieldsJsonSql}
 FOR JSON PATH, WITHOUT_ARRAY_WRAPPER);
SET @data=COALESCE(@data,N'{}');
DECLARE @fingerprint varchar(64) = CONVERT(varchar(64),HASHBYTES('SHA2_256',@data),2);
SELECT @fingerprint AS fingerprint,
 CONVERT(bit,CASE WHEN DATALENGTH(@data)>1000000 THEN 1 ELSE 0 END) AS oversized,
 CASE WHEN DATALENGTH(@data)<=1000000 AND @fingerprint<>@prior THEN @data END AS entries,
 CONVERT(varchar(33),SYSUTCDATETIME(),126)+'Z' AS observed_at;`;

// KIS sales-out credit: the catalogue chooses signed terms, never an installation-specific view.
const creditSnapshot = `${requireReadAccount}
${READ_CREDIT_ENABLED_SQL}
${populateExposureSql('SELECT DISTINCT FItemID FROM dbo.ICCreditObject')}
${populateOverdueSummarySql('SELECT DISTINCT FItemID FROM dbo.ICCreditObject')}
DECLARE @data nvarchar(max) = (/* kingdee-native-credit */
 SELECT ISNULL(@credit_enabled,'0') AS credit_enabled,
 ${creditOptionsJsonSql},
 ${creditFieldsJsonSql},
 JSON_QUERY(COALESCE((SELECT TOP (1001) CONVERT(varchar(20),c.FItemID) AS customer_id,
  CONVERT(bit,CASE WHEN o.FItemID IS NOT NULL THEN 1 ELSE 0 END) AS known_customer,
  CASE WHEN u.FDeleted=0 AND u.FNumber IN ('CNY','RMB') THEN 'CNY' END AS currency,
  CONVERT(varchar(100),c.FAmount) AS credit_limit, ISNULL(c.FCreditDays,0) AS credit_days,
  CONVERT(bit,CASE WHEN ISNULL(c.FDayControl,0)<>0 THEN 1 ELSE 0 END) AS day_control,
  CONVERT(varchar(100),ISNULL(x.invoices_audited,0)) AS invoices_audited,
  CONVERT(varchar(100),ISNULL(x.invoices_paid,0)) AS invoices_paid,
  CONVERT(varchar(100),ISNULL(x.refunds_unsettled,0)) AS refunds_unsettled,
  CONVERT(varchar(100),ISNULL(x.receipts_unsettled,0)) AS receipts_unsettled,
  CONVERT(varchar(100),ISNULL(x.advances_unsettled,0)) AS advances_unsettled,
  CONVERT(varchar(100),ISNULL(x.stock_out_audited,0)) AS stock_out_audited,
  CONVERT(varchar(100),ISNULL(x.stock_out_hooked,0)) AS stock_out_hooked,
  v.oldest_days, ISNULL(v.invalid_terms,0) AS invalid_terms
 FROM dbo.ICCreditObject c
 LEFT JOIN dbo.t_Organization o ON o.FItemID=c.FItemID
 LEFT JOIN dbo.t_Currency u ON u.FCurrencyID=c.FCurrencyID
 LEFT JOIN @exp x ON x.customer_id=c.FItemID
 LEFT JOIN @ovSummary v ON v.customer_id=c.FItemID
 ORDER BY c.FItemID FOR JSON PATH, INCLUDE_NULL_VALUES),'[]')) AS customers
 FOR JSON PATH, WITHOUT_ARRAY_WRAPPER);
${answer}`;

// KIS customer-master credit (t_Organization.FIsCreditMgr + FCreditLimit, with ICCreditObject's credit days & day control)
// with AR + unhooked sales-out exposure + overdue AR, governed by global IC/CreditEnable + ICCreditOption.
const orgCreditCustomers = `SELECT DISTINCT o.FItemID FROM dbo.t_Organization o WHERE ${orgCreditManaged}`;
const orgCreditSnapshot = `${requireReadAccount}
${READ_CREDIT_ENABLED_SQL}
${populateExposureSql(orgCreditCustomers)}
${populateOverdueSummarySql(orgCreditCustomers)}
DECLARE @data nvarchar(max) = (/* kingdee-org-credit */
 SELECT ISNULL(@credit_enabled,'0') AS credit_enabled,
 ${creditOptionsJsonSql},
 ${creditFieldsJsonSql},
 JSON_QUERY(COALESCE((SELECT TOP (2001) CONVERT(varchar(20),o.FItemID) AS customer_id,
  'CNY' AS currency,
  ${orgCreditLimit} AS credit_limit,
  ISNULL(ic.FCreditDays,0) AS credit_days,
  CONVERT(bit,CASE WHEN ic.FItemID IS NOT NULL THEN 1 ELSE 0 END) AS credit_object_present,
  CONVERT(bit,CASE WHEN ISNULL(ic.FDayControl,0)<>0 THEN 1 ELSE 0 END) AS day_control,
  CONVERT(varchar(100),ISNULL(x.invoices_audited,0)) AS invoices_audited,
  CONVERT(varchar(100),ISNULL(x.invoices_paid,0)) AS invoices_paid,
  CONVERT(varchar(100),ISNULL(x.refunds_unsettled,0)) AS refunds_unsettled,
  CONVERT(varchar(100),ISNULL(x.receipts_unsettled,0)) AS receipts_unsettled,
  CONVERT(varchar(100),ISNULL(x.advances_unsettled,0)) AS advances_unsettled,
  CONVERT(varchar(100),ISNULL(x.stock_out_audited,0)) AS stock_out_audited,
  CONVERT(varchar(100),ISNULL(x.stock_out_hooked,0)) AS stock_out_hooked,
  v.oldest_days,
  ISNULL(v.invalid_terms,0) AS invalid_terms
 FROM dbo.t_Organization o
 OUTER APPLY (SELECT TOP (1) c.FItemID, c.FCreditDays, c.FDayControl FROM dbo.ICCreditObject c WHERE c.FItemID=o.FItemID AND ISNULL(c.FCreditClass,0)=0) ic
 LEFT JOIN @exp x ON x.customer_id=o.FItemID
 LEFT JOIN @ovSummary v ON v.customer_id=o.FItemID
 WHERE ${orgCreditManaged}
 ORDER BY o.FItemID FOR JSON PATH, INCLUDE_NULL_VALUES),'[]')) AS customers
 FOR JSON PATH, WITHOUT_ARRAY_WRAPPER);
${answer}`;

const precise = Schema.String.check(Schema.isPattern(/^-?\d+(\.\d+)?$/));
const integer = Schema.Number.check(Schema.isInt());
const bitFlag = Schema.Union([Schema.Boolean, integer]);
const isBitSet = (value: boolean | number | undefined, fallback: boolean): boolean =>
	value === undefined ? fallback : typeof value === 'boolean' ? value : value !== 0;

const optionSchema = Schema.Struct({
	mask: Schema.String,
	control_range: Schema.String,
	control: integer,
	credit_object: Schema.optionalKey(Schema.NullOr(integer))
});
const fieldSchema = Schema.Struct({
	bit: integer,
	caption: Schema.String,
	operator: Schema.String
});

const controlPayload = Schema.fromJsonString(
	Schema.Struct({
		credit_enabled: Schema.String,
		options: Schema.Array(optionSchema),
		fields: Schema.optionalKey(Schema.Array(fieldSchema))
	})
);

const payload = Schema.fromJsonString(
	Schema.Struct({
		credit_enabled: Schema.String,
		options: Schema.Array(optionSchema),
		fields: Schema.Array(fieldSchema),
		customers: Schema.Array(
			Schema.Struct({
				customer_id: Schema.String.check(Schema.isPattern(/^[1-9]\d*$/)),
				known_customer: Schema.Literal(true),
				currency: Schema.Literal('CNY'),
				credit_limit: precise,
				credit_days: integer,
				day_control: Schema.optionalKey(bitFlag),
				invoices_audited: precise,
				invoices_paid: precise,
				refunds_unsettled: precise,
				receipts_unsettled: precise,
				advances_unsettled: precise,
				stock_out_audited: precise,
				stock_out_hooked: precise,
				oldest_days: Schema.NullOr(integer),
				invalid_terms: integer
			})
		)
	})
);
// A snapshot keeps its account pin and the fingerprint of the payload it last applied: an unchanged one is not sent.
const checkpoint = Schema.Struct({
	account: Schema.String,
	fingerprint: Schema.optionalKey(Schema.String)
});
const invalid = (column: string, reason: string) => new SourceRowInvalid({ column, reason });

type ObservedSnapshotRow = {
	readonly customer_id: string;
	readonly currency: 'CNY';
	readonly credit_limit: string;
	readonly credit_days: number;
	readonly credit_used: string;
	readonly credit_hold: boolean;
	readonly credit_managed: boolean;
	readonly credit_object_present: boolean;
	readonly day_control: boolean;
	readonly control_mode: CreditEnforcementMode;
	readonly control_scope: CreditControlScope;
};

/** Each customer's credit as Kingdee's credit table holds it. */
const tableCredit = (entries: string) => {
	const page = Schema.decodeUnknownSync(payload)(entries);
	const resolved = resolveGlobalCreditPolicy({
		isOrgPolicy: false,
		creditEnabled: page.credit_enabled,
		options: page.options,
		fields: page.fields
	});
	if (!resolved.ok) throw invalid(resolved.column, resolved.reason);
	if (page.customers.length > 1000)
		throw invalid('ICCreditObject', 'Credit exceeds its customer bound');
	const seen = new Set<string>();
	const rows: ObservedSnapshotRow[] = page.customers.map((row) => {
		const limit = BigDecimal.fromStringUnsafe(row.credit_limit);
		const dayControl = isBitSet(row.day_control, true);
		const effective = effectiveCustomerControlRange(resolved, {
			creditManaged: true,
			dayControl
		});
		if (
			seen.has(row.customer_id) ||
			BigDecimal.isNegative(limit) ||
			row.credit_days < 0 ||
			((effective.controlRange & 2) !== 0 && row.invalid_terms !== 0)
		)
			throw invalid(
				'ICCreditObject',
				'Credit requires a unique CNY limit, nonnegative credit days and valid invoice dates'
			);
		seen.add(row.customer_id);
		// A customer snapshot has no proposed DO: current-document credit is added only at audit.
		const used = computeCreditExposure(resolved.plan, row, null);
		const credit_hold =
			effective.blocking &&
			creditBlockReasons({
				controlRange: effective.controlRange,
				limit: row.credit_limit,
				used,
				creditDays: row.credit_days,
				oldestDays: row.oldest_days
			}).length > 0;
		return {
			customer_id: row.customer_id,
			currency: row.currency,
			credit_limit: row.credit_limit,
			credit_days: row.credit_days,
			credit_used: used,
			credit_hold,
			credit_managed: true,
			credit_object_present: true,
			day_control: dayControl,
			control_mode: resolved.enforcement,
			control_scope: effective.scope
		};
	});
	return { rows, enforcement: resolved.enforcement };
};

const orgPayload = Schema.fromJsonString(
	Schema.Struct({
		credit_enabled: Schema.String,
		options: Schema.Array(optionSchema),
		fields: Schema.optionalKey(Schema.Array(fieldSchema)),
		customers: Schema.Array(
			Schema.Struct({
				customer_id: Schema.String.check(Schema.isPattern(/^[1-9]\d*$/)),
				currency: Schema.Literal('CNY'),
				credit_limit: precise,
				credit_days: Schema.optionalKey(integer),
				credit_object_present: Schema.optionalKey(bitFlag),
				day_control: Schema.optionalKey(bitFlag),
				invoices_audited: precise,
				invoices_paid: precise,
				refunds_unsettled: precise,
				receipts_unsettled: precise,
				advances_unsettled: precise,
				stock_out_audited: precise,
				stock_out_hooked: precise,
				oldest_days: Schema.optionalKey(Schema.NullOr(integer)),
				invalid_terms: Schema.optionalKey(integer)
			})
		)
	})
);
/** Each customer's credit as the customer's card holds it. */
const cardCredit = (entries: string) => {
	const page = Schema.decodeUnknownSync(orgPayload)(entries);
	const resolved = resolveGlobalCreditPolicy({
		isOrgPolicy: true,
		creditEnabled: page.credit_enabled,
		options: page.options,
		fields: page.fields
	});
	if (!resolved.ok) throw invalid(resolved.column, resolved.reason);
	if (page.customers.length > 2000)
		throw invalid('t_Organization', 'Credit exceeds its customer bound');
	const seen = new Set<string>();
	const rows: ObservedSnapshotRow[] = page.customers.map((row) => {
		const limit = BigDecimal.fromStringUnsafe(row.credit_limit);
		const creditDays = row.credit_days ?? 0;
		const creditObjectPresent = isBitSet(row.credit_object_present, false);
		const dayControl = isBitSet(row.day_control, true);
		const effective = effectiveCustomerControlRange(resolved, {
			creditManaged: true,
			dayControl
		});
		if (
			seen.has(row.customer_id) ||
			BigDecimal.isNegative(limit) ||
			creditDays < 0 ||
			((effective.controlRange & 2) !== 0 && (row.invalid_terms ?? 0) !== 0)
		)
			throw invalid(
				't_Organization',
				'Credit requires a unique nonnegative CNY limit and valid invoice dates'
			);
		seen.add(row.customer_id);
		const used = computeCreditExposure(resolved.plan, row, null);
		const credit_hold =
			effective.blocking &&
			creditBlockReasons({
				controlRange: effective.controlRange,
				limit: row.credit_limit,
				used,
				creditDays,
				oldestDays: row.oldest_days ?? null
			}).length > 0;
		return {
			customer_id: row.customer_id,
			currency: row.currency,
			credit_limit: row.credit_limit,
			credit_days: creditDays,
			credit_used: used,
			credit_hold,
			credit_managed: true,
			credit_object_present: creditObjectPresent,
			day_control: dayControl,
			control_mode: resolved.enforcement,
			control_scope: effective.scope
		};
	});
	return { rows, enforcement: resolved.enforcement };
};
/** Every customer's credit as Kingdee holds it under `policy`; none where the payload is the one `prior` fingerprints. */
export const observeCredit = Effect.fnUntraced(function* (
	ctx: DatabaseContext,
	account: string,
	policy: KingdeeCreditPolicy,
	prior = ''
) {
	const card = policy === kingdeeOrgCreditPolicy;
	const current = yield* readChangedSnapshot(
		{ request: (op) => ctx.request({ ...op, transaction: 'serializable' }) },
		card ? orgCreditSnapshot : creditSnapshot,
		account,
		prior
	);
	const { entries } = current;
	const decoded =
		entries === null
			? { rows: null, enforcement: 'disabled' as const }
			: yield* checked(() => (card ? cardCredit(entries) : tableCredit(entries)));
	return {
		rows: decoded.rows,
		enforcement: decoded.enforcement,
		fingerprint: current.fingerprint,
		observedAt: current.observed_at
	};
});

/** Kingdee's sales-out credit settings and the formula they choose; none where they are what `prior` fingerprints. */
export const creditSettings = Effect.fnUntraced(function* (
	ctx: DatabaseContext,
	account: string,
	policy: KingdeeCreditPolicy,
	prior = ''
) {
	const current = yield* readChangedSnapshot(
		{ request: (op) => ctx.request({ ...op, transaction: 'serializable' }) },
		creditControlSnapshot,
		account,
		prior
	);
	const { entries } = current;
	const settings =
		entries === null
			? null
			: yield* checked(() => {
					const page = Schema.decodeUnknownSync(controlPayload)(entries);
					const resolved = resolveGlobalCreditPolicy({
						isOrgPolicy: policy === kingdeeOrgCreditPolicy,
						creditEnabled: page.credit_enabled,
						options: page.options,
						fields: page.fields
					});
					if (!resolved.ok) throw invalid(resolved.column, resolved.reason);
					return resolved;
				});
	return { settings, fingerprint: current.fingerprint, observedAt: current.observed_at };
});

export const readCreditControlSource = Effect.fnUntraced(function* (
	instance: InstanceId<'kingdee'>,
	cursor: Json | null,
	ctx: SyncCtx<'kingdee'>,
	unchanged: boolean
) {
	if (!ctx.configuration.creditPolicy && !ctx.configuration.creditAccount?.trim())
		return { rows: [], cursor, more: false };
	const account = kingdeeCreditAccount(ctx.configuration);
	const policy = kingdeeCreditPolicyOf(ctx.configuration.creditPolicy);
	if (policy === null || account === null || ctx.configuration.baseCurrency !== 'CNY')
		return yield* new SourceUnavailable({
			reason: 'Credit requires a supported KIS credit policy, CNY and a verified account identity'
		});
	const prior =
		cursor === null ? null : yield* checked(() => Schema.decodeUnknownSync(checkpoint)(cursor));
	if (prior && prior.account !== account)
		return yield* invalid(
			'$cursor',
			'The credit account changed. Review the retained credit control status before resetting.'
		);
	const current = yield* creditSettings(ctx, account, policy, prior?.fingerprint);
	if (current.settings === null && unchanged) return { rows: [], cursor, more: false };
	yield* oneLedgerPerAccount(
		ctx,
		instance,
		(configuration) => kingdeeCreditAccount(configuration) === account,
		'Enable account-wide credit on one ledger per account set'
	);
	const cursorAfter = { account, fingerprint: current.fingerprint };
	const { settings } = current;
	if (settings === null) return { rows: [], cursor: cursorAfter, more: false };
	return {
		rows: [
			{
				$id: 'policy',
				external_code: 'policy',
				enforcement: settings.enforcement,
				control_scope: settings.scope,
				customer_targeted: settings.customerTargeted,
				observed_at: current.observedAt
			}
		],
		cursor: cursorAfter,
		more: false,
		health: { state: 'ready' as const }
	};
});

export const readCreditSource = Effect.fnUntraced(function* (
	instance: InstanceId<'kingdee'>,
	cursor: Json | null,
	ctx: SyncCtx<'kingdee'>,
	/** Nothing was written here since the last read: with the payload unchanged too, there is nothing to check. */
	unchanged: boolean
) {
	if (!ctx.configuration.creditPolicy && !ctx.configuration.creditAccount?.trim())
		return { rows: [], cursor, more: false };
	const account = kingdeeCreditAccount(ctx.configuration);
	const policy = kingdeeCreditPolicyOf(ctx.configuration.creditPolicy);
	if (policy === null || account === null || ctx.configuration.baseCurrency !== 'CNY')
		return yield* new SourceUnavailable({
			reason: 'Credit requires a supported KIS credit policy, CNY and a verified account identity'
		});
	const prior =
		cursor === null ? null : yield* checked(() => Schema.decodeUnknownSync(checkpoint)(cursor));
	if (prior && prior.account !== account)
		return yield* invalid(
			'$cursor',
			'The credit account changed. Review the retained snapshot before resetting.'
		);
	// an unchanged payload comes back without its entries; its rows stand as committed (freshness is the feed's health)
	const current = yield* observeCredit(ctx, account, policy, prior?.fingerprint);
	if (current.rows === null && unchanged) return { rows: [], cursor, more: false };
	const native = current.rows;
	const customerIds = native ? native.map((row) => row.customer_id) : [];
	yield* oneLedgerPerAccount(
		ctx,
		instance,
		(configuration) => kingdeeCreditAccount(configuration) === account,
		'Enable account-wide credit on one ledger per account set'
	);
	const cursorAfter = { account, fingerprint: current.fingerprint };
	if (native === null) return { rows: [], cursor: cursorAfter, more: false };
	const existing: Pick<
		StoredRow<'credit_snapshots'>,
		'id' | 'external_code' | 'party' | 'currency'
	>[] = [];
	yield* ctx.query(
		{
			credit_snapshots: {
				where: { source: { eq: instance } },
				fields: ['external_code', 'party', 'currency'],
				limit: 1000
			}
		},
		function* (batch) {
			existing.push(...batch);
		}
	);
	// a party is unique by its code: one row at most per customer
	const parties = (yield* Effect.forEach(inChunks(customerIds), (codes) =>
		ctx.query({
			parties: {
				where: {
					source: { eq: instance },
					active: { eq: true },
					external_code: { in: codes }
				},
				fields: ['external_code', 'kind', 'currency'],
				limit: codes.length
			}
		})
	)).flatMap(({ parties: page }) => page.rows);
	const rows = yield* checked(() =>
		native.map((row) => {
			const party = parties.filter(
				(p) => p.external_code === row.customer_id && p.kind !== 'supplier' && p.currency === 'CNY'
			);
			if (party.length !== 1 || !party[0])
				throw invalid('customer_id', 'Credit requires one active synchronized CNY customer');
			return {
				$id: row.customer_id,
				external_code: row.customer_id,
				party: party[0].id,
				currency: row.currency,
				credit_limit: row.credit_limit,
				credit_days: row.credit_days,
				credit_used: row.credit_used,
				credit_hold: row.credit_hold,
				credit_managed: row.credit_managed,
				credit_object_present: row.credit_object_present,
				day_control: row.day_control,
				control_mode: row.control_mode,
				control_scope: row.control_scope,
				as_of: current.observedAt
			};
		})
	);
	// Removing a native limit must not leave a previously imported limit/hold looking current.
	const removed = existing
		.filter((row) => !native.some((source) => source.customer_id === row.external_code))
		.map((row) => ({
			$id: row.external_code,
			external_code: row.external_code,
			party: row.party,
			currency: row.currency,
			credit_limit: null,
			credit_days: null,
			credit_used: null,
			credit_hold: false,
			credit_managed: false,
			credit_object_present: false,
			day_control: false,
			control_mode: current.enforcement,
			control_scope: 'none' as const,
			as_of: current.observedAt
		}));
	return {
		rows: [...rows, ...removed],
		cursor: cursorAfter,
		more: false,
		health: { state: 'ready' as const }
	};
});
