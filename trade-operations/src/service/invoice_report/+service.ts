// Pure zero-runtime-dep Finance Invoices & Settlement enrichment service (`1 row = 1 actual Kingdee invoice`).
// Supports policy-gated EPG contract/cost/PO/duty/freight/interest/commission/margin enrichment
// so Finance/Managers/Admin see full details in row expansion, Invoice Detail Sheet, and Excel export,
// while Procurement sees strictly clean invoice & payment columns with zero sales margin leakage.
import {
	DECIMAL_ZERO,
	PlainDate,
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
import { currencyDigits, qtyToDisplay } from '../quantities/+service.js';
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
	readonly reference?: string | null | undefined;
	readonly kind: 'receipt' | 'payment' | 'refund' | 'offset';
	readonly currency?: string | null | undefined;
	readonly amount: string;
	readonly settled_on: PlainDate;
	readonly received_on?: PlainDate | null | undefined;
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
	readonly duty: string | null;
	readonly importVat: string | null;
	readonly taxPaidOn?: PlainDate | null | undefined;
};

export type InvoiceCommissionLineInput = {
	readonly order: Id<'orders'> | null;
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
		const creditNote = tx.credit_note === true || cmpDecimal(rawTotal, DECIMAL_ZERO) < 0;
		const totalDec =
			creditNote && cmpDecimal(rawTotal, DECIMAL_ZERO) > 0 ? negDecimal(rawTotal) : rawTotal;
		const originalInvoice = tx.original_invoice?.trim() ? tx.original_invoice.trim() : null;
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

// ── EPG Sales Contract Ledger (`salecontract`, 1 row = 1 sales order line) ──

export type SalesContractStatusFilter = 'all' | 'open' | 'shipped' | 'unaudited';
export type DerivedContractStatus = 'local' | 'draft' | 'issued' | 'closed';

export type SalesContractOrderInput = Omit<InvoiceOrderEnrichmentInput, 'lines'> & {
	readonly direction: 'sales' | 'purchasing';
	readonly linked: boolean;
	readonly voided: boolean;
	readonly ordered_on: PlainDate;
	readonly estimated_delivery_date?: PlainDate | null | undefined;
	readonly currency: string;
	readonly owner_name?: string | null | undefined;
	readonly kingdee?: {
		readonly status: 'draft' | 'issued' | 'void';
		readonly closed: boolean;
	} | null;
	readonly lines: readonly (NonNullable<InvoiceOrderEnrichmentInput['lines']>[number] & {
		readonly product_name: string;
		readonly product_spec?: string | null | undefined;
		readonly unit: string;
		readonly quantity: string;
		readonly unit_price: string;
		readonly shipped_quantity?: string | null | undefined;
		readonly net: string;
		readonly tax: string;
		readonly total: string;
		readonly packaging?: { readonly name: string } | null | undefined;
		readonly group?: {
			readonly estimated_delivery_date?: PlainDate | null | undefined;
			readonly arrived_on?: PlainDate | null | undefined;
		} | null;
	})[];
};

export type SalesContractRow = {
	readonly $id: Id<'order_lines'>;
	readonly orderId: Id<'orders'>;
	readonly orderNumber: string;
	readonly orderedOn: PlainDate;
	readonly estimatedDeliveryDate: PlainDate | null;
	readonly orderStatus: DerivedContractStatus;
	readonly partyName: string;
	readonly customerNature: 'related' | 'third_party' | null;
	readonly customerPoNo: string | null;
	readonly ownerName: string;
	readonly paymentTerms: string | null;
	readonly shippingMode: string | null;
	readonly logPic: string | null;
	readonly productName: string;
	readonly productSpec: string | null;
	readonly packaging: string | null;
	readonly unit: string;
	readonly quantity: string;
	readonly shippedQuantity: string;
	readonly openQuantity: string;
	readonly currency: string;
	readonly unitPrice: string;
	readonly salesNet: string;
	readonly salesTotal: string;
	readonly poNo: string | null;
	readonly poDate: PlainDate | null;
	readonly supplier: string | null;
	readonly poCurrency: string | null;
	readonly poUnitPrice: string | null;
	readonly poExchangeRate: string | null;
	readonly estFxRate: string | null;
	readonly customsDuty: string | null;
	readonly inputVat: string | null;
	readonly taxPaidDate: PlainDate | null;
	readonly shippedOn: PlainDate | null;
	readonly arrivedOn: PlainDate | null;
	readonly costCurrency: string | null;
	readonly landedCost: string | null;
	readonly grossProfit: string | null;
	readonly grossMarginPct: string | null;
	readonly logisticsFee: string | null;
	readonly otherFreight: string | null;
	readonly acceptanceDiscountFee: string | null;
};

export type SalesContractCurrencyTotals = {
	readonly currency: string;
	readonly orderCount: number;
	readonly lineCount: number;
	readonly salesTotal: string;
	readonly salesNet: string;
	readonly landedCost: string | null;
	readonly grossProfit: string | null;
};

export type SalesContractLedger = {
	readonly rows: readonly SalesContractRow[];
	readonly totals: readonly SalesContractCurrencyTotals[];
};

/**
 * Builds the EPG order-to-delivery Sales Contract Ledger (`salecontract`, 1 row = 1 sales order line)
 * strictly by joining our synced Fuselage models (`orders.ledger`, delivery `trade_lines.ledger_costs`,
 * and `source_purchase_orders.row`).
 */
export function buildSalesContractLedger(args: {
	readonly orders: readonly SalesContractOrderInput[];
	readonly costLines: readonly InvoiceCostLineInput[];
	readonly purchaseDuties: readonly InvoicePurchaseDutyInput[];
	readonly status: SalesContractStatusFilter;
}): SalesContractLedger {
	const dutyByPo = new Map<string, InvoicePurchaseDutyInput[]>();
	for (const d of args.purchaseDuties) {
		const list = dutyByPo.get(d.poNumber) ?? [];
		list.push(d);
		dutyByPo.set(d.poNumber, list);
	}
	const costsByLine = new Map<string, InvoiceCostLineInput[]>();
	for (const c of args.costLines) {
		if (!c.order_line) continue;
		const list = costsByLine.get(c.order_line) ?? [];
		list.push(c);
		costsByLine.set(c.order_line, list);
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
		const shippedOn = latestDate(
			(order.transactions ?? [])
				.filter((t) => t.kind === 'delivery' && t.status === 'issued')
				.map((t) => t.issued_on)
		);
		const shippingMode = order.trade
			? order.trade.kind === 'foreign' && order.trade.shipping_terms
				? `foreign:${order.trade.shipping_terms}`
				: order.trade.kind
			: null;

		for (const line of order.lines) {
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

			let dutySum: ScaledDecimal | null = null;
			let vatSum: ScaledDecimal | null = null;
			let taxPaidDate: PlainDate | null = null;
			for (const poNo of poNumbers) {
				for (const d of dutyByPo.get(poNo) ?? []) {
					const dv = optDec(d.duty);
					if (dv !== null) dutySum = addDecimal(dutySum ?? DECIMAL_ZERO, dv);
					const vv = optDec(d.importVat);
					if (vv !== null) vatSum = addDecimal(vatSum ?? DECIMAL_ZERO, vv);
					if (d.taxPaidOn && (taxPaidDate === null || d.taxPaidOn > taxPaidDate)) {
						taxPaidDate = d.taxPaidOn;
					}
				}
			}

			let landedCostDec: ScaledDecimal | null = null;
			let grossProfitDec: ScaledDecimal | null = null;
			let costCurrency: string | null = null;
			for (const c of costsByLine.get(String(line.id)) ?? []) {
				if (c.cost_currency && costCurrency === null) costCurrency = c.cost_currency;
				const cv = optDec(c.cost);
				if (cv !== null) landedCostDec = addDecimal(landedCostDec ?? DECIMAL_ZERO, cv);
				const mv = optDec(c.margin);
				if (mv !== null) grossProfitDec = addDecimal(grossProfitDec ?? DECIMAL_ZERO, mv);
			}

			const salesNetDec = dec(line.net);
			const salesTotalDec = dec(line.total);
			const costDigits = currencyDigits(costCurrency ?? order.currency);
			let grossMarginPct: string | null = null;
			if (
				grossProfitDec !== null &&
				(costCurrency === null || costCurrency === order.currency) &&
				cmpDecimal(salesNetDec, DECIMAL_ZERO) > 0
			) {
				const pct = divDecimal(
					mulDecimal(grossProfitDec, parseDecimalUnsafe('100')),
					salesNetDec,
					2,
					'half-from-zero'
				);
				if (pct !== undefined) grossMarginPct = formatDecimalFixed(pct, 2);
			}

			rows.push({
				$id: line.id,
				orderId: order.id,
				orderNumber: order.number,
				orderedOn: order.ordered_on,
				estimatedDeliveryDate:
					line.group?.estimated_delivery_date ?? order.estimated_delivery_date ?? null,
				orderStatus,
				partyName: order.party?.name ?? '—',
				customerNature: order.party
					? order.party.related_party
						? 'related'
						: 'third_party'
					: null,
				customerPoNo: order.party_order_no ?? null,
				ownerName: order.owner_name ?? '—',
				paymentTerms: order.payment_terms?.name ?? null,
				shippingMode,
				logPic: order.logistics_handler?.name ?? null,
				productName: line.product_name,
				productSpec: line.product_spec ?? null,
				packaging: line.packaging?.name ?? null,
				unit: line.unit,
				quantity: qtyToDisplay(line.quantity, line.unit) ?? line.quantity,
				shippedQuantity: qtyToDisplay(formatDecimalFixed(shippedDec, 3), line.unit) ?? '0',
				openQuantity: qtyToDisplay(formatDecimalFixed(openDec, 3), line.unit) ?? '0',
				currency: order.currency,
				unitPrice: line.unit_price,
				salesNet: formatDecimalFixed(salesNetDec, digits),
				salesTotal: formatDecimalFixed(salesTotalDec, digits),
				poNo: poNumbers.length > 0 ? poNumbers.join(', ') : null,
				poDate: linked.poDate ?? null,
				supplier: firstPo?.party_name ?? null,
				poCurrency: linked.poCurrency ?? firstPo?.currency ?? null,
				poUnitPrice: linked.poUnitPrice ?? null,
				poExchangeRate: firstPo?.kingdee?.exchange_rate ?? null,
				estFxRate: firstPo?.estimated_fx_rate ?? null,
				customsDuty: dutySum !== null ? formatDecimalFixed(dutySum, 2) : null,
				inputVat: vatSum !== null ? formatDecimalFixed(vatSum, 2) : null,
				taxPaidDate,
				shippedOn,
				arrivedOn: line.group?.arrived_on ?? null,
				costCurrency,
				landedCost: landedCostDec !== null ? formatDecimalFixed(landedCostDec, costDigits) : null,
				grossProfit:
					grossProfitDec !== null ? formatDecimalFixed(grossProfitDec, costDigits) : null,
				grossMarginPct,
				logisticsFee: order.logistics_fee ?? null,
				otherFreight: order.other_freight ?? null,
				acceptanceDiscountFee: order.acceptance_discount_fee ?? null
			});
		}
	}

	rows.sort(
		(a, b) =>
			compareAscii(b.orderedOn, a.orderedOn) ||
			compareAscii(b.orderNumber, a.orderNumber) ||
			compareAscii(a.productName, b.productName)
	);

	const byCurrency = new Map<
		string,
		{
			orders: Set<Id<'orders'>>;
			lineCount: number;
			salesTotal: ScaledDecimal;
			salesNet: ScaledDecimal;
			landedCost: ScaledDecimal | null;
			grossProfit: ScaledDecimal | null;
		}
	>();
	for (const row of rows) {
		const agg = byCurrency.get(row.currency) ?? {
			orders: new Set<Id<'orders'>>(),
			lineCount: 0,
			salesTotal: DECIMAL_ZERO,
			salesNet: DECIMAL_ZERO,
			landedCost: null,
			grossProfit: null
		};
		agg.orders.add(row.orderId);
		agg.lineCount += 1;
		agg.salesTotal = addDecimal(agg.salesTotal, dec(row.salesTotal));
		agg.salesNet = addDecimal(agg.salesNet, dec(row.salesNet));
		if (
			row.landedCost !== null &&
			(row.costCurrency === null || row.costCurrency === row.currency)
		) {
			agg.landedCost = addDecimal(agg.landedCost ?? DECIMAL_ZERO, dec(row.landedCost));
		}
		if (
			row.grossProfit !== null &&
			(row.costCurrency === null || row.costCurrency === row.currency)
		) {
			agg.grossProfit = addDecimal(agg.grossProfit ?? DECIMAL_ZERO, dec(row.grossProfit));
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
				landedCost: agg.landedCost !== null ? formatDecimalFixed(agg.landedCost, digits) : null,
				grossProfit: agg.grossProfit !== null ? formatDecimalFixed(agg.grossProfit, digits) : null
			};
		});

	return { rows, totals };
}
