// Pure zero-runtime-dep order amendment commercial-field classification and financial ledger reconciliation service.
import {
	DECIMAL_ZERO,
	absDecimal,
	addDecimal,
	cmpDecimal,
	formatDecimalFixed,
	negDecimal,
	parseDecimalUnsafe,
	subDecimal,
	type Id,
	type PlainDate,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import type { Row } from '@norbital-ai/fuselage';
import { currencyDigits } from '../quantities/+service.js';

const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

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

export type InvoiceDocumentKind = 'invoice' | 'credit_note' | 'debit_note';

/**
 * Classifies an invoice transaction into `'credit_note'`, `'debit_note'`, or `'invoice'`.
 * - Negative totals or explicit `credit_note: true` are always `'credit_note'`.
 * - Positive explicit `debit_note: true`, positive invoice-linked adjustments (`original_invoice`),
 *   or positive price-only adjustments (`items` all have zero quantity) are `'debit_note'`.
 */
export function classifyInvoiceDocument(input: {
	readonly credit_note?: boolean | null | undefined;
	readonly debit_note?: boolean | null | undefined;
	readonly original_invoice?: string | null | undefined;
	readonly total?: string | null | undefined;
	readonly items?: readonly { readonly quantity: string }[] | null | undefined;
}): InvoiceDocumentKind {
	const rawTotal =
		input.total != null && input.total.trim() !== ''
			? parseDecimalUnsafe(input.total)
			: DECIMAL_ZERO;
	if (input.credit_note === true || cmpDecimal(rawTotal, DECIMAL_ZERO) < 0) {
		return 'credit_note';
	}
	if (cmpDecimal(rawTotal, DECIMAL_ZERO) > 0) {
		if (input.debit_note === true) return 'debit_note';
		if (input.original_invoice && input.original_invoice.trim() !== '') return 'debit_note';
		const items = input.items ?? [];
		if (
			items.length > 0 &&
			items.every((item) => cmpDecimal(parseDecimalUnsafe(item.quantity), DECIMAL_ZERO) === 0)
		) {
			return 'debit_note';
		}
	}
	return 'invoice';
}

export type HistoryTransactionBase = {
	readonly id: Id<'transactions'>;
	readonly kind: 'delivery' | 'invoice';
	readonly reference: string;
	readonly status: 'draft' | 'issued' | 'void';
	readonly issued_on: PlainDate | null;
};

export type HistoryTransactionInput =
	| HistoryTransactionBase
	| (HistoryTransactionBase & {
			readonly due_on: PlainDate | null;
			readonly total: string | null;
			readonly currency: string;
			readonly credit_note?: boolean | null | undefined;
			readonly debit_note?: boolean | null | undefined;
			readonly original_invoice?: string | null | undefined;
			readonly items: Row<'transactions'>['items'];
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

const txCurrency = (tx: HistoryTransactionInput): string | null =>
	'currency' in tx ? tx.currency : null;

/** What a document moves or bills. */
export type DocumentItems = NonNullable<Row<'transactions'>['items']>;

/** What settled a document, or money no document of this order is matched to yet. */
export type Settlement = {
	readonly id: string;
	readonly date: PlainDate;
	readonly rowKind: HistoryPaymentInput['kind'];
	readonly reference: string;
	readonly currency: string;
	readonly amount: string;
};

export type OrderFinancialRow =
	| {
			readonly id: string;
			readonly date: PlainDate | null;
			readonly rowKind: InvoiceDocumentKind;
			/** Underlying Kingdee document status (`draft` = unaudited, `issued`, `void`). */
			readonly docStatus: 'draft' | 'issued' | 'void';
			/** How much of it is settled; a void or draft document settles nothing. */
			readonly state: 'void' | 'draft' | 'open' | 'part' | 'settled';
			readonly reference: string;
			/** For credit/debit notes, the invoice reference credited or adjusted (`original_invoice`). */
			readonly originalInvoice: string | null;
			readonly dueOn: PlainDate | null;
			readonly currency: string;
			readonly amount: string;
			readonly open: string | null;
			readonly items: DocumentItems;
			readonly settledBy: readonly Settlement[];
	  }
	| (Settlement & {
			readonly docStatus: 'issued';
			readonly state: 'unmatched';
			readonly originalInvoice: null;
			readonly dueOn: null;
			readonly open: null;
			readonly items: DocumentItems;
			readonly settledBy: readonly [];
	  });

export type OrderFinancialSummary = {
	readonly currency: string;
	readonly hasForeignCurrency: boolean;
	readonly invoicedGross: string;
	readonly creditNotes: string;
	readonly debitNotes: string;
	readonly invoicedNet: string;
	readonly cashSettled: string;
	readonly offsets: string;
	readonly refunds: string;
	readonly totalSettled: string;
	readonly openBalance: string;
};

/**
 * Reconciles all commercial billing (invoices + red credit notes + debit notes) and settlements (receipts/payments,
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
	const fmt = (value: ScaledDecimal, curr: string = input.orderCurrency) =>
		formatDecimalFixed(value, curr === input.orderCurrency ? orderDigits : currencyDigits(curr));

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
	const settledByInvoice = new Map<string, ScaledDecimal>();
	for (const p of activePayments) {
		if (!p.invoice) continue;
		const linked = invoiceById.get(p.invoice);
		if (!linked || linked.status !== 'issued' || linked.currency !== p.currency) continue;
		const current = settledByInvoice.get(p.invoice) ?? DECIMAL_ZERO;
		settledByInvoice.set(p.invoice, addDecimal(current, parseDecimalUnsafe(p.amount)));
	}

	let hasForeignCurrency = false;
	let invoicedGross: ScaledDecimal = DECIMAL_ZERO;
	let creditNotes: ScaledDecimal = DECIMAL_ZERO;
	let debitNotes: ScaledDecimal = DECIMAL_ZERO;
	let cashSettled: ScaledDecimal = DECIMAL_ZERO;
	let offsets: ScaledDecimal = DECIMAL_ZERO;
	let externalOffsets: ScaledDecimal = DECIMAL_ZERO;
	let refunds: ScaledDecimal = DECIMAL_ZERO;
	const creditNoteBudgetByRef = new Map<string, ScaledDecimal>();

	const newestFirst = <T extends { readonly date: PlainDate | null; readonly reference: string }>(
		a: T,
		b: T
	) => compareAscii(b.date ?? '', a.date ?? '') || compareAscii(b.reference, a.reference);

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
				amount: fmt(parseDecimalUnsafe(p.amount), p.currency)
			}))
			.toSorted(newestFirst);

	const rows: OrderFinancialRow[] = settlementsOf(null).map((settlement) => ({
		...settlement,
		docStatus: 'issued' as const,
		state: 'unmatched' as const,
		originalInvoice: null,
		dueOn: null,
		open: null,
		items: [],
		settledBy: []
	}));

	for (const inv of invoices) {
		const rawTotal =
			'total' in inv && inv.total != null ? parseDecimalUnsafe(inv.total) : DECIMAL_ZERO;
		const items = ('items' in inv && inv.items) || [];
		const originalInvoice =
			'original_invoice' in inv && inv.original_invoice?.trim()
				? inv.original_invoice.trim()
				: null;
		const rowKind = classifyInvoiceDocument({
			credit_note: 'credit_note' in inv ? inv.credit_note : undefined,
			debit_note: 'debit_note' in inv ? inv.debit_note : undefined,
			original_invoice: originalInvoice,
			total: 'total' in inv ? inv.total : null,
			items
		});
		const isCreditNote = rowKind === 'credit_note';
		const isDebitNote = rowKind === 'debit_note';
		const total =
			isCreditNote && cmpDecimal(rawTotal, DECIMAL_ZERO) > 0 ? negDecimal(rawTotal) : rawTotal;
		const rowCurrency = txCurrency(inv) ?? input.orderCurrency;
		if (inv.status === 'issued') {
			if (rowCurrency !== input.orderCurrency) {
				hasForeignCurrency = true;
			} else if (isCreditNote) {
				const absCn = absDecimal(total);
				creditNotes = addDecimal(creditNotes, absCn);
				const ref = inv.reference.trim();
				if (ref !== '') {
					creditNoteBudgetByRef.set(
						ref,
						addDecimal(creditNoteBudgetByRef.get(ref) ?? DECIMAL_ZERO, absCn)
					);
				}
			} else if (isDebitNote) {
				debitNotes = addDecimal(debitNotes, total);
			} else {
				invoicedGross = addDecimal(invoicedGross, total);
			}
		}
		const invSettled = settledByInvoice.get(inv.id) ?? DECIMAL_ZERO;
		const invOpen = inv.status === 'issued' && !isCreditNote ? subDecimal(total, invSettled) : null;
		rows.push({
			id: `inv:${inv.id}`,
			date: inv.issued_on,
			rowKind,
			docStatus: inv.status,
			state:
				inv.status === 'draft'
					? 'draft'
					: inv.status === 'void'
						? 'void'
						: isCreditNote
							? 'settled'
							: invOpen === null
								? 'open'
								: cmpDecimal(invOpen, DECIMAL_ZERO) === 0
									? 'settled'
									: cmpDecimal(invSettled, DECIMAL_ZERO) === 0
										? 'open'
										: 'part',
			reference: inv.reference,
			originalInvoice,
			dueOn: 'due_on' in inv ? inv.due_on : null,
			currency: rowCurrency,
			amount: fmt(total, rowCurrency),
			open: invOpen !== null ? fmt(invOpen, rowCurrency) : null,
			items,
			settledBy: settlementsOf(inv.id)
		});
	}

	for (const p of activePayments) {
		const amt = parseDecimalUnsafe(p.amount);
		const linked = p.invoice ? invoiceById.get(p.invoice) : undefined;
		const linkedToInactiveInvoice = linked !== undefined && linked.status !== 'issued';
		if (!linkedToInactiveInvoice) {
			if (p.currency !== input.orderCurrency) {
				hasForeignCurrency = true;
			} else if (p.kind === 'offset') {
				offsets = addDecimal(offsets, amt);
				// A credit note already counted in `creditNotes` on this order also produces a Kingdee offset row
				// when applied to an invoice; deduct only the uncounted portion so `openBalance` never double-credits it.
				const against = p.offset_against?.trim() ?? '';
				const budget =
					against !== '' ? (creditNoteBudgetByRef.get(against) ?? DECIMAL_ZERO) : DECIMAL_ZERO;
				if (cmpDecimal(budget, DECIMAL_ZERO) > 0 && cmpDecimal(amt, DECIMAL_ZERO) > 0) {
					const absorbed = cmpDecimal(amt, budget) <= 0 ? amt : budget;
					creditNoteBudgetByRef.set(against, subDecimal(budget, absorbed));
					externalOffsets = addDecimal(externalOffsets, subDecimal(amt, absorbed));
				} else {
					externalOffsets = addDecimal(externalOffsets, amt);
				}
			} else if (p.kind === 'refund') {
				refunds = addDecimal(refunds, absDecimal(amt));
			} else {
				cashSettled = addDecimal(cashSettled, amt);
			}
		}
	}

	rows.sort(newestFirst);

	const invoicedNet = subDecimal(addDecimal(invoicedGross, debitNotes), creditNotes);
	const totalSettled = addDecimal(subDecimal(cashSettled, refunds), externalOffsets);
	const openBalance = subDecimal(invoicedNet, totalSettled);

	return {
		summary: {
			currency: input.orderCurrency,
			hasForeignCurrency,
			invoicedGross: fmt(invoicedGross),
			creditNotes: fmt(creditNotes),
			debitNotes: fmt(debitNotes),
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
