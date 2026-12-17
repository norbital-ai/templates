import { BigDecimal } from 'effect';
import { PlainDate, type Id, type Instant } from '@norbital-ai/fuselage';
import { fixedDecimal, currencyDigits } from '../../../lib/purchase-listing.js';

/**
 * Explicit allowlist of Kingdee `ICOrderAlter.FChangeField` names that carry purely operational
 * logistics data (quantities, delivery dates, packaging, warehouses, item identifiers, notes).
 * Every monetary, pricing, tax, terms, currency, or unrecognized field defaults to `commercial: true`
 * so `logistics` users can never receive commercial figures or terms through amendment history.
 */
const LOGISTICS_SAFE_AMENDMENT_FIELDS = new Set<string>([
	'数量',
	'单位',
	'基本单位数量',
	'辅助数量',
	'交货日期',
	'建议交货日期',
	'交货方式',
	'包装',
	'包装规格',
	'包装规格备注',
	'仓库',
	'发货仓库',
	'收货仓库',
	'采购订单号',
	'客户订单号',
	'客户订单号.',
	'供应商订单编号',
	'摘要',
	'备注',
	'分录备注',
	'物料',
	'物料代码',
	'物料名称',
	'规格型号',
	'批号',
	'quantity',
	'qty',
	'unit',
	'delivery_date',
	'delivery date',
	'delivery_method',
	'packaging',
	'warehouse',
	'purchase_order_no',
	'customer_po_no',
	'note',
	'notes',
	'remark',
	'remarks',
	'item',
	'product',
	'spec',
	'lot',
	'batch'
]);

export function isCommercialAmendmentField(fieldName: string): boolean {
	const normalized = fieldName.trim().toLowerCase();
	if (!normalized) return true;
	return !LOGISTICS_SAFE_AMENDMENT_FIELDS.has(normalized);
}

export type OrderHistoryCategory =
	| 'lifecycle'
	| 'amendment'
	| 'fulfillment'
	| 'credit'
	| 'billing'
	| 'settlement'
	| 'activity'
	| 'file';

export type OrderHistoryTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export type OrderHistoryTarget =
	| { readonly model: 'transactions'; readonly id: Id<'transactions'> }
	| { readonly model: 'source_payments'; readonly id: Id<'source_payments'> }
	| { readonly model: 'credit_releases'; readonly id: Id<'credit_releases'> }
	| { readonly model: 'activities'; readonly id: Id<'activities'> }
	| { readonly model: 'order_files'; readonly id: Id<'order_files'> };

export type OrderAmendmentDiff = {
	readonly change_type: 'add' | 'edit' | 'delete';
	readonly scope: 'header' | 'line';
	readonly field_name: string;
	readonly item_code: string | null;
	readonly item_name: string | null;
	readonly line_no: string | null;
	readonly before_value: string | null;
	readonly after_value: string | null;
	readonly reason: string | null;
};

export type CreditReleaseTimelineStatus =
	'blocked' | 'approved' | 'released' | 'cleared' | 'superseded' | 'withdrawn' | 'bypassed';

