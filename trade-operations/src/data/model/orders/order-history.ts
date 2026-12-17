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

const txIssuedOn = (tx: HistoryTransactionInput): PlainDate | null =>
	'issued_on' in tx ? tx.issued_on : null;
const txDueOn = (tx: HistoryTransactionInput): PlainDate | null =>
	'due_on' in tx ? tx.due_on : null;
const txTotal = (tx: HistoryTransactionInput): string | null => ('total' in tx ? tx.total : null);
const txCurrency = (tx: HistoryTransactionInput): string | null =>
	'currency' in tx ? tx.currency : null;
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
