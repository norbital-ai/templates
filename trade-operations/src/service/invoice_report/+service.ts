// Pure zero-runtime-dep Finance Invoices & Settlement enrichment service (`1 row = 1 actual Kingdee invoice`).
// Supports policy-gated EPG contract/cost/PO/duty/freight/interest/commission/margin enrichment
// so Finance/Managers/Admin see full details in row expansion, Invoice Detail Sheet, and Excel export,
// while Procurement sees strictly clean invoice & payment columns with zero sales margin leakage.
import {
	DECIMAL_ZERO,
	PlainDate,
	absDecimal,
	addDecimal,
	cmpDecimal,
	divDecimal,
	formatDecimalFixed,
	mulDecimal,
	negDecimal,
	parseDecimalUnsafe,
	subDecimal,
	type Id,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import { currencyDigits, qtyToDisplay, shownPrice } from '../quantities/+service.js';
import { classifyInvoiceDocument } from '../order_history/+service.js';
import { resolvePurchaseLinkInfo, type PurchaseLinkLineInput } from '../purchase_link/+service.js';

const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const dec = (value: string | null | undefined): ScaledDecimal =>
	value && value.trim() !== '' ? parseDecimalUnsafe(value) : DECIMAL_ZERO;
const optDec = (value: string | null | undefined): ScaledDecimal | null =>
	value && value.trim() !== '' ? parseDecimalUnsafe(value) : null;
const latestDate = (dates: readonly (PlainDate | null | undefined)[]): PlainDate | null =>
	dates.reduce<PlainDate | null>((best, d) => (d && (!best || d > best) ? d : best), null);

export type InvoiceDirectionFilter = 'all' | 'sales' | 'purchasing';
export type InvoiceStatusFilter = 'all' | 'open' | 'overdue' | 'settled' | 'void';
export type DerivedInvoiceStatus = 'draft' | 'open' | 'overdue' | 'settled' | 'void';

export type InvoiceItemInput = {
	readonly order_line_id: string;
	readonly product_name: string;
	readonly delivery?: string | null | undefined;
	readonly lot_number?: string | null | undefined;
	readonly quantity: string;
	readonly unit: string;
	readonly net_amount?: string | null | undefined;
};

export type InvoiceTransactionInput = {
	readonly id: Id<'transactions'>;
	readonly kind: 'invoice' | 'delivery';
	readonly reference: string;
	readonly status: 'draft' | 'issued' | 'void';
	readonly credit_note?: boolean | null | undefined;
	readonly debit_note?: boolean | null | undefined;
	readonly original_invoice?: string | null | undefined;
	readonly issued_on: PlainDate | null;
	readonly due_on: PlainDate | null;
	readonly currency: string;
	readonly total: string | null;
	readonly items?: readonly InvoiceItemInput[] | null | undefined;
	readonly order: {
		readonly id: Id<'orders'>;
		readonly number: string;
		readonly direction: 'sales' | 'purchasing';
		readonly party_name: string | null;
		readonly owner_name: string | null;
		readonly currency: string;
		readonly groups?:
			readonly { readonly arrived_on?: PlainDate | null | undefined }[] | null | undefined;
	} | null;
};

export type InvoicePaymentInput = {
	readonly invoice: Id<'transactions'> | null;
	readonly order?: Id<'orders'> | null;
	readonly reference?: string | null;
	readonly offset_against?: string | null;
	readonly kind: 'receipt' | 'payment' | 'refund' | 'offset';
	readonly currency?: string | null;
	readonly amount: string;
	readonly settled_on: PlainDate;
	readonly received_on: PlainDate | null;
	readonly active: boolean;
};

export type InvoiceItemRow = {
	readonly orderLineId: string;
	readonly productName: string;
	readonly delivery: string | null;
	readonly lotNumber: string | null;
	readonly quantityDisplay: string;
	readonly unit: string;
	readonly netAmount: string | null;
};

export type InvoiceReceiptRow = {
	readonly reference: string;
	readonly kind: 'receipt' | 'payment' | 'refund' | 'offset';
	readonly date: PlainDate;
	readonly amount: string;
	readonly currency: string;
};

export type InvoiceOrderEnrichmentInput = {
	readonly id: Id<'orders'>;
	readonly number: string;
	readonly party_order_no?: string | null | undefined;
	readonly logistics_fee?: string | null | undefined;
	readonly other_freight?: string | null | undefined;
	readonly acceptance_discount_fee?: string | null | undefined;
	readonly trade?:
		| {
				readonly kind: 'domestic' | 'foreign';
				readonly shipping_terms?: string | null | undefined;
		  }
		| null
		| undefined;
	readonly party?: { readonly name: string; readonly related_party: boolean } | null | undefined;
	readonly payment_terms?: { readonly name: string } | null | undefined;
	readonly logistics_handler?: { readonly name: string } | null | undefined;
	readonly lines?: readonly (Omit<
		PurchaseLinkLineInput,
		'purchase_order' | 'purchase_order_line' | 'purchase_links'
	> & {
		readonly id: Id<'order_lines'>;
		readonly group?: { readonly arrived_on?: PlainDate | null | undefined } | null | undefined;
		readonly purchase_order?:
			| {
					readonly id: Id<'orders'>;
					readonly number: string;
					readonly ordered_on: PlainDate;
					readonly party_name: string | null;
					readonly currency: string;
					readonly estimated_fx_rate?: string | null | undefined;
					readonly kingdee?: { readonly reference: string; readonly exchange_rate: string } | null;
					readonly lines?: readonly {
						readonly product: Id<'products'>;
						readonly unit_price: string;
						readonly currency: string;
						readonly unit: string;
						readonly total?: string;
					}[];
			  }
			| null
			| undefined;
		readonly purchase_order_line?:
			| {
					readonly product: Id<'products'>;
					readonly unit_price: string;
					readonly currency: string;
					readonly unit: string;
					readonly total?: string;
			  }
			| null
			| undefined;
		readonly purchase_links?:
			| readonly {
					readonly id?: Id<'order_line_purchase_links'> | undefined;
					readonly external_po_no?: string | null | undefined;
					readonly allocated_qty?: string | null | undefined;
					readonly purchase_order?:
						| {
								readonly id: Id<'orders'>;
								readonly number: string;
								readonly ordered_on: PlainDate;
								readonly party_name: string | null;
								readonly currency: string;
								readonly estimated_fx_rate?: string | null | undefined;
								readonly kingdee?: {
									readonly reference: string;
									readonly exchange_rate: string;
								} | null;
								readonly lines?: readonly {
									readonly product: Id<'products'>;
									readonly unit_price: string;
									readonly currency: string;
									readonly unit: string;
									readonly total?: string;
								}[];
						  }
						| null
						| undefined;
					readonly purchase_order_line?:
						| {
								readonly product: Id<'products'>;
								readonly unit_price: string;
								readonly currency: string;
								readonly unit: string;
								readonly total?: string;
						  }
						| null
						| undefined;
			  }[]
			| null
			| undefined;
	})[];
	readonly transactions?: readonly {
		readonly kind: 'invoice' | 'delivery';
		readonly status: 'draft' | 'issued' | 'void';
		readonly issued_on: PlainDate | null;
	}[];
};

export type InvoiceCostLineInput = {
	readonly order_line: string | null;
	readonly order: Id<'orders'> | null;
	readonly quantity: string;
	readonly unit: string;
	readonly cost_currency: string | null;
	readonly cost: string | null;
	readonly margin: string | null;
};

export type InvoicePurchaseDutyInput = {
	readonly poNumber: string;
	readonly productSpec?: string | null | undefined;
	readonly orderedOn?: PlainDate | null | undefined;
	readonly supplierName?: string | null | undefined;
	readonly settlement?: string | null | undefined;
	readonly unit?: string | null | undefined;
	readonly quantity?: string | null | undefined;
	readonly currency?: string | null | undefined;
	readonly unitPrice?: string | null | undefined;
	readonly exchangeRate?: string | null | undefined;
	readonly amountBase?: string | null | undefined;
	readonly invoiceNumbers?: string | null | undefined;
	readonly invoicedOn?: PlainDate | null | undefined;
	readonly invoiceAmount?: string | null | undefined;
	readonly netAmount?: string | null | undefined;
	readonly paidAmount?: string | null | undefined;
	readonly paidOn?: PlainDate | null | undefined;
	readonly duty: string | null;
	readonly importVat: string | null;
	readonly taxPaidOn?: PlainDate | null | undefined;
};

export type InvoiceCommissionLineInput = {
	readonly order: Id<'orders'> | null;
	readonly product?: string | null | undefined;
	readonly status: 'earned' | 'ineligible' | 'unresolved' | 'adjustment';
	readonly currency: string;
	readonly amount: string | null;
};

export type InvoiceEnrichmentBundle = {
	readonly orders: readonly InvoiceOrderEnrichmentInput[];
	readonly costLines: readonly InvoiceCostLineInput[];
	readonly purchaseDuties: readonly InvoicePurchaseDutyInput[];
	readonly commissionLines: readonly InvoiceCommissionLineInput[];
	readonly financingInterestRatePct?: string | null | undefined;
};

export type InvoiceSettlementEnrichment = {
	readonly customerNature: 'related' | 'third_party' | null;
	readonly customerPoNo: string | null;
	readonly paymentTerms: string | null;
	readonly shippingMode: string | null;
	readonly shippedOn: PlainDate | null;
	readonly arrivedOn: PlainDate | null;
	readonly logPic: string | null;
	readonly poNo: string | null;
	readonly poDate: PlainDate | null;
	readonly supplier: string | null;
	readonly poCurrency: string | null;
	readonly poExchangeRate: string | null;
	readonly estFxRate: string | null;
	readonly customsDuty: string | null;
	readonly inputVat: string | null;
	readonly taxPaidDate: PlainDate | null;
	readonly logisticsFee: string | null;
	readonly otherFreight: string | null;
	readonly acceptanceDiscountFee: string | null;
	readonly financingInterest: string | null;
	readonly commission: string | null;
	readonly commissionCurrency: string | null;
	readonly landedCost: string | null;
	readonly costCurrency: string | null;
	readonly grossProfit: string | null;
	readonly netMargin: string | null;
};

export type InvoiceReportRow = {
	readonly $id: Id<'transactions'>;
	readonly reference: string;
	readonly creditNote: boolean;
	readonly debitNote: boolean;
	readonly originalInvoice: string | null;
	readonly direction: 'sales' | 'purchasing';
	readonly orderId: Id<'orders'> | null;
	readonly orderNumber: string;
	readonly partyName: string;
	readonly ownerName: string;
	readonly issuedOn: PlainDate | null;
	readonly dueOn: PlainDate | null;
	readonly paidOn: PlainDate | null;
	readonly status: 'draft' | 'issued' | 'void';
	readonly invoiceStatus: DerivedInvoiceStatus;
	readonly currency: string;
	readonly total: string;
	readonly settled: string;
	readonly open: string;
	readonly collectionDays: number | null;
	readonly daysOverdue: number | null;
	readonly productSummary: string;
	readonly items: readonly InvoiceItemRow[];
	readonly payments: readonly InvoiceReceiptRow[];
	readonly enrichment: InvoiceSettlementEnrichment | null;
	// Flattened export-ready fields (null when policy-gated enrichment is omitted)
	readonly poNo: string | null;
	readonly poDate: PlainDate | null;
	readonly supplier: string | null;
	readonly customsDuty: string | null;
	readonly inputVat: string | null;
	readonly taxPaidDate: PlainDate | null;
	readonly logisticsFee: string | null;
	readonly otherFreight: string | null;
	readonly acceptanceDiscountFee: string | null;
	readonly financingInterest: string | null;
	readonly commission: string | null;
	readonly commissionCurrency: string | null;
	readonly landedCost: string | null;
	readonly costCurrency: string | null;
	readonly grossProfit: string | null;
	readonly netMargin: string | null;
};

export type InvoiceCurrencyTotals = {
	readonly currency: string;
	readonly invoicedTotal: string;
	readonly settledTotal: string;
	readonly openTotal: string;
	readonly overdueTotal: string;
	readonly invoiceCount: number;
	readonly overdueCount: number;
};

export type InvoiceReport = {
	readonly rows: readonly InvoiceReportRow[];
	readonly totals: readonly InvoiceCurrencyTotals[];
};

const summarizeInvoiceItems = (
	rawItems: readonly InvoiceItemInput[] | null | undefined
): { readonly productSummary: string; readonly items: readonly InvoiceItemRow[] } => {
	const list = rawItems ?? [];
	if (list.length === 0) return { productSummary: '—', items: [] };
	const items: InvoiceItemRow[] = [];
	const names: string[] = [];
	const seen = new Set<string>();
	for (const item of list) {
		const display = qtyToDisplay(item.quantity, item.unit) ?? item.quantity;
		items.push({
			orderLineId: item.order_line_id,
			productName: item.product_name,
			delivery: item.delivery ?? null,
			lotNumber: item.lot_number ?? null,
			quantityDisplay: display,
			unit: item.unit,
			netAmount: item.net_amount ?? null
		});
		if (!seen.has(item.product_name)) {
			seen.add(item.product_name);
			names.push(item.product_name);
		}
	}
	const first = names[0] ?? '—';
	return {
		productSummary: names.length > 1 ? `${first} +${names.length - 1}` : first,
		items
	};
};

const settledByInvoice = (payments: readonly InvoicePaymentInput[]) => {
	const sums = new Map<Id<'transactions'>, ScaledDecimal>();
	const paidDates = new Map<Id<'transactions'>, PlainDate | null>();
	const receipts = new Map<Id<'transactions'>, InvoiceReceiptRow[]>();

	for (const p of payments) {
		if (!p.active || p.invoice === null) continue;
		const delta = p.kind === 'refund' ? subDecimal(DECIMAL_ZERO, dec(p.amount)) : dec(p.amount);
		sums.set(p.invoice, addDecimal(sums.get(p.invoice) ?? DECIMAL_ZERO, delta));
		const day = p.received_on ?? p.settled_on;
		paidDates.set(p.invoice, latestDate([paidDates.get(p.invoice) ?? null, day]));
		const list = receipts.get(p.invoice) ?? [];
		list.push({
			reference: p.reference ?? '—',
			kind: p.kind,
			date: day,
			amount: p.amount,
			currency: p.currency ?? 'CNY'
		});
		receipts.set(p.invoice, list);
	}
	for (const list of receipts.values()) {
		list.sort((a, b) => compareAscii(b.date, a.date) || compareAscii(b.reference, a.reference));
	}
	return { sums, paidDates, receipts };
};

/**
 * Computes policy-gated EPG contract, PO, import duty, freight, acceptance discount,
 * financing interest, commission, and gross profit enrichment for one invoice.
 */
export function buildInvoiceEnrichment(args: {
	readonly order: InvoiceOrderEnrichmentInput;
	readonly billedLineIds: ReadonlySet<string>;
	readonly total: ScaledDecimal;
	readonly currency: string;
	readonly collectionDays: number | null;
	readonly costLines: readonly InvoiceCostLineInput[];
	readonly purchaseDuties: readonly InvoicePurchaseDutyInput[];
	readonly commissionLines: readonly InvoiceCommissionLineInput[];
	readonly financingInterestRatePct?: string | null | undefined;
}): InvoiceSettlementEnrichment {
	const { order, billedLineIds } = args;
	const digits = currencyDigits(args.currency);
	const lines = order.lines ?? [];
	const matchingLines =
		billedLineIds.size > 0 ? lines.filter((line) => billedLineIds.has(String(line.id))) : lines;
	const scopedLines = matchingLines.length > 0 ? matchingLines : lines;

	// Linked PO summary across billed lines
	const poNumbers: string[] = [];
	const seenPo = new Set<string>();
	let poDate: PlainDate | null = null;
	let supplier: string | null = null;
	let poCurrency: string | null = null;
	let poExchangeRate: string | null = null;
	let estFxRate: string | null = null;

	for (const line of scopedLines) {
		const linked = resolvePurchaseLinkInfo(line);
		const linePoRefs =
			linked.links.length > 0
				? linked.links.map((item) => item.poNumber)
				: linked.poNumber
					? [linked.poNumber]
					: [];
		for (const poNo of linePoRefs) {
			if (!seenPo.has(poNo)) {
				seenPo.add(poNo);
				poNumbers.push(poNo);
			}
		}
		if (linked.poDate && (poDate === null || linked.poDate > poDate)) poDate = linked.poDate;
		const sourcePos = [
			...(line.purchase_links ?? []).flatMap((entry) =>
				entry.purchase_order ? [entry.purchase_order] : []
			),
			...(line.purchase_order ? [line.purchase_order] : [])
		];
		for (const po of sourcePos) {
			supplier ??= po.party_name ?? null;
			poCurrency ??= po.currency;
			poExchangeRate ??= po.kingdee?.exchange_rate ?? null;
			estFxRate ??= po.estimated_fx_rate ?? null;
		}
	}

	// Import duty, VAT & tax-paid date from linked PO(s)
	let dutySum: ScaledDecimal | null = null;
	let vatSum: ScaledDecimal | null = null;
	let taxPaidDate: PlainDate | null = null;
	for (const poNo of poNumbers) {
		for (const duty of args.purchaseDuties) {
			if (duty.poNumber !== poNo) continue;
			const d = optDec(duty.duty);
			if (d !== null) dutySum = addDecimal(dutySum ?? DECIMAL_ZERO, d);
			const v = optDec(duty.importVat);
			if (v !== null) vatSum = addDecimal(vatSum ?? DECIMAL_ZERO, v);
			if (duty.taxPaidOn && (taxPaidDate === null || duty.taxPaidOn > taxPaidDate)) {
				taxPaidDate = duty.taxPaidOn;
			}
		}
	}

	// Cost & gross profit from delivery `trade_lines`
	let landedCostDec: ScaledDecimal | null = null;
	let grossProfitDec: ScaledDecimal | null = null;
	let costCurrency: string | null = null;
	const orderCosts = args.costLines.filter((c) => {
		if (c.order !== order.id) return false;
		if (billedLineIds.size > 0 && c.order_line !== null) {
			return billedLineIds.has(c.order_line);
		}
		return true;
	});
	const costPool =
		orderCosts.length > 0 ? orderCosts : args.costLines.filter((c) => c.order === order.id);
	for (const c of costPool) {
		if (c.cost_currency && costCurrency === null) costCurrency = c.cost_currency;
		const costV = optDec(c.cost);
		if (costV !== null) landedCostDec = addDecimal(landedCostDec ?? DECIMAL_ZERO, costV);
		const marginV = optDec(c.margin);
		if (marginV !== null) grossProfitDec = addDecimal(grossProfitDec ?? DECIMAL_ZERO, marginV);
	}

	// Commission earned / adjusted for this order
	let commDec: ScaledDecimal | null = null;
	let commCurrency: string | null = null;
	for (const cl of args.commissionLines) {
		if (cl.order !== order.id) continue;
		if (cl.status !== 'earned' && cl.status !== 'adjustment') continue;
		const a = optDec(cl.amount);
		if (a !== null) {
			commDec = addDecimal(commDec ?? DECIMAL_ZERO, a);
			commCurrency ??= cl.currency;
		}
	}

	// Financing interest = total * (annualRatePct / 100) * (collectionDays / 365)
	let financingInterest: string | null = null;
	const ratePct = optDec(args.financingInterestRatePct ?? '12.00');
	if (
		args.collectionDays !== null &&
		args.collectionDays > 0 &&
		ratePct !== null &&
		cmpDecimal(ratePct, DECIMAL_ZERO) > 0 &&
		cmpDecimal(args.total, DECIMAL_ZERO) > 0
	) {
		const numerator = mulDecimal(
			mulDecimal(args.total, ratePct),
			parseDecimalUnsafe(String(args.collectionDays))
		);
		const computed = divDecimal(numerator, parseDecimalUnsafe('36500'), digits, 'half-from-zero');
		if (computed !== undefined) financingInterest = formatDecimalFixed(computed, digits);
	}

	const shippedOn = latestDate(
		(order.transactions ?? [])
			.filter((t) => t.kind === 'delivery' && t.status === 'issued')
			.map((t) => t.issued_on)
	);
	const arrivedOn = latestDate(scopedLines.map((l) => l.group?.arrived_on));
	const shippingMode = order.trade
		? order.trade.kind === 'foreign' && order.trade.shipping_terms
			? `foreign:${order.trade.shipping_terms}`
			: order.trade.kind
		: null;

	const costCur = costCurrency ?? args.currency;
	const costDigits = currencyDigits(costCur);
	let netMarginDec: ScaledDecimal | null = grossProfitDec;
	if (netMarginDec !== null) {
		const deductions: readonly (ScaledDecimal | null)[] = [
			optDec(order.logistics_fee),
			optDec(order.other_freight),
			optDec(order.acceptance_discount_fee),
			args.currency === costCur ? optDec(financingInterest) : null,
			(commCurrency ?? args.currency) === costCur ? commDec : null
		];
		for (const item of deductions) {
			if (item !== null) netMarginDec = subDecimal(netMarginDec, item);
		}
	}
	return {
		customerNature: order.party ? (order.party.related_party ? 'related' : 'third_party') : null,
		customerPoNo: order.party_order_no ?? null,
		paymentTerms: order.payment_terms?.name ?? null,
		shippingMode,
		shippedOn,
		arrivedOn,
		logPic: order.logistics_handler?.name ?? null,
		poNo: poNumbers.length > 0 ? poNumbers.join(', ') : null,
		poDate,
		supplier,
		poCurrency,
		poExchangeRate,
		estFxRate,
		customsDuty: dutySum !== null ? formatDecimalFixed(dutySum, 2) : null,
		inputVat: vatSum !== null ? formatDecimalFixed(vatSum, 2) : null,
		taxPaidDate,
		logisticsFee: order.logistics_fee ?? null,
		otherFreight: order.other_freight ?? null,
		acceptanceDiscountFee: order.acceptance_discount_fee ?? null,
		financingInterest,
		commission:
			commDec !== null
				? formatDecimalFixed(commDec, currencyDigits(commCurrency ?? args.currency))
				: null,
		commissionCurrency: commCurrency,
		landedCost: landedCostDec !== null ? formatDecimalFixed(landedCostDec, costDigits) : null,
		costCurrency,
		grossProfit: grossProfitDec !== null ? formatDecimalFixed(grossProfitDec, costDigits) : null,
		netMargin: netMarginDec !== null ? formatDecimalFixed(netMarginDec, costDigits) : null
	};
}

/**
 * Builds the Finance Invoices report strictly `1 row = 1 actual Kingdee invoice` over `transactions`
 * (`kind === 'invoice'`) and active `source_payments`, optionally enriched with policy-gated EPG
 * contract/cost/PO/duty/freight/interest/commission/margin details.
 *
 * Invariants:
 * - Non-invoice (`delivery`) transactions are strictly ignored.
 * - Voided invoices remain listed when matching the filter, but contribute 0 to currency totals.
 * - `0 <= overdueTotal <= openTotal <= invoicedTotal` per currency.
 * - When `enrichment` is omitted (e.g. Procurement), every row's `enrichment` & margin columns are strictly `null`.
 */
export function buildInvoiceReport(args: {
	readonly transactions: readonly InvoiceTransactionInput[];
	readonly payments: readonly InvoicePaymentInput[];
	readonly today: PlainDate;
	readonly direction: InvoiceDirectionFilter;
	readonly status: InvoiceStatusFilter;
	readonly enrichment?: InvoiceEnrichmentBundle | null | undefined;
}): InvoiceReport {
	const { sums, paidDates, receipts } = settledByInvoice(args.payments);
	const orderMap = new Map<Id<'orders'>, InvoiceOrderEnrichmentInput>(
		(args.enrichment?.orders ?? []).map((o) => [o.id, o])
	);
	const allRows: InvoiceReportRow[] = [];

	for (const tx of args.transactions) {
		if (tx.kind !== 'invoice') continue;
		const direction = tx.order?.direction ?? 'sales';
		if (args.direction !== 'all' && direction !== args.direction) continue;

		const currency = tx.currency || tx.order?.currency || 'CNY';
		const digits = currencyDigits(currency);
		const rawTotal = dec(tx.total);
		const originalInvoice = tx.original_invoice?.trim() ? tx.original_invoice.trim() : null;
		const docKind = classifyInvoiceDocument({
			credit_note: tx.credit_note,
			debit_note: tx.debit_note,
			original_invoice: originalInvoice,
			total: tx.total,
			items: tx.items
		});
		const creditNote = docKind === 'credit_note';
		const debitNote = docKind === 'debit_note';
		const totalDec =
			creditNote && cmpDecimal(rawTotal, DECIMAL_ZERO) > 0 ? negDecimal(rawTotal) : rawTotal;
		const settledRaw = sums.get(tx.id) ?? DECIMAL_ZERO;
		const settledDec = cmpDecimal(settledRaw, DECIMAL_ZERO) < 0 ? DECIMAL_ZERO : settledRaw;
		const rawOpen =
			tx.status === 'void' || creditNote ? DECIMAL_ZERO : subDecimal(totalDec, settledDec);
		const openDec = cmpDecimal(rawOpen, DECIMAL_ZERO) < 0 ? DECIMAL_ZERO : rawOpen;
		const paidOn = paidDates.get(tx.id) ?? null;

		let invoiceStatus: DerivedInvoiceStatus;
		let daysOverdue: number | null = null;
		if (tx.status === 'void') {
			invoiceStatus = 'void';
		} else if (tx.status === 'draft') {
			invoiceStatus = 'draft';
		} else if (creditNote || cmpDecimal(openDec, DECIMAL_ZERO) <= 0) {
			invoiceStatus = 'settled';
		} else if (tx.due_on !== null && tx.due_on < args.today) {
			invoiceStatus = 'overdue';
			daysOverdue = PlainDate.diffDays(args.today, tx.due_on);
		} else {
			invoiceStatus = 'open';
		}

		if (args.status !== 'all') {
			if (args.status === 'open' && invoiceStatus !== 'open' && invoiceStatus !== 'overdue')
				continue;
			if (args.status !== 'open' && invoiceStatus !== args.status) continue;
		}

		const collectionDays =
			paidOn !== null && tx.issued_on !== null
				? Math.max(0, PlainDate.diffDays(paidOn, tx.issued_on))
				: null;

		const itemSummary = summarizeInvoiceItems(tx.items);
		const orderInput = tx.order ? orderMap.get(tx.order.id) : undefined;
		const enrichment =
			args.enrichment && orderInput
				? buildInvoiceEnrichment({
						order: orderInput,
						billedLineIds: new Set(itemSummary.items.map((i) => i.orderLineId)),
						total: totalDec,
						currency,
						collectionDays,
						costLines: args.enrichment.costLines,
						purchaseDuties: args.enrichment.purchaseDuties,
						commissionLines: args.enrichment.commissionLines,
						financingInterestRatePct: args.enrichment.financingInterestRatePct
					})
				: null;

		allRows.push({
			$id: tx.id,
			reference: tx.reference,
			creditNote,
			debitNote,
			originalInvoice,
			direction,
			orderId: tx.order?.id ?? null,
			orderNumber: tx.order?.number ?? '—',
			partyName: tx.order?.party_name ?? '—',
			ownerName: tx.order?.owner_name ?? '—',
			issuedOn: tx.issued_on,
			dueOn: tx.due_on,
			paidOn,
			status: tx.status,
			invoiceStatus,
			currency,
			total: formatDecimalFixed(totalDec, digits),
			settled: formatDecimalFixed(settledDec, digits),
			open: formatDecimalFixed(openDec, digits),
			collectionDays,
			daysOverdue,
			productSummary: itemSummary.productSummary,
			items: itemSummary.items,
			payments: receipts.get(tx.id) ?? [],
			enrichment,
			poNo: enrichment?.poNo ?? null,
			poDate: enrichment?.poDate ?? null,
			supplier: enrichment?.supplier ?? null,
			customsDuty: enrichment?.customsDuty ?? null,
			inputVat: enrichment?.inputVat ?? null,
			taxPaidDate: enrichment?.taxPaidDate ?? null,
			logisticsFee: enrichment?.logisticsFee ?? null,
			otherFreight: enrichment?.otherFreight ?? null,
			acceptanceDiscountFee: enrichment?.acceptanceDiscountFee ?? null,
			financingInterest: enrichment?.financingInterest ?? null,
			commission: enrichment?.commission ?? null,
			commissionCurrency: enrichment?.commissionCurrency ?? null,
			landedCost: enrichment?.landedCost ?? null,
			costCurrency: enrichment?.costCurrency ?? null,
			grossProfit: enrichment?.grossProfit ?? null,
			netMargin: enrichment?.netMargin ?? null
		});
	}

	allRows.sort(
		(a, b) =>
			compareAscii(b.issuedOn ?? '', a.issuedOn ?? '') || compareAscii(b.reference, a.reference)
	);

	const totalsByCurrency = new Map<
		string,
		{
			invoiced: ScaledDecimal;
			settled: ScaledDecimal;
			open: ScaledDecimal;
			overdue: ScaledDecimal;
			invoiceCount: number;
			overdueCount: number;
		}
	>();
	for (const row of allRows) {
		if (row.status === 'void') continue;
		const existing = totalsByCurrency.get(row.currency) ?? {
			invoiced: DECIMAL_ZERO,
			settled: DECIMAL_ZERO,
			open: DECIMAL_ZERO,
			overdue: DECIMAL_ZERO,
			invoiceCount: 0,
			overdueCount: 0
		};
		const totalD = dec(row.total);
		const settledD = dec(row.settled);
		const openD = dec(row.open);
		existing.invoiced = addDecimal(existing.invoiced, totalD);
		existing.settled = addDecimal(existing.settled, settledD);
		existing.open = addDecimal(existing.open, openD);
		existing.invoiceCount += 1;
		if (row.invoiceStatus === 'overdue') {
			existing.overdue = addDecimal(existing.overdue, openD);
			existing.overdueCount += 1;
		}
		totalsByCurrency.set(row.currency, existing);
	}

	const totals = [...totalsByCurrency]
		.sort(([a], [b]) => compareAscii(a, b))
		.map(([currency, sumsForCurrency]): InvoiceCurrencyTotals => {
			const digits = currencyDigits(currency);
			return {
				currency,
				invoicedTotal: formatDecimalFixed(sumsForCurrency.invoiced, digits),
				settledTotal: formatDecimalFixed(sumsForCurrency.settled, digits),
				openTotal: formatDecimalFixed(sumsForCurrency.open, digits),
				overdueTotal: formatDecimalFixed(sumsForCurrency.overdue, digits),
				invoiceCount: sumsForCurrency.invoiceCount,
				overdueCount: sumsForCurrency.overdueCount
			};
		});

	return { rows: allRows, totals };
}

// ── Unified 1-1 Sales Contract & Payment Settlement Ledger (1 row = 1 sales order item) ──
// Covers 100% of the 33-column `salecontract` sheet (A:AG) and 48-column `payment` sheet (A:AV)
// strictly by joining our synced Fuselage models (`orders.ledger`, `source_payments`,
// `source_purchase_orders`, `trade_lines.ledger_costs`, `commission_lines`, `commercial_settings`).

export type SalesContractStatusFilter = 'all' | 'open' | 'shipped' | 'unaudited';
export type DerivedContractStatus = 'local' | 'draft' | 'issued' | 'closed';

export type LedgerPurchaseOrderRef = {
	readonly id: Id<'orders'>;
	readonly number: string;
	readonly ordered_on: PlainDate;
	readonly party_name: string | null;
	readonly party_order_no?: string | null | undefined;
	readonly currency: string;
	readonly tax_inclusive?: boolean | undefined;
	readonly estimated_fx_rate?: string | null | undefined;
	readonly kingdee?: { readonly reference: string; readonly exchange_rate: string } | null;
	readonly payment_terms?: { readonly name: string } | null | undefined;
	readonly lines?: readonly {
		readonly product: Id<'products'>;
		readonly quantity?: string | undefined;
		readonly unit: string;
		readonly unit_price: string;
		readonly tax_rate?: string | null | undefined;
		readonly net?: string | undefined;
		readonly tax?: string | undefined;
		readonly total?: string | undefined;
		readonly currency: string;
	}[];
	readonly transactions?: readonly {
		readonly id?: Id<'transactions'> | undefined;
		readonly kind: 'invoice' | 'delivery';
		readonly reference: string;
		readonly status: 'draft' | 'issued' | 'void';
		readonly issued_on: PlainDate | null;
		readonly total: string | null;
	}[];
	readonly source_payments?: readonly InvoicePaymentInput[] | undefined;
};

export type LedgerPurchaseLineRef = {
	readonly product: Id<'products'>;
	readonly quantity?: string | undefined;
	readonly unit: string;
	readonly unit_price: string;
	readonly tax_rate?: string | null | undefined;
	readonly net?: string | undefined;
	readonly tax?: string | undefined;
	readonly total?: string | undefined;
	readonly currency: string;
};

export type SalesContractOrderInput = {
	readonly id: Id<'orders'>;
	readonly number: string;
	readonly direction: 'sales' | 'purchasing';
	readonly linked: boolean;
	readonly voided: boolean;
	readonly ordered_on: PlainDate;
	readonly estimated_delivery_date?: PlainDate | null | undefined;
	readonly currency: string;
	readonly party_order_no?: string | null | undefined;
	readonly owner_name?: string | null | undefined;
	readonly logistics_fee?: string | null | undefined;
	readonly other_freight?: string | null | undefined;
	readonly acceptance_discount_fee?: string | null | undefined;
	readonly trade?:
		| {
				readonly kind: 'domestic' | 'foreign';
				readonly shipping_terms?: string | null | undefined;
		  }
		| null
		| undefined;
	readonly kingdee?: {
		readonly status: 'draft' | 'issued' | 'void';
		readonly closed: boolean;
		readonly exchange_rate?: string | null | undefined;
	} | null;
	readonly party?: { readonly name: string; readonly related_party: boolean } | null | undefined;
	readonly payment_terms?: { readonly name: string } | null | undefined;
	readonly logistics_handler?: { readonly name: string } | null | undefined;
	readonly lines: readonly {
		readonly id: Id<'order_lines'>;
		readonly product: Id<'products'>;
		readonly product_name: string;
		readonly product_spec?: string | null | undefined;
		readonly product_category?: string | null | undefined;
		readonly product_brand?: string | null | undefined;
		readonly unit: string;
		readonly quantity: string;
		readonly unit_price: string;
		readonly tax_rate?: string | null | undefined;
		readonly shipped_quantity?: string | null | undefined;
		readonly net: string;
		readonly tax: string;
		readonly total: string;
		readonly packaging?: { readonly name: string } | null | undefined;
		readonly group?: {
			readonly estimated_delivery_date?: PlainDate | null | undefined;
			readonly arrived_on?: PlainDate | null | undefined;
		} | null;
		readonly purchase_order_no?: string | null | undefined;
		readonly purchase_order?: LedgerPurchaseOrderRef | null | undefined;
		readonly purchase_order_line?: LedgerPurchaseLineRef | null | undefined;
		readonly purchase_links?:
			| readonly {
					readonly id?: Id<'order_line_purchase_links'> | undefined;
					readonly external_po_no?: string | null | undefined;
					readonly allocated_qty?: string | null | undefined;
					readonly purchase_order?: LedgerPurchaseOrderRef | null | undefined;
					readonly purchase_order_line?: LedgerPurchaseLineRef | null | undefined;
			  }[]
			| null
			| undefined;
	}[];
	readonly transactions?: readonly (
		| {
				readonly id?: Id<'transactions'>;
				readonly kind: 'delivery';
				readonly reference?: string;
				readonly status: 'draft' | 'issued' | 'void';
				readonly issued_on: PlainDate | null;
				readonly total: string | null;
				readonly items: readonly InvoiceItemInput[] | null;
		  }
		| {
				readonly id?: Id<'transactions'>;
				readonly kind: 'invoice';
				readonly reference?: string;
				readonly status: 'draft' | 'issued' | 'void';
				readonly credit_note?: boolean | null;
				readonly debit_note?: boolean | null;
				readonly issued_on: PlainDate | null;
				readonly total: string | null;
				readonly items: readonly InvoiceItemInput[] | null;
		  }
	)[];
	readonly source_payments?: readonly InvoicePaymentInput[] | undefined;
};

export type SalesContractRow = {
	readonly $id: Id<'order_lines'>;
	readonly orderId: Id<'orders'>;
	readonly orderNumber: string;
	readonly orderedOn: PlainDate;
	readonly deliveryDate: PlainDate | null;
	readonly shippedOn: PlainDate | null;
	readonly arrivedOn: PlainDate | null;
	readonly orderStatus: DerivedContractStatus;
	// Product
	readonly commodity: string | null;
	readonly grade: string;
	readonly brand: string | null;
	readonly packaging: string | null;
	readonly unit: string;
	readonly qtyMt: string;
	// Customer & Sales terms
	readonly customer: string;
	readonly customerNature: 'related' | 'third_party' | null;
	readonly customerPoNo: string | null;
	readonly currency: string;
	readonly salesPriceRmb: string;
	readonly shippingMode: string | null;
	readonly paymentTerms: string | null;
	readonly salesNet: string;
	readonly salesTotal: string;
	readonly salesTotalRmb: string;
	// Sales Invoicing, Receipts, AR & Financing (payment sheet cols N–U)
	readonly invoiceNo: string | null;
	readonly invoiceDate: PlainDate | null;
	readonly invoicedNet: string | null;
	readonly receivableBalance: string | null;
	readonly receivedAmount: string | null;
	readonly receiptDate: PlainDate | null;
	readonly acceptanceDiscountFee: string | null;
	readonly collectionDays: number | null;
	readonly financingInterest: string | null;
	// Linked PO, Input Invoice, Taxes & AP (salecontract P–Z & payment V–AM)
	readonly inputInvoiceNo: string | null;
	readonly inputInvoiceDate: PlainDate | null;
	readonly taxPaidDate: PlainDate | null;
	readonly taxOrInputInvoiceDate: PlainDate | null;
	readonly estFxRate: string | null;
	readonly financeFxRate: string | null;
	readonly poCurrency: string | null;
	readonly poExTaxUnitPrice: string | null;
	readonly estTaxInclPriceRmbMt: string | null;
	readonly poTerms: string | null;
	readonly poTotalRmb: string | null;
	readonly supplier: string | null;
	readonly poNo: string | null;
	readonly poContractNo: string | null;
	readonly poDate: PlainDate | null;
	readonly poPayableDiff: string | null;
	readonly poPaidAmount: string | null;
	readonly poPaidDate: PlainDate | null;
	readonly importPaidDate: PlainDate | null;
	readonly poExTaxValue: string | null;
	readonly customsDuty: string | null;
	readonly inputVat: string | null;
	// Costs, Profit & Owners
	readonly costCurrency: string | null;
	readonly systemDutyInclUnitPrice: string | null;
	readonly landedCostTotal: string | null;
	readonly logisticsFee: string | null;
	readonly otherFreight: string | null;
	readonly estGrossProfit: string | null;
	readonly estGrossProfitPerMt: string | null;
	readonly financeGrossProfit: string | null;
	readonly commission: string | null;
	readonly commissionCurrency: string | null;
	readonly salesPic: string;
	readonly logPic: string | null;
};

export type SalesContractCurrencyTotals = {
	readonly currency: string;
	readonly orderCount: number;
	readonly lineCount: number;
	readonly salesTotal: string;
	readonly salesNet: string;
	readonly receivedTotal: string;
	readonly receivableTotal: string;
	readonly landedCost: string | null;
	readonly estGrossProfit: string | null;
	readonly financeGrossProfit: string | null;
};

export type SalesContractLedger = {
	readonly rows: readonly SalesContractRow[];
	readonly totals: readonly SalesContractCurrencyTotals[];
};

const HUNDRED = parseDecimalUnsafe('100');
const DAYS_IN_YEAR = parseDecimalUnsafe('365');
const ONE = parseDecimalUnsafe('1');

/**
 * Allocates an order-level amount across lines proportionally by weight with exact penny conservation:
 * the last line takes the remainder so `sum(shares) === total` exactly.
 */
function allocateOrderShares(
	total: ScaledDecimal | null,
	weights: readonly ScaledDecimal[],
	digits: number
): readonly (ScaledDecimal | null)[] {
	if (total === null || weights.length === 0) return weights.map(() => null);
	if (weights.length === 1) return [total];
	const totalWeight = weights.reduce((acc, w) => addDecimal(acc, w), DECIMAL_ZERO);
	const useEqual = cmpDecimal(totalWeight, DECIMAL_ZERO) <= 0;
	const denom = useEqual ? parseDecimalUnsafe(String(weights.length)) : totalWeight;
	let allocated: ScaledDecimal = DECIMAL_ZERO;
	return weights.map((w, idx) => {
		if (idx === weights.length - 1) return subDecimal(total, allocated);
		const share =
			divDecimal(mulDecimal(total, useEqual ? ONE : w), denom, digits, 'half-from-zero') ??
			DECIMAL_ZERO;
		allocated = addDecimal(allocated, share);
		return share;
	});
}

/**
 * Builds the unified 1-1 order-item Contract & Settlement Ledger (`1 row = 1 sales order line`)
 * covering all 33 columns of `salecontract` (A:AG) and all 48 columns of `payment` (A:AV)
 * strictly over synced Fuselage models with penny-conserved allocation and zero credit-note double-deduction.
 */
export function buildSalesContractLedger(args: {
	readonly orders: readonly SalesContractOrderInput[];
	readonly payments?: readonly InvoicePaymentInput[] | undefined;
	readonly costLines: readonly InvoiceCostLineInput[];
	readonly purchaseDuties: readonly InvoicePurchaseDutyInput[];
	readonly commissionLines?: readonly InvoiceCommissionLineInput[] | undefined;
	readonly financingInterestRatePct?: string | null | undefined;
	readonly status: SalesContractStatusFilter;
}): SalesContractLedger {
	const payments = args.payments ?? [];
	const ratePctDec = dec(args.financingInterestRatePct ?? '12.00');

	const paymentsByInvoice = new Map<Id<'transactions'>, InvoicePaymentInput[]>();
	const paymentsByOrder = new Map<Id<'orders'>, InvoicePaymentInput[]>();
	const seenPayments = new Set<string>();
	const collectPayment = (p: InvoicePaymentInput, fallbackOrderId?: Id<'orders'>) => {
		if (!p.active) return;
		const orderId = p.order ?? fallbackOrderId ?? null;
		const key = `${p.invoice ?? ''}|${orderId ?? ''}|${p.kind}|${p.reference ?? ''}|${p.offset_against ?? ''}|${p.settled_on}|${p.amount}`;
		if (seenPayments.has(key)) return;
		seenPayments.add(key);
		if (p.invoice !== null) {
			const list = paymentsByInvoice.get(p.invoice) ?? [];
			list.push(p);
			paymentsByInvoice.set(p.invoice, list);
		}
		if (orderId) {
			const list = paymentsByOrder.get(orderId) ?? [];
			list.push(p);
			paymentsByOrder.set(orderId, list);
		}
	};
	for (const p of payments) collectPayment(p);
	for (const order of args.orders) {
		for (const p of order.source_payments ?? []) collectPayment(p, order.id);
		for (const l of order.lines) {
			for (const p of l.purchase_order?.source_payments ?? []) {
				collectPayment(p, l.purchase_order?.id);
			}
			for (const link of l.purchase_links ?? []) {
				for (const p of link.purchase_order?.source_payments ?? []) {
					collectPayment(p, link.purchase_order?.id);
				}
			}
		}
	}

	const dutyByPo = new Map<string, InvoicePurchaseDutyInput[]>();
	for (const d of args.purchaseDuties) {
		const key = d.poNumber.trim();
		if (!key) continue;
		const list = dutyByPo.get(key) ?? [];
		list.push(d);
		dutyByPo.set(key, list);
	}

	const costsByLine = new Map<
		string,
		{
			cost: ScaledDecimal;
			margin: ScaledDecimal;
			qtyMt: ScaledDecimal;
			currency: string | null;
			hasCost: boolean;
			hasMargin: boolean;
		}
	>();
	for (const c of args.costLines) {
		if (!c.order_line) continue;
		const curr = costsByLine.get(c.order_line) ?? {
			cost: DECIMAL_ZERO,
			margin: DECIMAL_ZERO,
			qtyMt: DECIMAL_ZERO,
			currency: c.cost_currency,
			hasCost: false,
			hasMargin: false
		};
		if (c.cost_currency && curr.currency === null) curr.currency = c.cost_currency;
		const cv = optDec(c.cost);
		if (cv !== null) {
			curr.cost = addDecimal(curr.cost, cv);
			curr.hasCost = true;
		}
		const mv = optDec(c.margin);
		if (mv !== null) {
			curr.margin = addDecimal(curr.margin, mv);
			curr.hasMargin = true;
		}
		const qMt = dec(qtyToDisplay(c.quantity, c.unit) ?? c.quantity);
		curr.qtyMt = addDecimal(curr.qtyMt, qMt);
		costsByLine.set(c.order_line, curr);
	}

	// Commission indexed by order (separating product-specific vs unattributed order-level commission)
	const commByOrderProduct = new Map<string, { amount: ScaledDecimal; currency: string }>();
	const commByOrderPool = new Map<Id<'orders'>, { amount: ScaledDecimal; currency: string }>();
	for (const cl of args.commissionLines ?? []) {
		if (
			cl.order === null ||
			cl.amount === null ||
			(cl.status !== 'earned' && cl.status !== 'adjustment')
		) {
			continue;
		}
		const amt = dec(cl.amount);
		if (cl.product) {
			const key = `${cl.order}:${cl.product}`;
			const prev = commByOrderProduct.get(key);
			if (!prev) commByOrderProduct.set(key, { amount: amt, currency: cl.currency });
			else if (prev.currency === cl.currency) prev.amount = addDecimal(prev.amount, amt);
		} else {
			const prev = commByOrderPool.get(cl.order);
			if (!prev) commByOrderPool.set(cl.order, { amount: amt, currency: cl.currency });
			else if (prev.currency === cl.currency) prev.amount = addDecimal(prev.amount, amt);
		}
	}

	const rows: SalesContractRow[] = [];
	for (const order of args.orders) {
		if (order.direction !== 'sales' || order.voided) continue;
		const orderStatus: DerivedContractStatus = !order.linked
			? 'local'
			: order.kingdee?.status === 'draft'
				? 'draft'
				: order.kingdee?.closed
					? 'closed'
					: 'issued';
		const digits = currencyDigits(order.currency);
		const shippingMode = order.trade
			? order.trade.kind === 'foreign' && order.trade.shipping_terms
				? `foreign:${order.trade.shipping_terms}`
				: order.trade.kind
			: null;

		const salesFx =
			order.currency === 'CNY'
				? ONE
				: order.kingdee?.exchange_rate && order.kingdee.exchange_rate.trim() !== ''
					? dec(order.kingdee.exchange_rate)
					: null;
		const validSalesFx = salesFx !== null && cmpDecimal(salesFx, DECIMAL_ZERO) > 0 ? salesFx : null;

		const orderTxs = order.transactions ?? [];
		const issuedDeliveries = orderTxs.flatMap((t) =>
			t.kind === 'delivery' && t.status === 'issued' ? [t] : []
		);
		const issuedInvoices = orderTxs.flatMap((t) =>
			t.kind === 'invoice' && t.status === 'issued' ? [t] : []
		);

		// Order-level line weights for penny-conserved allocation
		const lineTotals = order.lines.map((l) => dec(l.total));
		const lineQtyWeights = order.lines.map((l) =>
			dec(qtyToDisplay(l.quantity, l.unit) ?? l.quantity)
		);
		const logisticsShares = allocateOrderShares(optDec(order.logistics_fee), lineQtyWeights, 2);
		const otherFreightShares = allocateOrderShares(optDec(order.other_freight), lineQtyWeights, 2);
		const discountShares = allocateOrderShares(
			optDec(order.acceptance_discount_fee),
			lineTotals,
			2
		);
		const poolComm = commByOrderPool.get(order.id);
		const poolCommDigits = currencyDigits(poolComm?.currency ?? order.currency);
		const poolCommShares = allocateOrderShares(
			poolComm ? poolComm.amount : null,
			lineTotals,
			poolCommDigits
		);

		// Compute order-level invoice/credit-note/receipt figures per line without double-counting same-order CN offsets.
		const cnBudgetByRef = new Map<string, ScaledDecimal>();
		for (const inv of issuedInvoices) {
			const rawT = dec(inv.total);
			const isCn = inv.credit_note === true || cmpDecimal(rawT, DECIMAL_ZERO) < 0;
			if (isCn && inv.reference?.trim()) {
				const ref = inv.reference.trim();
				cnBudgetByRef.set(
					ref,
					addDecimal(cnBudgetByRef.get(ref) ?? DECIMAL_ZERO, absDecimal(rawT))
				);
			}
		}

		// Precompute exact per-invoice net cash received & external (non-same-order-CN) offsets
		const invSettlement = new Map<
			Id<'transactions'>,
			{
				cash: ScaledDecimal;
				extOffset: ScaledDecimal;
				receiptDate: PlainDate | null;
			}
		>();
		const localCnBudget = new Map(cnBudgetByRef);
		for (const inv of issuedInvoices) {
			if (!inv.id) continue;
			const invPays = paymentsByInvoice.get(inv.id) ?? [];
			let cash: ScaledDecimal = DECIMAL_ZERO;
			let extOffset: ScaledDecimal = DECIMAL_ZERO;
			let rDate: PlainDate | null = null;
			for (const p of invPays) {
				const amt = dec(p.amount);
				if (p.kind === 'offset') {
					const against = p.offset_against?.trim() ?? '';
					const budget = against ? (localCnBudget.get(against) ?? DECIMAL_ZERO) : DECIMAL_ZERO;
					if (cmpDecimal(budget, DECIMAL_ZERO) > 0 && cmpDecimal(amt, DECIMAL_ZERO) > 0) {
						const absorbed = cmpDecimal(amt, budget) <= 0 ? amt : budget;
						localCnBudget.set(against, subDecimal(budget, absorbed));
						extOffset = addDecimal(extOffset, subDecimal(amt, absorbed));
					} else {
						extOffset = addDecimal(extOffset, amt);
					}
				} else if (p.kind === 'refund') {
					cash = subDecimal(cash, absDecimal(amt));
				} else {
					cash = addDecimal(cash, amt);
					rDate = latestDate([rDate, p.received_on ?? p.settled_on]);
				}
			}
			invSettlement.set(inv.id, { cash, extOffset, receiptDate: rDate });
		}

		// Distribute each issued invoice (and its settlements) across the lines it bills (by exact items, else order line totals).
		const lineInvNos = order.lines.map(() => new Set<string>());
		const lineInvDate: (PlainDate | null)[] = order.lines.map(() => null);
		const lineRcptDate: (PlainDate | null)[] = order.lines.map(() => null);
		const lineInvoicedNet: ScaledDecimal[] = order.lines.map(() => DECIMAL_ZERO);
		const lineCashReceived: ScaledDecimal[] = order.lines.map(() => DECIMAL_ZERO);
		const lineExtOffsets: ScaledDecimal[] = order.lines.map(() => DECIMAL_ZERO);
		const lineHasInvoice: boolean[] = order.lines.map(() => false);

		const lineIndexById = new Map<string, number>(order.lines.map((l, idx) => [String(l.id), idx]));

		for (const inv of issuedInvoices) {
			const rawT = dec(inv.total);
			const isCn = inv.credit_note === true || cmpDecimal(rawT, DECIMAL_ZERO) < 0;
			const signedTotal = isCn && cmpDecimal(rawT, DECIMAL_ZERO) > 0 ? negDecimal(rawT) : rawT;
			const settled = inv.id ? invSettlement.get(inv.id) : undefined;
			const invItems = inv.items ?? [];

			// Match billed line indices via `items[].order_line_id`
			const weightByIdx = new Map<number, ScaledDecimal>();
			for (const item of invItems) {
				const idx = lineIndexById.get(item.order_line_id);
				if (idx === undefined) continue;
				const w = optDec(item.net_amount)
					? absDecimal(dec(item.net_amount))
					: absDecimal(dec(item.quantity));
				weightByIdx.set(idx, addDecimal(weightByIdx.get(idx) ?? DECIMAL_ZERO, w));
			}

			const targetIndices =
				weightByIdx.size > 0 ? [...weightByIdx.keys()] : order.lines.map((_, i) => i);
			const targetWeights =
				weightByIdx.size > 0
					? targetIndices.map((i) => weightByIdx.get(i) ?? DECIMAL_ZERO)
					: lineTotals;

			const invShares = allocateOrderShares(signedTotal, targetWeights, digits);
			const cashShares = allocateOrderShares(
				settled ? settled.cash : DECIMAL_ZERO,
				targetWeights,
				digits
			);
			const offShares = allocateOrderShares(
				settled ? settled.extOffset : DECIMAL_ZERO,
				targetWeights,
				digits
			);

			for (let pos = 0; pos < targetIndices.length; pos++) {
				const idx = targetIndices[pos];
				if (idx === undefined) continue;
				lineHasInvoice[idx] = true;
				if (inv.reference?.trim()) lineInvNos[idx]?.add(inv.reference.trim());
				if (!isCn && inv.issued_on) {
					lineInvDate[idx] = latestDate([lineInvDate[idx] ?? null, inv.issued_on]);
				} else if (inv.issued_on && lineInvDate[idx] === null) {
					lineInvDate[idx] = inv.issued_on;
				}
				if (settled?.receiptDate) {
					lineRcptDate[idx] = latestDate([lineRcptDate[idx] ?? null, settled.receiptDate]);
				}
				lineInvoicedNet[idx] = addDecimal(
					lineInvoicedNet[idx] ?? DECIMAL_ZERO,
					invShares[pos] ?? DECIMAL_ZERO
				);
				lineCashReceived[idx] = addDecimal(
					lineCashReceived[idx] ?? DECIMAL_ZERO,
					cashShares[pos] ?? DECIMAL_ZERO
				);
				lineExtOffsets[idx] = addDecimal(
					lineExtOffsets[idx] ?? DECIMAL_ZERO,
					offShares[pos] ?? DECIMAL_ZERO
				);
			}
		}

		// Match product-level commissions per line (deduped across duplicate product lines via weight)
		const lineCountByProduct = new Map<string, number[]>();
		for (let idx = 0; idx < order.lines.length; idx++) {
			const l = order.lines[idx];
			if (!l) continue;
			const key = l.product_name.trim();
			const list = lineCountByProduct.get(key) ?? [];
			list.push(idx);
			lineCountByProduct.set(key, list);
		}
		const productCommShares: (ScaledDecimal | null)[] = order.lines.map(() => null);
		const productCommCurrencies: (string | null)[] = order.lines.map(() => null);
		for (const [prodKey, indices] of lineCountByProduct) {
			const prodComm = commByOrderProduct.get(`${order.id}:${prodKey}`);
			if (!prodComm) continue;
			const weights = indices.map((i) => lineTotals[i] ?? DECIMAL_ZERO);
			const shares = allocateOrderShares(
				prodComm.amount,
				weights,
				currencyDigits(prodComm.currency)
			);
			for (let pos = 0; pos < indices.length; pos++) {
				const idx = indices[pos];
				if (idx === undefined) continue;
				productCommShares[idx] = shares[pos] ?? null;
				productCommCurrencies[idx] = prodComm.currency;
			}
		}

		for (let idx = 0; idx < order.lines.length; idx++) {
			const line = order.lines[idx];
			if (!line) continue;

			const qtyDec = dec(line.quantity);
			const shippedDec = dec(line.shipped_quantity);
			const rawOpen = subDecimal(qtyDec, shippedDec);
			const openDec = cmpDecimal(rawOpen, DECIMAL_ZERO) > 0 ? rawOpen : DECIMAL_ZERO;
			const isShipped = cmpDecimal(openDec, DECIMAL_ZERO) <= 0 || orderStatus === 'closed';

			if (args.status === 'unaudited' && orderStatus !== 'draft' && orderStatus !== 'local')
				continue;
			if (
				args.status === 'open' &&
				(isShipped || orderStatus === 'draft' || orderStatus === 'local')
			)
				continue;
			if (args.status === 'shipped' && !isShipped) continue;

			// Delivery date for this exact order line (fallback order-level issued delivery)
			const lineDeliveries = issuedDeliveries.filter((d) =>
				(d.items ?? []).some((item) => item.order_line_id === String(line.id))
			);
			const shippedOn = latestDate(
				(lineDeliveries.length > 0 ? lineDeliveries : issuedDeliveries).map((d) => d.issued_on)
			);
			const arrivedOn = line.group?.arrived_on ?? null;
			const deliveryDate =
				line.group?.estimated_delivery_date ?? order.estimated_delivery_date ?? null;

			const qtyMtStr = qtyToDisplay(line.quantity, line.unit) ?? line.quantity;
			const qtyMtDec = dec(qtyMtStr);
			const salesNetDec = dec(line.net);
			const salesTotalDec = dec(line.total);

			// Sales unit price in RMB/MT (`Price(RMB)`, tax-inclusive post-discount so Qty(MT) * Price(RMB) = Total)
			const shownSalesPrice = dec(shownPrice(line.unit_price, line.unit, order.currency));
			const salesTotalRmbDec =
				validSalesFx !== null ? mulDecimal(salesTotalDec, validSalesFx) : salesTotalDec;
			const salesPriceRmbDec =
				cmpDecimal(qtyMtDec, DECIMAL_ZERO) > 0
					? (divDecimal(salesTotalRmbDec, qtyMtDec, 2, 'half-from-zero') ??
						(validSalesFx !== null ? mulDecimal(shownSalesPrice, validSalesFx) : shownSalesPrice))
					: validSalesFx !== null
						? mulDecimal(shownSalesPrice, validSalesFx)
						: shownSalesPrice;

			// Linked PO(s) & purchase listing (`source_purchase_orders`) lookup
			const linked = resolvePurchaseLinkInfo(line);
			const poNumbers =
				linked.links.length > 0
					? [...new Set(linked.links.map((item) => item.poNumber))]
					: linked.poNumber
						? [linked.poNumber]
						: [];
			const sourcePos = [
				...(line.purchase_links ?? []).flatMap((entry) =>
					entry.purchase_order ? [entry.purchase_order] : []
				),
				...(line.purchase_order ? [line.purchase_order] : [])
			];
			const firstPo = sourcePos[0] ?? null;
			const firstPoLine =
				(line.purchase_links ?? []).find((entry) => entry.purchase_order_line)
					?.purchase_order_line ??
				line.purchase_order_line ??
				firstPo?.lines?.find((l) => l.product === line.product) ??
				null;

			// Aggregate purchase listing entries across linked PO(s), matching product_spec when multi-item PO
			const matchedListingEntries: InvoicePurchaseDutyInput[] = [];
			for (const poNo of poNumbers) {
				const allForPo = dutyByPo.get(poNo) ?? [];
				if (allForPo.length === 0) continue;
				const spec = line.product_spec?.trim();
				const bySpec = spec ? allForPo.filter((e) => e.productSpec?.trim() === spec) : [];
				matchedListingEntries.push(...(bySpec.length > 0 ? bySpec : allForPo));
			}
			const firstListing = matchedListingEntries[0] ?? null;

			const inputInvNos = new Set<string>();
			let inputInvDate: PlainDate | null = null;
			let taxPaidDate: PlainDate | null = null;
			let dutySum: ScaledDecimal | null = null;
			let vatSum: ScaledDecimal | null = null;
			let poNetSum: ScaledDecimal | null = null;
			let poInvAmtSum: ScaledDecimal | null = null;
			let poPaidSum: ScaledDecimal | null = null;
			let poPaidDate: PlainDate | null = null;
			let listingFx: string | null = null;
			let listingAmountBaseSum: ScaledDecimal | null = null;

			for (const entry of matchedListingEntries) {
				if (entry.invoiceNumbers) {
					for (const part of entry.invoiceNumbers.split(',')) {
						const cleaned = part.trim();
						if (cleaned) inputInvNos.add(cleaned);
					}
				}
				if (entry.invoicedOn) inputInvDate = latestDate([inputInvDate, entry.invoicedOn]);
				if (entry.taxPaidOn) taxPaidDate = latestDate([taxPaidDate, entry.taxPaidOn]);
				const dv = optDec(entry.duty);
				if (dv !== null) dutySum = addDecimal(dutySum ?? DECIMAL_ZERO, dv);
				const vv = optDec(entry.importVat);
				if (vv !== null) vatSum = addDecimal(vatSum ?? DECIMAL_ZERO, vv);
				const nv = optDec(entry.netAmount);
				if (nv !== null) poNetSum = addDecimal(poNetSum ?? DECIMAL_ZERO, nv);
				const iv = optDec(entry.invoiceAmount);
				if (iv !== null) poInvAmtSum = addDecimal(poInvAmtSum ?? DECIMAL_ZERO, iv);
				const pv = optDec(entry.paidAmount);
				if (pv !== null) poPaidSum = addDecimal(poPaidSum ?? DECIMAL_ZERO, pv);
				if (entry.paidOn) poPaidDate = latestDate([poPaidDate, entry.paidOn]);
				if (entry.exchangeRate && listingFx === null) listingFx = entry.exchangeRate;
				const ab = optDec(entry.amountBase);
				if (ab !== null)
					listingAmountBaseSum = addDecimal(listingAmountBaseSum ?? DECIMAL_ZERO, ab);
			}

			// Fallback PO invoices & payments from mirrored `purchase_order.transactions` + `source_payments`
			if (firstPo) {
				const poTxs = (firstPo.transactions ?? []).filter(
					(t) => t.kind === 'invoice' && t.status === 'issued'
				);
				if (inputInvNos.size === 0) {
					for (const t of poTxs) {
						if (t.reference?.trim()) inputInvNos.add(t.reference.trim());
					}
				}
				if (inputInvDate === null) {
					inputInvDate = latestDate(poTxs.map((t) => t.issued_on));
				}
				if (poInvAmtSum === null && poTxs.length > 0) {
					poInvAmtSum = poTxs.reduce((acc, t) => addDecimal(acc, dec(t.total)), DECIMAL_ZERO);
				}
				if (poPaidSum === null) {
					const poPays = paymentsByOrder.get(firstPo.id) ?? [];
					let paid: ScaledDecimal = DECIMAL_ZERO;
					let anyPaid = false;
					for (const p of poPays) {
						if (p.kind === 'offset') continue;
						anyPaid = true;
						const amt = dec(p.amount);
						paid = p.kind === 'refund' ? subDecimal(paid, absDecimal(amt)) : addDecimal(paid, amt);
						poPaidDate = latestDate([poPaidDate, p.received_on ?? p.settled_on]);
					}
					if (anyPaid) poPaidSum = paid;
				}
			}

			const poCurrency = linked.poCurrency ?? firstPo?.currency ?? firstListing?.currency ?? null;
			const financeFxRate =
				listingFx?.trim() ||
				firstPo?.kingdee?.exchange_rate?.trim() ||
				(poCurrency === 'CNY' ? '1' : null);
			const estFxRate = firstPo?.estimated_fx_rate?.trim() || financeFxRate;
			const estFxDec = estFxRate ? optDec(estFxRate) : null;
			const validEstFx =
				estFxDec !== null && cmpDecimal(estFxDec, DECIMAL_ZERO) > 0 ? estFxDec : null;

			// PO ex-tax unit price per MT (`USD/RMB（不含税价格）`) & Logistics tax-incl RMB/MT price
			const salesVatFactor = line.tax_rate
				? addDecimal(
						ONE,
						divDecimal(dec(line.tax_rate), HUNDRED, 8, 'half-from-zero') ?? DECIMAL_ZERO
					)
				: ONE;
			const poLineUnit = firstPoLine?.unit ?? firstListing?.unit ?? line.unit;
			const poLineQtyMt = firstPoLine?.quantity
				? optDec(qtyToDisplay(firstPoLine.quantity, poLineUnit) ?? firstPoLine.quantity)
				: firstListing?.quantity
					? optDec(qtyToDisplay(firstListing.quantity, poLineUnit) ?? firstListing.quantity)
					: null;
			const validPoQtyMt =
				poLineQtyMt !== null && cmpDecimal(poLineQtyMt, DECIMAL_ZERO) > 0 ? poLineQtyMt : null;

			let poExTaxPerMtDec: ScaledDecimal | null = null;
			let estTaxInclPerMtDec: ScaledDecimal | null = null;

			if (firstPoLine) {
				const poUnitStored = optDec(firstPoLine.unit_price);
				const poTaxRateDec = firstPoLine.tax_rate ? dec(firstPoLine.tax_rate) : DECIMAL_ZERO;
				const poTaxFactor = addDecimal(
					ONE,
					divDecimal(poTaxRateDec, HUNDRED, 8, 'half-from-zero') ?? DECIMAL_ZERO
				);
				const poTaxInclusive = firstPo?.tax_inclusive ?? false;

				if (firstPoLine.net && validPoQtyMt !== null) {
					poExTaxPerMtDec =
						divDecimal(dec(firstPoLine.net), validPoQtyMt, 4, 'half-from-zero') ?? null;
				} else if (poUnitStored !== null) {
					const exStored =
						poTaxInclusive && cmpDecimal(poTaxFactor, DECIMAL_ZERO) > 0
							? (divDecimal(poUnitStored, poTaxFactor, 8, 'half-from-zero') ?? poUnitStored)
							: poUnitStored;
					poExTaxPerMtDec = dec(
						shownPrice(formatDecimalFixed(exStored, 8), poLineUnit, poCurrency ?? 'CNY')
					);
				}

				if (poCurrency === 'CNY') {
					if (firstPoLine.total && validPoQtyMt !== null) {
						estTaxInclPerMtDec =
							divDecimal(dec(firstPoLine.total), validPoQtyMt, 2, 'half-from-zero') ?? null;
					} else if (poExTaxPerMtDec !== null) {
						estTaxInclPerMtDec = mulDecimal(poExTaxPerMtDec, poTaxFactor);
					}
				} else if (poExTaxPerMtDec !== null && validEstFx !== null) {
					const baseRmbPerMt = mulDecimal(poExTaxPerMtDec, validEstFx);
					if (cmpDecimal(poTaxRateDec, DECIMAL_ZERO) > 0) {
						estTaxInclPerMtDec = mulDecimal(baseRmbPerMt, poTaxFactor);
					} else if ((dutySum !== null || vatSum !== null) && validPoQtyMt !== null) {
						const taxPerMt =
							divDecimal(
								addDecimal(dutySum ?? DECIMAL_ZERO, vatSum ?? DECIMAL_ZERO),
								validPoQtyMt,
								4,
								'half-from-zero'
							) ?? DECIMAL_ZERO;
						estTaxInclPerMtDec = addDecimal(baseRmbPerMt, taxPerMt);
					} else {
						estTaxInclPerMtDec = mulDecimal(baseRmbPerMt, salesVatFactor);
					}
				}
			} else if (firstListing?.unitPrice) {
				// `purchase-listing.ts` `unit_price` reads `POOrderEntry.FTaxPrice` (tax-inclusive for domestic CNY, ex-tax for foreign FCess=0).
				const shownListingPrice = dec(
					shownPrice(firstListing.unitPrice, poLineUnit, poCurrency ?? 'CNY')
				);
				if (poCurrency === 'CNY') {
					estTaxInclPerMtDec = shownListingPrice;
					poExTaxPerMtDec =
						poNetSum !== null && validPoQtyMt !== null
							? (divDecimal(poNetSum, validPoQtyMt, 4, 'half-from-zero') ?? shownListingPrice)
							: (divDecimal(shownListingPrice, salesVatFactor, 4, 'half-from-zero') ??
								shownListingPrice);
				} else {
					poExTaxPerMtDec = shownListingPrice;
					if (validEstFx !== null) {
						const baseRmbPerMt = mulDecimal(shownListingPrice, validEstFx);
						if ((dutySum !== null || vatSum !== null) && validPoQtyMt !== null) {
							const taxPerMt =
								divDecimal(
									addDecimal(dutySum ?? DECIMAL_ZERO, vatSum ?? DECIMAL_ZERO),
									validPoQtyMt,
									4,
									'half-from-zero'
								) ?? DECIMAL_ZERO;
							estTaxInclPerMtDec = addDecimal(baseRmbPerMt, taxPerMt);
						} else {
							estTaxInclPerMtDec = mulDecimal(baseRmbPerMt, salesVatFactor);
						}
					}
				}
			}

			const poExTaxUnitPrice =
				poExTaxPerMtDec !== null ? formatDecimalFixed(poExTaxPerMtDec, 2) : null;
			const estTaxInclPriceRmbMt =
				estTaxInclPerMtDec !== null ? formatDecimalFixed(estTaxInclPerMtDec, 2) : null;

			// Estimated PO Total (RMB) for this SO line's quantity
			let poTotalRmbDec: ScaledDecimal | null = null;
			if (estTaxInclPerMtDec !== null && cmpDecimal(qtyMtDec, DECIMAL_ZERO) > 0) {
				poTotalRmbDec = mulDecimal(estTaxInclPerMtDec, qtyMtDec);
			} else if (listingAmountBaseSum !== null) {
				poTotalRmbDec = listingAmountBaseSum;
			}

			// PO payable difference (`付款差 = invoiced - paid`)
			const poPayableDiffDec =
				poInvAmtSum !== null ? subDecimal(poInvAmtSum, poPaidSum ?? DECIMAL_ZERO) : null;
			const poExTaxValueDec = poNetSum ?? (firstPoLine?.net ? optDec(firstPoLine.net) : null);
			const importPaidDate = poCurrency !== null && poCurrency !== 'CNY' ? poPaidDate : null;

			// Actual Kingdee landed unit cost per MT (`系统填制含关税单价`) & Finance gross profit (`毛利润（财务）`)
			const lineCost = costsByLine.get(String(line.id));
			const costCurrency = lineCost?.currency ?? null;
			const costDigits = currencyDigits(costCurrency ?? order.currency);
			let systemDutyInclUnitPrice: string | null = null;
			if (lineCost?.hasCost) {
				const denomMt = cmpDecimal(lineCost.qtyMt, DECIMAL_ZERO) > 0 ? lineCost.qtyMt : qtyMtDec;
				if (cmpDecimal(denomMt, DECIMAL_ZERO) > 0) {
					const unitCost = divDecimal(lineCost.cost, denomMt, 2, 'half-from-zero');
					if (unitCost !== undefined) systemDutyInclUnitPrice = formatDecimalFixed(unitCost, 2);
				}
			}

			// Line-allocated fees, logistics profit & profit/MT
			const lineLogisticsDec = logisticsShares[idx] ?? null;
			const lineOtherFreightDec = otherFreightShares[idx] ?? null;
			const lineDiscountDec = discountShares[idx] ?? null;

			const estGrossProfitDec =
				poTotalRmbDec !== null
					? subDecimal(
							subDecimal(
								subDecimal(salesTotalRmbDec, poTotalRmbDec),
								lineLogisticsDec ?? DECIMAL_ZERO
							),
							lineOtherFreightDec ?? DECIMAL_ZERO
						)
					: null;
			const estGrossProfitPerMtDec =
				estGrossProfitDec !== null && cmpDecimal(qtyMtDec, DECIMAL_ZERO) > 0
					? (divDecimal(estGrossProfitDec, qtyMtDec, 2, 'half-from-zero') ?? null)
					: null;

			// Sales invoicing, receipts, AR, collection cycle & financing interest
			const hasInv = lineHasInvoice[idx] === true;
			const invNetDec = hasInv ? (lineInvoicedNet[idx] ?? DECIMAL_ZERO) : null;
			const rcptDec = hasInv ? (lineCashReceived[idx] ?? DECIMAL_ZERO) : null;
			const extOffDec = hasInv ? (lineExtOffsets[idx] ?? DECIMAL_ZERO) : DECIMAL_ZERO;
			const arOpenRaw =
				invNetDec !== null && rcptDec !== null
					? subDecimal(invNetDec, addDecimal(rcptDec, extOffDec))
					: null;
			const arOpenDec =
				arOpenRaw !== null
					? cmpDecimal(arOpenRaw, DECIMAL_ZERO) < 0
						? DECIMAL_ZERO
						: arOpenRaw
					: null;
			const invDate = lineInvDate[idx] ?? null;
			const rcptDate = lineRcptDate[idx] ?? null;
			const collectionDays =
				invDate !== null && rcptDate !== null
					? Math.max(0, PlainDate.diffDays(rcptDate, invDate))
					: null;
			const financingInterestDec =
				rcptDec !== null && collectionDays !== null
					? collectionDays === 0 ||
						cmpDecimal(ratePctDec, DECIMAL_ZERO) <= 0 ||
						cmpDecimal(rcptDec, DECIMAL_ZERO) <= 0
						? DECIMAL_ZERO
						: (divDecimal(
								mulDecimal(
									mulDecimal(rcptDec, ratePctDec),
									parseDecimalUnsafe(String(collectionDays))
								),
								mulDecimal(HUNDRED, DAYS_IN_YEAR),
								digits,
								'half-from-zero'
							) ?? DECIMAL_ZERO)
					: null;

			// Commission: product-specific + order-level pool
			const prodComm = productCommShares[idx] ?? null;
			const poolC = poolCommShares[idx] ?? null;
			const commCurrency = productCommCurrencies[idx] ?? poolComm?.currency ?? null;
			const commDec =
				prodComm !== null && poolC !== null ? addDecimal(prodComm, poolC) : (prodComm ?? poolC);
			const commDigits = currencyDigits(commCurrency ?? order.currency);

			const invNoStr =
				(lineInvNos[idx]?.size ?? 0) > 0
					? [...(lineInvNos[idx] ?? [])].sort(compareAscii).join(', ')
					: null;
			const inputInvNoStr =
				inputInvNos.size > 0 ? [...inputInvNos].sort(compareAscii).join(', ') : null;

			rows.push({
				$id: line.id,
				orderId: order.id,
				orderNumber: order.number,
				orderedOn: order.ordered_on,
				deliveryDate,
				shippedOn,
				arrivedOn,
				orderStatus,
				commodity: line.product_category ?? null,
				grade: line.product_spec?.trim() || line.product_name,
				brand: line.product_brand ?? null,
				packaging: line.packaging?.name ?? null,
				unit: line.unit,
				qtyMt: formatDecimalFixed(qtyMtDec, 3),
				customer: order.party?.name ?? '—',
				customerNature: order.party
					? order.party.related_party
						? 'related'
						: 'third_party'
					: null,
				customerPoNo: order.party_order_no ?? null,
				currency: order.currency,
				salesPriceRmb: formatDecimalFixed(salesPriceRmbDec, 2),
				shippingMode,
				paymentTerms: order.payment_terms?.name ?? null,
				salesNet: formatDecimalFixed(salesNetDec, digits),
				salesTotal: formatDecimalFixed(salesTotalDec, digits),
				salesTotalRmb: formatDecimalFixed(salesTotalRmbDec, 2),
				invoiceNo: invNoStr,
				invoiceDate: invDate,
				invoicedNet: invNetDec !== null ? formatDecimalFixed(invNetDec, digits) : null,
				receivableBalance: arOpenDec !== null ? formatDecimalFixed(arOpenDec, digits) : null,
				receivedAmount: rcptDec !== null ? formatDecimalFixed(rcptDec, digits) : null,
				receiptDate: rcptDate,
				acceptanceDiscountFee:
					lineDiscountDec !== null ? formatDecimalFixed(lineDiscountDec, 2) : null,
				collectionDays,
				financingInterest:
					financingInterestDec !== null ? formatDecimalFixed(financingInterestDec, digits) : null,
				inputInvoiceNo: inputInvNoStr,
				inputInvoiceDate: inputInvDate,
				taxPaidDate,
				taxOrInputInvoiceDate: taxPaidDate ?? inputInvDate,
				estFxRate,
				financeFxRate,
				poCurrency,
				poExTaxUnitPrice,
				estTaxInclPriceRmbMt,
				poTerms: firstPo?.payment_terms?.name ?? firstListing?.settlement ?? null,
				poTotalRmb: poTotalRmbDec !== null ? formatDecimalFixed(poTotalRmbDec, 2) : null,
				supplier: firstPo?.party_name ?? firstListing?.supplierName ?? null,
				poNo: poNumbers.length > 0 ? poNumbers.join(', ') : null,
				poContractNo: firstPo?.party_order_no ?? null,
				poDate: linked.poDate ?? firstPo?.ordered_on ?? firstListing?.orderedOn ?? null,
				poPayableDiff: poPayableDiffDec !== null ? formatDecimalFixed(poPayableDiffDec, 2) : null,
				poPaidAmount: poPaidSum !== null ? formatDecimalFixed(poPaidSum, 2) : null,
				poPaidDate,
				importPaidDate,
				poExTaxValue: poExTaxValueDec !== null ? formatDecimalFixed(poExTaxValueDec, 2) : null,
				customsDuty: dutySum !== null ? formatDecimalFixed(dutySum, 2) : null,
				inputVat: vatSum !== null ? formatDecimalFixed(vatSum, 2) : null,
				costCurrency,
				systemDutyInclUnitPrice,
				landedCostTotal: lineCost?.hasCost ? formatDecimalFixed(lineCost.cost, costDigits) : null,
				logisticsFee: lineLogisticsDec !== null ? formatDecimalFixed(lineLogisticsDec, 2) : null,
				otherFreight:
					lineOtherFreightDec !== null ? formatDecimalFixed(lineOtherFreightDec, 2) : null,
				estGrossProfit:
					estGrossProfitDec !== null ? formatDecimalFixed(estGrossProfitDec, 2) : null,
				estGrossProfitPerMt:
					estGrossProfitPerMtDec !== null ? formatDecimalFixed(estGrossProfitPerMtDec, 2) : null,
				financeGrossProfit: lineCost?.hasMargin
					? formatDecimalFixed(lineCost.margin, costDigits)
					: null,
				commission: commDec !== null ? formatDecimalFixed(commDec, commDigits) : null,
				commissionCurrency: commCurrency,
				salesPic: order.owner_name ?? '—',
				logPic: order.logistics_handler?.name ?? null
			});
		}
	}

	rows.sort(
		(a, b) =>
			compareAscii(b.orderedOn, a.orderedOn) ||
			compareAscii(b.orderNumber, a.orderNumber) ||
			compareAscii(a.grade, b.grade)
	);

	const byCurrency = new Map<
		string,
		{
			orders: Set<Id<'orders'>>;
			lineCount: number;
			salesTotal: ScaledDecimal;
			salesNet: ScaledDecimal;
			receivedTotal: ScaledDecimal;
			receivableTotal: ScaledDecimal;
			landedCost: ScaledDecimal | null;
			estGrossProfit: ScaledDecimal | null;
			financeGrossProfit: ScaledDecimal | null;
		}
	>();
	for (const row of rows) {
		const agg = byCurrency.get(row.currency) ?? {
			orders: new Set<Id<'orders'>>(),
			lineCount: 0,
			salesTotal: DECIMAL_ZERO,
			salesNet: DECIMAL_ZERO,
			receivedTotal: DECIMAL_ZERO,
			receivableTotal: DECIMAL_ZERO,
			landedCost: null,
			estGrossProfit: null,
			financeGrossProfit: null
		};
		agg.orders.add(row.orderId);
		agg.lineCount += 1;
		agg.salesTotal = addDecimal(agg.salesTotal, dec(row.salesTotal));
		agg.salesNet = addDecimal(agg.salesNet, dec(row.salesNet));
		if (row.receivedAmount !== null) {
			agg.receivedTotal = addDecimal(agg.receivedTotal, dec(row.receivedAmount));
		}
		if (row.receivableBalance !== null) {
			agg.receivableTotal = addDecimal(agg.receivableTotal, dec(row.receivableBalance));
		}
		if (
			row.landedCostTotal !== null &&
			(row.costCurrency === null || row.costCurrency === row.currency)
		) {
			agg.landedCost = addDecimal(agg.landedCost ?? DECIMAL_ZERO, dec(row.landedCostTotal));
		}
		if (row.estGrossProfit !== null && row.currency === 'CNY') {
			agg.estGrossProfit = addDecimal(agg.estGrossProfit ?? DECIMAL_ZERO, dec(row.estGrossProfit));
		}
		if (
			row.financeGrossProfit !== null &&
			(row.costCurrency === null || row.costCurrency === row.currency)
		) {
			agg.financeGrossProfit = addDecimal(
				agg.financeGrossProfit ?? DECIMAL_ZERO,
				dec(row.financeGrossProfit)
			);
		}
		byCurrency.set(row.currency, agg);
	}

	const totals = [...byCurrency]
		.sort(([a], [b]) => compareAscii(a, b))
		.map(([currency, agg]): SalesContractCurrencyTotals => {
			const digits = currencyDigits(currency);
			return {
				currency,
				orderCount: agg.orders.size,
				lineCount: agg.lineCount,
				salesTotal: formatDecimalFixed(agg.salesTotal, digits),
				salesNet: formatDecimalFixed(agg.salesNet, digits),
				receivedTotal: formatDecimalFixed(agg.receivedTotal, digits),
				receivableTotal: formatDecimalFixed(agg.receivableTotal, digits),
				landedCost: agg.landedCost !== null ? formatDecimalFixed(agg.landedCost, digits) : null,
				estGrossProfit:
					agg.estGrossProfit !== null ? formatDecimalFixed(agg.estGrossProfit, 2) : null,
				financeGrossProfit:
					agg.financeGrossProfit !== null
						? formatDecimalFixed(agg.financeGrossProfit, digits)
						: null
			};
		});

	return { rows, totals };
}