export type OrderHistoryEvent =
	| {
			readonly id: string;
			readonly category: 'lifecycle';
			readonly date: PlainDate;
			readonly sortKey: string;
			readonly tone: OrderHistoryTone;
			readonly icon: string;
			readonly kind:
				| 'order_created'
				| 'order_synced_draft'
				| 'order_audited'
				| 'order_closed'
				| 'order_void'
				| 'order_archived';
			readonly reference: string | null;
			readonly actor: string | null;
			readonly version: string | null;
			readonly target: null;
	  }
	| {
			readonly id: string;
			readonly category: 'amendment';
			readonly date: PlainDate;
			readonly sortKey: string;
			readonly tone: OrderHistoryTone;
			readonly icon: string;
			readonly version: string;
			readonly actor: string | null;
			readonly diffs: readonly OrderAmendmentDiff[];
			readonly target: null;
	  }
	| {
			readonly id: string;
			readonly category: 'fulfillment';
			readonly date: PlainDate;
			readonly sortKey: string;
			readonly tone: OrderHistoryTone;
			readonly icon: string;
			readonly kind: 'delivery' | 'return' | 'delivery_draft' | 'delivery_void';
			readonly reference: string;
			readonly status: 'draft' | 'issued' | 'void';
			readonly quantity: string | null;
			readonly unit: string | null;
			readonly lineCount: number;
			readonly creditCheck: 'passed' | 'failed' | 'released' | 'bypassed' | 'unchecked' | null;
			readonly target: { readonly model: 'transactions'; readonly id: Id<'transactions'> };
	  }
	| {
			readonly id: string;
			readonly category: 'credit';
			readonly date: PlainDate;
			readonly sortKey: string;
			readonly tone: OrderHistoryTone;
			readonly icon: string;
			readonly status: CreditReleaseTimelineStatus;
			readonly reference: string;
			readonly actor: string | null;
			readonly route: 'one_time' | 'permanent' | null;
			readonly reasons: readonly string[];
			readonly target: { readonly model: 'credit_releases'; readonly id: Id<'credit_releases'> };
	  }
	| {
			readonly id: string;
			readonly category: 'billing';
			readonly date: PlainDate;
			readonly sortKey: string;
			readonly tone: OrderHistoryTone;
			readonly icon: string;
			readonly kind: 'invoice' | 'credit_note' | 'invoice_void';
			readonly reference: string;
			readonly status: 'draft' | 'issued' | 'void';
			readonly dueOn: PlainDate | null;
			readonly amount: string | null;
			readonly currency: string;
			readonly target: { readonly model: 'transactions'; readonly id: Id<'transactions'> };
	  }
	| {
			readonly id: string;
			readonly category: 'settlement';
			readonly date: PlainDate;
			readonly sortKey: string;
			readonly tone: OrderHistoryTone;
			readonly icon: string;
			readonly kind: 'receipt' | 'payment' | 'refund' | 'offset';
			readonly reference: string;
			readonly invoiceReference: string | null;
			readonly amount: string;
			readonly currency: string;
			readonly target: { readonly model: 'source_payments'; readonly id: Id<'source_payments'> };
	  }
	| {
			readonly id: string;
			readonly category: 'activity';
			readonly date: PlainDate;
			readonly sortKey: string;
			readonly tone: OrderHistoryTone;
			readonly icon: string;
			readonly activityKind: 'task' | 'call' | 'meeting' | 'note';
			readonly title: string;
			readonly done: boolean;
			readonly notes: string | null;
			readonly target: { readonly model: 'activities'; readonly id: Id<'activities'> };
	  }
	| {
			readonly id: string;
			readonly category: 'file';
			readonly date: PlainDate;
			readonly sortKey: string;
			readonly tone: OrderHistoryTone;
			readonly icon: string;
			readonly title: string;
			readonly target: { readonly model: 'order_files'; readonly id: Id<'order_files'> };
	  };

export type HistoryOrderInput = {
	readonly direction: 'sales' | 'purchasing';
	readonly number: string;
	readonly ordered_on: PlainDate;
	readonly updated_at?: Instant | null;
	readonly linked: boolean;
	readonly archived: boolean;
	readonly currency?: string | null;
	readonly kingdee?: {
		readonly fid: string;
		readonly reference: string;
		readonly version: string;
		readonly status: 'draft' | 'issued' | 'void';
		readonly closed: boolean;
		readonly checked_on?: PlainDate | null;
		readonly biller?: string | null;
		readonly checker?: string | null;
		readonly amended_on?: PlainDate | null;
	} | null;
};

export type HistoryAmendmentInput = {
	readonly id: string;
	readonly version: string;
	readonly changed_on: PlainDate;
	readonly changed_by: string | null;
	readonly change_type: 'add' | 'edit' | 'delete';
	readonly scope: 'header' | 'line';
	readonly field_name: string;
	readonly item_code: string | null;
	readonly item_name: string | null;
	readonly line_no: string | null;
	readonly before_value: string | null;
	readonly after_value: string | null;
	readonly reason?: string | null;
	readonly commercial: boolean;
};

