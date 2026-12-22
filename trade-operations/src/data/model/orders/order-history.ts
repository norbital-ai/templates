import { BigDecimal } from 'effect';
import { PlainDate, type Id, type Row } from '@norbital-ai/fuselage';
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
	'party_order_no',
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
	return !LOGISTICS_SAFE_AMENDMENT_FIELDS.has(fieldName.trim().toLowerCase());
}

type HistoryTransactionBase = {
	readonly id: Id<'transactions'>;
	readonly kind: 'delivery' | 'invoice';
	readonly reference: string;
	readonly status: 'draft' | 'issued' | 'void';
	readonly issued_on: PlainDate | null;
};

type HistoryTransactionInput =
	| HistoryTransactionBase
	| (HistoryTransactionBase & {
			readonly due_on: PlainDate | null;
			readonly total: string | null;
			readonly currency: string;
			readonly items: Row<'transactions'>['items'];
	  });

type HistoryPaymentInput = {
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

const txCurrency = (tx: HistoryTransactionInput): string | null =>
	'currency' in tx ? tx.currency : null;
/** What a document moves or bills. */
export type DocumentItems = NonNullable<Row<'transactions'>['items']>;
/** What settled a document, or money no document of this order is matched to yet. */
type Settlement = {
	readonly id: string;
	readonly date: PlainDate;
	readonly rowKind: HistoryPaymentInput['kind'];
	readonly reference: string;
	readonly currency: string;
	readonly amount: string;
};
type OrderFinancialRow =
	| {
			readonly id: string;
			readonly date: PlainDate | null;
			readonly rowKind: 'invoice' | 'credit_note';
			/** How much of it is settled; a void or draft document settles nothing. */
			readonly state: 'void' | 'draft' | 'open' | 'part' | 'settled';
			readonly reference: string;
			readonly dueOn: PlainDate | null;
			readonly currency: string;
			readonly amount: string;
			readonly open: string | null;
			readonly items: DocumentItems;
			readonly settledBy: readonly Settlement[];
	  }
	| (Settlement & {
			readonly state: 'unmatched';
			readonly dueOn: null;
			readonly open: null;
			readonly items: DocumentItems;
			readonly settledBy: readonly [];
	  });

type OrderFinancialSummary = {
	readonly currency: string;
	readonly hasForeignCurrency: boolean;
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
 * offsets, refunds) on one order into a single coherent ledger + summary strip: a row for each document with what settled
 * it inside, and one for each settlement no document here is matched to.
 * Only issued invoices and active settlements denominated in `orderCurrency` (and not linked to a
 * void/draft invoice) enter the summary totals; every row keeps its own currency precision.
 */
export function buildOrderFinancialLedger(input: {
	readonly orderCurrency: string;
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

	const newestFirst = <T extends { readonly date: PlainDate | null; readonly reference: string }>(
		a: T,
		b: T
	) => (b.date ?? '').localeCompare(a.date ?? '') || b.reference.localeCompare(a.reference);
	const settledBy = Map.groupBy(activePayments, (p) =>
		p.invoice && invoiceById.has(p.invoice) ? p.invoice : null
	);
	const settlementsOf = (invoice: Id<'transactions'> | null) =>
		(settledBy.get(invoice) ?? [])
			.map((p): Settlement => ({
				id: `pay:${p.id}`,
				date: p.settled_on,
				rowKind: p.kind,
				reference: p.offset_against ?? p.reference,
				currency: p.currency,
				amount: fmt(BigDecimal.fromStringUnsafe(p.amount), p.currency)
			}))
			.toSorted(newestFirst);
	const rows: OrderFinancialRow[] = settlementsOf(null).map((settlement) => ({
		...settlement,
		state: 'unmatched',
		dueOn: null,
		open: null,
		items: [],
		settledBy: []
	}));

	for (const inv of invoices) {
		const total =
			'total' in inv && inv.total != null ? BigDecimal.fromStringUnsafe(inv.total) : zero;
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
			date: inv.issued_on,
			rowKind: isCreditNote ? 'credit_note' : 'invoice',
			state:
				invOpen === null
					? inv.status === 'draft'
						? 'draft'
						: 'void'
					: BigDecimal.isZero(invOpen)
						? 'settled'
						: BigDecimal.isZero(invSettled)
							? 'open'
							: 'part',
			reference: inv.reference,
			dueOn: 'due_on' in inv ? inv.due_on : null,
			currency: rowCurrency,
			amount: fmt(total, rowCurrency),
			open: invOpen !== null ? fmt(invOpen, rowCurrency) : null,
			items: ('items' in inv && inv.items) || [],
			settledBy: settlementsOf(inv.id)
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
	}

	rows.sort(newestFirst);

	const invoicedNet = BigDecimal.subtract(invoicedGross, creditNotes);
	const totalSettled = BigDecimal.sum(BigDecimal.subtract(cashSettled, refunds), offsets);
	const openBalance = BigDecimal.subtract(invoicedNet, totalSettled);

	return {
		summary: {
			currency: input.orderCurrency,
			hasForeignCurrency,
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
