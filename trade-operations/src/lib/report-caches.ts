// Typed session cache buckets shared across Trade Operations reports and dashboard KPIs.
import type { Id, Instant, PlainDate } from '@norbital-ai/fuselage';
import type { Effect } from 'effect';
import type {
	AgingDetail,
	PayableAccrualSummary,
	PayableAgingDetail,
	readCreditSnapshots,
	readPurchaseListingAt,
	readSalesAnalysis
} from './reports.js';
import type { completeCommissionBoardFromPeriod } from './monthly-commission.js';
import { createReportCache } from './report-cache.svelte.js';

export type OverdueTotalRow = {
	readonly currency: string;
	readonly customers: number;
	readonly overdue: string;
};

export type ReceivablesAgingHead = {
	readonly source: { readonly id: Id<'sys_integration'>; readonly name: string } | null;
	readonly shard: number;
	readonly observed_at: Instant;
};

export type ReceivablesAgingResult = {
	readonly heads: readonly ReceivablesAgingHead[];
	readonly rows: readonly AgingDetail[] | null;
	readonly relatedKeys: ReadonlySet<string>;
};

export type PayablesAgingHead = {
	readonly source: { readonly id: Id<'sys_integration'>; readonly name: string } | null;
	readonly shard: number;
	readonly currency: string;
	readonly observed_at: Instant;
};

export type PayablesAgingResult = {
	readonly heads: readonly PayablesAgingHead[];
	readonly accruals: readonly PayableAccrualSummary[];
	readonly rows: readonly PayableAgingDetail[] | null;
	readonly relatedKeys: ReadonlySet<string>;
};

export type CreditSnapshotRow = Effect.Success<ReturnType<typeof readCreditSnapshots>>[number];
export type PurchaseListingResult = Effect.Success<ReturnType<typeof readPurchaseListingAt>>;
export type SalesAnalysisRow = Effect.Success<ReturnType<typeof readSalesAnalysis>>[number];
export type CommissionBoardRow = Effect.Success<
	ReturnType<typeof completeCommissionBoardFromPeriod>
>[number];

export const overdueTotalsCache = createReportCache<readonly OverdueTotalRow[]>();
/** Shared by Receivables Aging and Credit Report so switching tabs never re-fetches aging. */
export const receivablesAgingCache = createReportCache<ReceivablesAgingResult>();
export const payablesAgingCache = createReportCache<PayablesAgingResult>();
export const creditSnapshotsCache = createReportCache<readonly CreditSnapshotRow[]>();
export const purchaseListingCache = createReportCache<PurchaseListingResult>();
export const salesAnalysisCache = createReportCache<readonly SalesAnalysisRow[]>();
export const commissionBoardCache = createReportCache<readonly CommissionBoardRow[]>();

type WireAgingBase = {
	readonly order?: Id<'orders'> | null;
	readonly order_number: string;
	readonly party: string;
	readonly party_name: string;
	readonly ledger: Id<'sys_integration'>;
	readonly ledger_name: string;
	readonly contact_id?: string | null;
	readonly reference: string;
	readonly currency: AgingDetail['currency'];
	readonly as_of: PlainDate;
	readonly balance: string;
	readonly overpaid: string;
	readonly credit: string;
	readonly unapplied: string;
};

type WireAgingRow =
	| (WireAgingBase & {
			readonly kind: 'open_item';
			readonly invoice?: Id<'transactions'> | null;
			readonly issued_on?: PlainDate | null;
			readonly due_on?: PlainDate | null;
			readonly kingdee_due_on?: PlainDate | null;
			readonly settlement?: string | null;
			readonly delivered_on?: PlainDate | null;
			readonly linked_contact_id?: string | null;
			readonly standalone?: boolean | null;
			readonly offsets?:
				readonly { readonly target_contact_id: string; readonly amount: string }[] | null;
			readonly bucket: 'not_due' | '1_30' | '31_60' | '61_90' | 'over_90' | 'undated';
	  })
	| (WireAgingBase & {
			readonly kind: 'unapplied';
			readonly settled_on: PlainDate;
			readonly bucket: 'unapplied';
	  });

type WirePayableRow =
	| (Extract<WireAgingRow, { readonly kind: 'open_item' }> & {
			readonly entry_kind?: 'invoice' | 'expense' | null;
	  })
	| (Extract<WireAgingRow, { readonly kind: 'unapplied' }> & {
			readonly entry_kind?: 'payment' | null;
	  });

function normalizeAgingRow(row: WireAgingRow): AgingDetail {
	const base = {
		order: row.order ?? null,
		order_number: row.order_number,
		party: row.party,
		party_name: row.party_name,
		ledger: row.ledger,
		ledger_name: row.ledger_name,
		contact_id: row.contact_id ?? null,
		reference: row.reference,
		currency: row.currency,
		as_of: row.as_of,
		balance: row.balance,
		overpaid: row.overpaid,
		credit: row.credit,
		unapplied: row.unapplied
	};
	return row.kind === 'open_item'
		? {
				...base,
				kind: 'open_item',
				invoice: row.invoice ?? null,
				issued_on: row.issued_on ?? null,
				due_on: row.due_on ?? null,
				kingdee_due_on: row.kingdee_due_on ?? null,
				settlement: row.settlement ?? null,
				delivered_on: row.delivered_on ?? null,
				...(row.linked_contact_id ? { linked_contact_id: row.linked_contact_id } : {}),
				...(row.standalone ? { standalone: true } : {}),
				...(row.offsets?.length ? { offsets: row.offsets } : {}),
				bucket: row.bucket
			}
		: {
				...base,
				kind: 'unapplied',
				settled_on: row.settled_on,
				bucket: 'unapplied'
			};
}

function normalizePayableRow(row: WirePayableRow): PayableAgingDetail {
	const base = normalizeAgingRow(row);
	if (base.kind === 'open_item') {
		const entryKind = row.kind === 'open_item' ? row.entry_kind : null;
		return entryKind ? { ...base, entry_kind: entryKind } : base;
	}
	const entryKind = row.kind === 'unapplied' ? row.entry_kind : null;
	return entryKind ? { ...base, entry_kind: entryKind } : base;
}

export function normalizeReceivablesAging(wire: {
	readonly heads: readonly {
		readonly source?: { readonly id: Id<'sys_integration'>; readonly name: string } | null;
		readonly shard: number;
		readonly observed_at: Instant;
	}[];
	readonly rows?: readonly WireAgingRow[] | null;
	readonly related_keys: readonly string[];
}): ReceivablesAgingResult {
	return {
		heads: wire.heads.map((head) => ({
			source: head.source ?? null,
			shard: head.shard,
			observed_at: head.observed_at
		})),
		rows: wire.rows == null ? null : wire.rows.map(normalizeAgingRow),
		relatedKeys: new Set(wire.related_keys)
	};
}

export function normalizePayablesAging(wire: {
	readonly heads: readonly {
		readonly source?: { readonly id: Id<'sys_integration'>; readonly name: string } | null;
		readonly shard: number;
		readonly currency: string;
		readonly observed_at: Instant;
	}[];
	readonly accruals: readonly PayableAccrualSummary[];
	readonly rows?: readonly WirePayableRow[] | null;
	readonly related_keys: readonly string[];
}): PayablesAgingResult {
	return {
		heads: wire.heads.map((head) => ({
			source: head.source ?? null,
			shard: head.shard,
			currency: head.currency,
			observed_at: head.observed_at
		})),
		accruals: wire.accruals,
		rows: wire.rows == null ? null : wire.rows.map(normalizePayableRow),
		relatedKeys: new Set(wire.related_keys)
	};
}