type HistoryTransactionBase = {
	readonly id: Id<'transactions'>;
	readonly kind: 'delivery' | 'invoice';
	readonly reference: string;
	readonly status: 'draft' | 'issued' | 'void';
	readonly credit_check: 'passed' | 'failed' | 'released' | 'bypassed' | 'unchecked' | null;
	readonly source_updated_at: Instant | null;
};

export type HistoryTransactionInput =
	| HistoryTransactionBase
	| (HistoryTransactionBase & {
			readonly issued_on: PlainDate | null;
			readonly due_on: PlainDate | null;
			readonly total: string | null;
			readonly currency: string;
			readonly items: readonly { readonly quantity: string; readonly unit: string }[] | null;
	  });

export type HistoryPaymentInput = {
	readonly id: Id<'source_payments'>;
	readonly kind: 'receipt' | 'payment' | 'refund' | 'offset';
	readonly reference: string;
	/** The document an offset settled its invoice against. */
	readonly offset_against: string | null;
	readonly settled_on: PlainDate;
	readonly amount: string;
	readonly currency: string;
	readonly invoice?: Id<'transactions'> | null;
	readonly active: boolean;
};

export type HistoryCreditReleaseInput = {
	readonly id: Id<'credit_releases'>;
	readonly bill_number: string;
	readonly bill_on: PlainDate | null;
	readonly status: string;
	readonly route: 'one_time' | 'permanent' | null;
	readonly released_by: string | null;
	readonly released_at: Instant | null;
	readonly observed_at: Instant;
	readonly block_reasons?: readonly string[] | null;
};

export type HistoryActivityInput = {
	readonly id: Id<'activities'>;
	readonly title: string;
	readonly kind: 'task' | 'call' | 'meeting' | 'note';
	readonly due_on: PlainDate;
	readonly done: boolean;
	readonly notes: string | null;
};

export type HistoryFileInput = {
	readonly id: Id<'order_files'>;
	readonly title: string;
	readonly created_at: Instant;
};

const normalizeCreditStatus = (status: string): CreditReleaseTimelineStatus => {
	switch (status) {
		case 'approved':
		case 'released':
		case 'cleared':
		case 'superseded':
		case 'withdrawn':
		case 'bypassed':
			return status;
		default:
			return 'blocked';
	}
};

const txIssuedOn = (tx: HistoryTransactionInput): PlainDate | null =>
	'issued_on' in tx ? tx.issued_on : null;
const txDueOn = (tx: HistoryTransactionInput): PlainDate | null =>
	'due_on' in tx ? tx.due_on : null;
const txTotal = (tx: HistoryTransactionInput): string | null => ('total' in tx ? tx.total : null);
const txCurrency = (tx: HistoryTransactionInput): string | null =>
	'currency' in tx ? tx.currency : null;
const txItems = (
	tx: HistoryTransactionInput
): readonly { readonly quantity: string; readonly unit: string }[] | null =>
	'items' in tx ? tx.items : null;

const dateOf = (instant: Instant | string | null | undefined, fallback: PlainDate): PlainDate =>
	instant && /^\d{4}-\d{2}-\d{2}/.test(instant) ? PlainDate.unsafe(instant.slice(0, 10)) : fallback;

const compareLineNo = (a: string | null, b: string | null): number => {
	if (a === b) return 0;
	if (a === null) return 1;
	if (b === null) return -1;
	const aNum = /^\d+$/.test(a) ? Number(a) : null;
	const bNum = /^\d+$/.test(b) ? Number(b) : null;
	if (aNum !== null && bNum !== null && aNum !== bNum) return aNum - bNum;
	return a.localeCompare(b);
};

const summarizeDeliveryItems = (
	items: readonly { readonly quantity: string; readonly unit: string }[] | null | undefined
): {
	readonly quantity: string | null;
	readonly unit: string | null;
	readonly isReturn: boolean;
} => {
	if (!items || items.length === 0) return { quantity: null, unit: null, isReturn: false };
	const quantities = items.map((item) => BigDecimal.fromStringUnsafe(item.quantity));
	const total = BigDecimal.sumAll(quantities);
	const isReturn = BigDecimal.isNegative(total);
	const units = new Set(items.map((item) => item.unit).filter(Boolean));
	return {
		quantity: BigDecimal.format(BigDecimal.normalize(total)),
		unit: units.size === 1 ? ([...units][0] ?? null) : null,
		isReturn
	};
};

/**
 * Builds the complete, deterministic chronological history of everything that transpired on an order.
 * Respects the `commercial` flag so logistics viewers never see prices, invoices, payments, files,
 * commercial amendment diffs, or free-text amendment reasons.
 */
export function buildOrderHistory(input: {
	readonly order: HistoryOrderInput;
	readonly amendments: readonly HistoryAmendmentInput[];
	readonly transactions: readonly HistoryTransactionInput[];
	readonly payments: readonly HistoryPaymentInput[];
	readonly creditReleases: readonly HistoryCreditReleaseInput[];
	readonly activities: readonly HistoryActivityInput[];
	readonly files: readonly HistoryFileInput[];
	readonly commercial: boolean;
	readonly direction?: 'desc' | 'asc';
}): OrderHistoryEvent[] {
	const {
		order,
		amendments,
		transactions,
		payments,
		creditReleases,
		activities,
		files,
		commercial,
		direction = 'desc'
	} = input;
	const events: OrderHistoryEvent[] = [];
	const invoiceRefById = new Map<string, string>(
		transactions.filter((tx) => tx.kind === 'invoice').map((tx) => [tx.id, tx.reference] as const)
	);

	// 1. Order lifecycle milestones (ordered, Kingdee draft/audited, closed, void, archived).
	events.push({
		id: 'lifecycle:created',
		category: 'lifecycle',
		date: order.ordered_on,
		sortKey: `${order.ordered_on}|01|created`,
		tone: 'neutral',
		icon: 'lucide:file-plus',
		kind: 'order_created',
		reference: order.number,
		actor: order.kingdee?.biller ?? null,
		version: null,
		target: null
	});

	if (order.kingdee) {
		const kd = order.kingdee;
		if (kd.status === 'draft') {
			events.push({
				id: `lifecycle:draft:${kd.fid}`,
				category: 'lifecycle',
				date: order.ordered_on,
				sortKey: `${order.ordered_on}|02|synced_draft`,
				tone: 'info',
				icon: 'lucide:refresh-cw',
				kind: 'order_synced_draft',
				reference: kd.reference,
				actor: kd.biller ?? null,
				version: kd.version,
				target: null
			});
		} else if (kd.status === 'issued') {
			const auditDate = kd.checked_on ?? order.ordered_on;
			events.push({
				id: `lifecycle:audited:${kd.fid}`,
				category: 'lifecycle',
				date: auditDate,
				sortKey: `${auditDate}|03|audited`,
				tone: 'success',
				icon: 'lucide:badge-check',
				kind: 'order_audited',
				reference: kd.reference,
				actor: kd.checker ?? null,
				version: kd.version,
				target: null
			});
		} else if (kd.status === 'void') {
			const voidDate = dateOf(order.updated_at, order.ordered_on);
			events.push({
				id: `lifecycle:void:${kd.fid}`,
				category: 'lifecycle',
				date: voidDate,
				sortKey: `${voidDate}|90|void`,
				tone: 'danger',
				icon: 'lucide:ban',
				kind: 'order_void',
				reference: kd.reference,
				actor: kd.checker ?? null,
				version: kd.version,
				target: null
			});
		}
		if (kd.closed) {
			const latestEventDate = [
				...transactions.flatMap((tx) => {
					const d = txIssuedOn(tx);
					return d ? [d] : [];
				}),
				...(commercial ? payments.filter((p) => p.active).map((p) => p.settled_on) : []),
				...(kd.checked_on ? [kd.checked_on] : []),
				...(kd.amended_on ? [kd.amended_on] : [])
			]
				.toSorted()
				.at(-1);
			const closeDate = latestEventDate ?? order.ordered_on;
			events.push({
				id: `lifecycle:closed:${kd.fid}`,
				category: 'lifecycle',
				date: closeDate,
				sortKey: `${closeDate}|95|closed`,
				tone: 'success',
				icon: 'lucide:check-circle-2',
				kind: 'order_closed',
				reference: kd.reference,
				actor: null,
				version: kd.version,
				target: null
			});
		}
	}

	if (order.archived) {
		const archiveDate = dateOf(order.updated_at, order.ordered_on);
		events.push({
			id: 'lifecycle:archived',
			category: 'lifecycle',
			date: archiveDate,
			sortKey: `${archiveDate}|99|archived`,
			tone: 'neutral',
			icon: 'lucide:archive',
			kind: 'order_archived',
			reference: order.number,
			actor: null,
			version: null,
			target: null
		});
	}

	// 2. Kingdee order amendments (grouped by version + date + actor so one revision reads as one story entry).
	const visibleAmendments = amendments.filter((a) => commercial || !a.commercial);
	const groupedAmendments = Map.groupBy(
		visibleAmendments,
		(a) => `${a.version}|${a.changed_on}|${a.changed_by ?? ''}`
	);
	for (const [groupKey, list] of groupedAmendments) {
		const sorted = [...list].sort(
			(a, b) =>
				(a.scope === 'header' ? 0 : 1) - (b.scope === 'header' ? 0 : 1) ||
				compareLineNo(a.line_no, b.line_no) ||
				a.field_name.localeCompare(b.field_name) ||
				a.id.localeCompare(b.id)
		);
		const first = sorted[0];
		if (!first) continue;
		events.push({
			id: `amendment:${groupKey}`,
			category: 'amendment',
			date: first.changed_on,
			sortKey: `${first.changed_on}|20|amendment|${first.version}|${first.id}`,
			tone: 'warning',
			icon: 'lucide:git-commit-horizontal',
			version: first.version,
			actor: first.changed_by,
			diffs: sorted.map((item) => ({
				change_type: item.change_type,
				scope: item.scope,
				field_name: item.field_name,
				item_code: item.item_code,
				item_name: item.item_name,
				line_no: item.line_no,
				before_value: item.before_value,
				after_value: item.after_value,
				reason: commercial ? (item.reason ?? null) : null
			})),
			target: null
		});
	}
	// Fallback header milestone when Kingdee reports an amended version before ICOrderAlter rows have synced.
	if (
		visibleAmendments.length === 0 &&
		order.kingdee?.amended_on &&
		order.kingdee.version !== '000'
	) {
		events.push({
			id: `amendment:header:${order.kingdee.fid}:${order.kingdee.version}`,
			category: 'amendment',
			date: order.kingdee.amended_on,
			sortKey: `${order.kingdee.amended_on}|20|amendment|${order.kingdee.version}`,
			tone: 'warning',
			icon: 'lucide:git-commit-horizontal',
			version: order.kingdee.version,
			actor: null,
			diffs: [],
			target: null
		});
	}

	// 3. Deliveries / returns (all viewers) and invoices / red credit notes (commercial only).
	for (const tx of transactions) {
		const eventDate = txIssuedOn(tx) ?? dateOf(tx.source_updated_at, order.ordered_on);
		if (tx.kind === 'delivery') {
			const items = txItems(tx);
			const summary = summarizeDeliveryItems(items);
			const kind =
				tx.status === 'void'
					? 'delivery_void'
					: tx.status === 'draft'
						? 'delivery_draft'
						: summary.isReturn
							? 'return'
							: 'delivery';
			const tone: OrderHistoryTone =
				kind === 'delivery_void'
					? 'danger'
					: kind === 'return'
						? 'warning'
						: kind === 'delivery_draft'
							? tx.credit_check === 'failed'
								? 'danger'
								: 'info'
							: 'info';
			events.push({
				id: `tx:${tx.id}`,
				category: 'fulfillment',
				date: eventDate,
				sortKey: `${eventDate}|30|delivery|${tx.reference}|${tx.id}`,
				tone,
				icon:
					kind === 'return'
						? 'lucide:undo-2'
						: kind === 'delivery_void'
							? 'lucide:x-circle'
							: 'lucide:truck',
				kind,
				reference: tx.reference,
				status: tx.status,
				quantity: summary.quantity,
				unit: summary.unit,
				lineCount: items?.length ?? 0,
				creditCheck: tx.credit_check ?? null,
				target: { model: 'transactions', id: tx.id }
			});
		} else if (commercial) {
			const rawTotal = txTotal(tx);
			const totalDec = rawTotal != null ? BigDecimal.fromStringUnsafe(rawTotal) : null;
			const isCreditNote = totalDec !== null && BigDecimal.isNegative(totalDec);
			const kind = tx.status === 'void' ? 'invoice_void' : isCreditNote ? 'credit_note' : 'invoice';
			events.push({
				id: `tx:${tx.id}`,
				category: 'billing',
				date: eventDate,
				sortKey: `${eventDate}|50|invoice|${tx.reference}|${tx.id}`,
				tone:
					kind === 'invoice_void'
						? 'danger'
						: kind === 'credit_note'
							? 'warning'
							: tx.status === 'draft'
								? 'info'
								: 'neutral',
				icon: kind === 'credit_note' ? 'lucide:file-minus' : 'lucide:receipt-text',
				kind,
				reference: tx.reference,
				status: tx.status,
				dueOn: txDueOn(tx),
				amount: rawTotal,
				currency: txCurrency(tx) ?? order.currency ?? 'CNY',
				target: { model: 'transactions', id: tx.id }
			});
		}
	}

	// 4. Credit checks / holds / releases / clears / withdrawals / bypasses.
	for (const cr of creditReleases) {
		const status = normalizeCreditStatus(cr.status);
		const fallbackDate = cr.bill_on ?? dateOf(cr.observed_at, order.ordered_on);
		const eventDate =
			cr.released_at && (status === 'released' || status === 'bypassed' || status === 'cleared')
				? dateOf(cr.released_at, fallbackDate)
				: fallbackDate;
		const tone: OrderHistoryTone =
			status === 'blocked' || status === 'bypassed'
				? 'danger'
				: status === 'released' || status === 'approved' || status === 'cleared'
					? 'success'
					: 'neutral';
		events.push({
			id: `credit:${cr.id}`,
			category: 'credit',
			date: eventDate,
			sortKey: `${eventDate}|35|credit|${cr.bill_number}|${cr.id}`,
			tone,
			icon:
				status === 'blocked'
					? 'lucide:shield-alert'
					: status === 'bypassed'
						? 'lucide:shield-off'
						: status === 'withdrawn' || status === 'superseded'
							? 'lucide:shield'
							: 'lucide:shield-check',
			status,
			reference: cr.bill_number,
			actor: cr.released_by,
			route: cr.route,
			reasons: cr.block_reasons ?? [],
			target: { model: 'credit_releases', id: cr.id }
		});
	}

	// 5. Receipts, payments, offsets, and refunds (commercial only).
	if (commercial) {
		for (const p of payments) {
			if (!p.active) continue;
			const tone: OrderHistoryTone =
				p.kind === 'refund' ? 'warning' : p.kind === 'offset' ? 'info' : 'success';
			events.push({
				id: `payment:${p.id}`,
				category: 'settlement',
				date: p.settled_on,
				sortKey: `${p.settled_on}|60|settlement|${p.reference}|${p.id}`,
				tone,
				icon:
					p.kind === 'offset'
						? 'lucide:arrow-left-right'
						: p.kind === 'refund'
							? 'lucide:rotate-ccw'
							: 'lucide:banknote',
				kind: p.kind,
				reference: p.offset_against ?? p.reference,
				invoiceReference: p.invoice ? (invoiceRefById.get(p.invoice) ?? null) : null,
				amount: p.amount,
				currency: p.currency,
				target: { model: 'source_payments', id: p.id }
			});
		}
	}

	// 6. Activities.
	for (const act of activities) {
		events.push({
			id: `activity:${act.id}`,
			category: 'activity',
			date: act.due_on,
			sortKey: `${act.due_on}|70|activity|${act.id}`,
			tone: act.done ? 'success' : 'neutral',
			icon:
				act.kind === 'call'
					? 'lucide:phone'
					: act.kind === 'meeting'
						? 'lucide:users'
						: act.kind === 'note'
							? 'lucide:sticky-note'
							: act.done
								? 'lucide:check-square'
								: 'lucide:square',
			activityKind: act.kind,
			title: act.title,
			done: act.done,
			notes: act.notes,
			target: { model: 'activities', id: act.id }
		});
	}

	// 7. Files (commercial only).
	if (commercial) {
		for (const file of files) {
			const fileDate = dateOf(file.created_at, order.ordered_on);
			events.push({
				id: `file:${file.id}`,
				category: 'file',
				date: fileDate,
				sortKey: `${fileDate}|75|file|${file.id}`,
				tone: 'neutral',
				icon: 'lucide:paperclip',
				title: file.title,
				target: { model: 'order_files', id: file.id }
			});
		}
	}

	events.sort((a, b) =>
		direction === 'desc' ? b.sortKey.localeCompare(a.sortKey) : a.sortKey.localeCompare(b.sortKey)
	);
	return events;
}

export type OrderFinancialRow = {
	readonly id: string;
	readonly date: PlainDate | null;
	readonly rowKind: 'invoice' | 'credit_note' | 'receipt' | 'payment' | 'refund' | 'offset';
	readonly status: 'issued' | 'void' | 'draft' | 'settled';
	readonly reference: string;
	readonly linkedInvoiceReference: string | null;
	readonly dueOn: PlainDate | null;
	readonly currency: string;
	readonly amount: string;
	readonly open: string | null;
	readonly target:
		| { readonly model: 'transactions'; readonly id: Id<'transactions'> }
		| { readonly model: 'source_payments'; readonly id: Id<'source_payments'> };
};

export type OrderFinancialSummary = {
	readonly currency: string;
	readonly hasForeignCurrency: boolean;
	readonly ordered: string;
	readonly invoicedGross: string;
	readonly creditNotes: string;
	readonly invoicedNet: string;
	readonly cashSettled: string;
	readonly offsets: string;
	readonly refunds: string;
	readonly totalSettled: string;
	readonly openBalance: string;
};

/**
 * Reconciles all commercial billing (invoices + red credit notes) and settlements (receipts/payments,
 * offsets, refunds) on one order into a single coherent ledger + summary strip.
 * Only issued invoices and active settlements denominated in `orderCurrency` (and not linked to a
 * void/draft invoice) enter the summary totals; every row keeps its own currency precision.
 */
export function buildOrderFinancialLedger(input: {
	readonly orderCurrency: string;
	readonly orderTotal: string | null;
	readonly transactions: readonly HistoryTransactionInput[];
	readonly payments: readonly HistoryPaymentInput[];
}): { readonly summary: OrderFinancialSummary; readonly rows: readonly OrderFinancialRow[] } {
	const orderDigits = currencyDigits(input.orderCurrency);
	const zero = BigDecimal.fromBigInt(0n);
	const fmt = (value: BigDecimal.BigDecimal, curr: string = input.orderCurrency) =>
		fixedDecimal(value, curr === input.orderCurrency ? orderDigits : currencyDigits(curr));

	const invoices = input.transactions.filter((tx) => tx.kind === 'invoice');
	const activePayments = input.payments.filter((p) => p.active);

	const invoiceById = new Map(
		invoices.map((inv) => [
			inv.id,
			{
				reference: inv.reference,
				status: inv.status,
				currency: txCurrency(inv) ?? input.orderCurrency
			}
		])
	);
	const settledByInvoice = new Map<string, BigDecimal.BigDecimal>();
	for (const p of activePayments) {
		if (!p.invoice) continue;
		const linked = invoiceById.get(p.invoice);
		if (!linked || linked.status !== 'issued' || linked.currency !== p.currency) continue;
		const current = settledByInvoice.get(p.invoice) ?? zero;
		settledByInvoice.set(p.invoice, BigDecimal.sum(current, BigDecimal.fromStringUnsafe(p.amount)));
	}

	let hasForeignCurrency = false;
	let invoicedGross = zero;
	let creditNotes = zero;
	let cashSettled = zero;
	let offsets = zero;
	let refunds = zero;

	const rows: OrderFinancialRow[] = [];

	for (const inv of invoices) {
		const rawTotal = txTotal(inv);
		const total = rawTotal != null ? BigDecimal.fromStringUnsafe(rawTotal) : zero;
		const isCreditNote = BigDecimal.isNegative(total);
		const rowCurrency = txCurrency(inv) ?? input.orderCurrency;
		if (inv.status === 'issued') {
			if (rowCurrency !== input.orderCurrency) {
				hasForeignCurrency = true;
			} else if (isCreditNote) {
				creditNotes = BigDecimal.sum(creditNotes, BigDecimal.abs(total));
			} else {
				invoicedGross = BigDecimal.sum(invoicedGross, total);
			}
		}
		const invSettled = settledByInvoice.get(inv.id) ?? zero;
		const invOpen = inv.status === 'issued' ? BigDecimal.subtract(total, invSettled) : null;
		rows.push({
			id: `inv:${inv.id}`,
			date: txIssuedOn(inv),
			rowKind: isCreditNote ? 'credit_note' : 'invoice',
			status: inv.status,
			reference: inv.reference,
			linkedInvoiceReference: null,
			dueOn: txDueOn(inv),
			currency: rowCurrency,
			amount: fmt(total, rowCurrency),
			open: invOpen !== null ? fmt(invOpen, rowCurrency) : null,
			target: { model: 'transactions', id: inv.id }
		});
	}

	for (const p of activePayments) {
		const amt = BigDecimal.fromStringUnsafe(p.amount);
		const linked = p.invoice ? invoiceById.get(p.invoice) : undefined;
		const linkedToInactiveInvoice = linked !== undefined && linked.status !== 'issued';
		if (!linkedToInactiveInvoice) {
			if (p.currency !== input.orderCurrency) {
				hasForeignCurrency = true;
			} else if (p.kind === 'offset') {
				offsets = BigDecimal.sum(offsets, amt);
			} else if (p.kind === 'refund') {
				refunds = BigDecimal.sum(refunds, BigDecimal.abs(amt));
			} else {
				cashSettled = BigDecimal.sum(cashSettled, amt);
			}
		}
		rows.push({
			id: `pay:${p.id}`,
			date: p.settled_on,
			rowKind: p.kind,
			status: 'settled',
			reference: p.offset_against ?? p.reference,
			linkedInvoiceReference: linked?.reference ?? null,
			dueOn: null,
			currency: p.currency,
			amount: fmt(amt, p.currency),
			open: null,
			target: { model: 'source_payments', id: p.id }
		});
	}

	rows.sort((a, b) => {
		const ad = a.date ?? '';
		const bd = b.date ?? '';
		if (ad !== bd) return bd.localeCompare(ad);
		const rank = (k: OrderFinancialRow['rowKind']) =>
			k === 'invoice' || k === 'credit_note' ? 1 : 0;
		const rd = rank(a.rowKind) - rank(b.rowKind);
		if (rd !== 0) return rd;
		return b.reference.localeCompare(a.reference);
	});

	const invoicedNet = BigDecimal.subtract(invoicedGross, creditNotes);
	const totalSettled = BigDecimal.sum(BigDecimal.subtract(cashSettled, refunds), offsets);
	const openBalance = BigDecimal.subtract(invoicedNet, totalSettled);

	return {
		summary: {
			currency: input.orderCurrency,
			hasForeignCurrency,
			ordered: fmt(input.orderTotal != null ? BigDecimal.fromStringUnsafe(input.orderTotal) : zero),
			invoicedGross: fmt(invoicedGross),
			creditNotes: fmt(creditNotes),
			invoicedNet: fmt(invoicedNet),
			cashSettled: fmt(cashSettled),
			offsets: fmt(offsets),
			refunds: fmt(refunds),
			totalSettled: fmt(totalSettled),
			openBalance: fmt(openBalance)
		},
		rows
	};
}
