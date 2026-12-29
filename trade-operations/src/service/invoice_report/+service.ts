// Pure zero-runtime-dep Finance Invoice Report & unified Contract-to-Settlement Master Ledger service.
import {
	DECIMAL_ZERO,
	PlainDate,
	absDecimal,
	addDecimal,
	cmpDecimal,
	divDecimal,
	formatDecimalFixed,
	mulDecimal,
	parseDecimalUnsafe,
	subDecimal,
	type Id,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import { currencyDigits, qtyToDisplay, shownPrice } from '../quantities/+service.js';
import { resolvePurchaseLinkInfo, type PurchaseLinkLineInput } from '../purchase_link/+service.js';

const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const dec = (value: string | null | undefined): ScaledDecimal =>
	value && value.trim() !== '' ? parseDecimalUnsafe(value) : DECIMAL_ZERO;
const latestDate = (dates: readonly (PlainDate | null | undefined)[]): PlainDate | null =>
	dates.reduce<PlainDate | null>((best, d) => (d && (!best || d > best) ? d : best), null);

export type InvoiceDirectionFilter = 'all' | 'sales' | 'purchasing';
export type InvoiceStatusFilter = 'all' | 'open' | 'overdue' | 'settled' | 'void';
export type DerivedInvoiceStatus = 'draft' | 'open' | 'overdue' | 'settled' | 'void';

export type InvoiceTransactionInput = {
	readonly id: Id<'transactions'>;
	readonly kind: 'invoice' | 'delivery';
	readonly reference: string;
	readonly status: 'draft' | 'issued' | 'void';
	readonly issued_on: PlainDate | null;
	readonly due_on: PlainDate | null;
	readonly currency: string;
	readonly total: string | null;
	readonly order: {
		readonly id: Id<'orders'>;
		readonly number: string;
		readonly direction: 'sales' | 'purchasing';
		readonly party_name: string | null;
		readonly owner_name: string | null;
		readonly currency: string;
	} | null;
};

export type InvoicePaymentInput = {
	readonly invoice: Id<'transactions'> | null;
	readonly kind: 'receipt' | 'payment' | 'refund' | 'offset';
	readonly amount: string;
	readonly settled_on: PlainDate;
	readonly received_on?: PlainDate | null | undefined;
	readonly active: boolean;
};

export type InvoiceReportRow = {
	readonly $id: Id<'transactions'>;
	readonly reference: string;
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

const settledByInvoice = (payments: readonly InvoicePaymentInput[]) => {
	const sums = new Map<Id<'transactions'>, ScaledDecimal>();
	const paidDates = new Map<Id<'transactions'>, PlainDate | null>();
	for (const p of payments) {
		if (!p.active || p.invoice === null) continue;
		const delta = p.kind === 'refund' ? subDecimal(DECIMAL_ZERO, dec(p.amount)) : dec(p.amount);
		sums.set(p.invoice, addDecimal(sums.get(p.invoice) ?? DECIMAL_ZERO, delta));
		const day = p.received_on ?? p.settled_on;
		paidDates.set(p.invoice, latestDate([paidDates.get(p.invoice) ?? null, day]));
	}
	return { sums, paidDates };
};

/**
 * Builds the Finance Invoices report over `transactions` (`kind === 'invoice'`) and active `source_payments`.
 * Voided invoices are preserved in the table when matching the filter, but excluded from currency totals.
 * Invariants: `0 <= openTotal <= invoicedTotal` and `0 <= overdueTotal <= openTotal` per currency.
 */
export function buildInvoiceReport(args: {
	readonly transactions: readonly InvoiceTransactionInput[];
	readonly payments: readonly InvoicePaymentInput[];
	readonly today: PlainDate;
	readonly direction: InvoiceDirectionFilter;
	readonly status: InvoiceStatusFilter;
}): InvoiceReport {
	const { sums, paidDates } = settledByInvoice(args.payments);
	const allRows: InvoiceReportRow[] = [];

	for (const tx of args.transactions) {
		if (tx.kind !== 'invoice') continue;
		const direction = tx.order?.direction ?? 'sales';
		if (args.direction !== 'all' && direction !== args.direction) continue;

		const currency = tx.currency || tx.order?.currency || 'CNY';
		const digits = currencyDigits(currency);
		const totalDec = dec(tx.total);
		const settledRaw = sums.get(tx.id) ?? DECIMAL_ZERO;
		const settledDec = cmpDecimal(settledRaw, DECIMAL_ZERO) < 0 ? DECIMAL_ZERO : settledRaw;
		const rawOpen = tx.status === 'void' ? DECIMAL_ZERO : subDecimal(totalDec, settledDec);
		const openDec = cmpDecimal(rawOpen, DECIMAL_ZERO) < 0 ? DECIMAL_ZERO : rawOpen;
		const paidOn = paidDates.get(tx.id) ?? null;

		let invoiceStatus: DerivedInvoiceStatus;
		let daysOverdue: number | null = null;
		if (tx.status === 'void') {
			invoiceStatus = 'void';
		} else if (tx.status === 'draft') {
			invoiceStatus = 'draft';
		} else if (cmpDecimal(openDec, DECIMAL_ZERO) <= 0) {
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

		allRows.push({
			$id: tx.id,
			reference: tx.reference,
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
			daysOverdue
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

// ── Unified Contract-to-Settlement Master Ledger (Sales Contract + Linked PO + Settlement + Margin) ──

export type LedgerPurchaseOrderInfo = {
	readonly id: Id<'orders'>;
	readonly number: string;
	readonly ordered_on: PlainDate;
	readonly party_name: string | null;
	readonly party_order_no: string | null;
	readonly currency: string;
	readonly tax_inclusive: boolean;
	readonly estimated_fx_rate?: string | null | undefined;
	readonly kingdee?: {
		readonly reference: string;
		readonly exchange_rate: string;
	} | null;
	readonly payment_terms?: { readonly name: string } | null;
	readonly lines?: readonly {
		readonly id?: Id<'order_lines'>;
		readonly product: Id<'products'>;
		readonly quantity: string;
		readonly unit: string;
		readonly unit_price: string;
		readonly tax_rate?: string | null | undefined;
		readonly net: string;
		readonly tax: string;
		readonly total: string;
		readonly currency: string;
	}[];
	readonly transactions?: readonly {
		readonly id: Id<'transactions'>;
		readonly kind: 'invoice' | 'delivery';
		readonly reference: string;
		readonly status: 'draft' | 'issued' | 'void';
		readonly issued_on: PlainDate | null;
		readonly total: string | null;
	}[];
};

export type LedgerOrderInput = {
	readonly id: Id<'orders'>;
	readonly number: string;
	readonly direction: 'sales' | 'purchasing';
	readonly ordered_on: PlainDate;
	readonly estimated_delivery_date: PlainDate | null;
	readonly currency: string;
	readonly party_order_no: string | null;
	readonly owner_name: string | null;
	readonly logistics_fee?: string | null | undefined;
	readonly other_freight?: string | null | undefined;
	readonly acceptance_discount_fee?: string | null | undefined;
	readonly trade?: {
		readonly kind: 'domestic' | 'foreign';
		readonly shipping_terms?: string | null;
	} | null;
	readonly kingdee?: { readonly reference: string; readonly exchange_rate: string } | null;
	readonly party?: { readonly name: string; readonly related_party: boolean } | null;
	readonly payment_terms?: { readonly name: string } | null;
	readonly logistics_handler?: { readonly name: string } | null;
	readonly lines: readonly (Omit<
		PurchaseLinkLineInput,
		'purchase_order' | 'purchase_order_line'
	> & {
		readonly id: Id<'order_lines'>;
		readonly product_name: string;
		readonly product_spec: string | null;
		readonly unit: string;
		readonly quantity: string;
		readonly unit_price: string;
		readonly net: string;
		readonly tax: string;
		readonly total: string;
		readonly packaging?: { readonly name: string } | null;
		readonly group?: {
			readonly estimated_delivery_date: PlainDate;
			readonly arrived_on?: PlainDate | null | undefined;
		} | null;
		readonly product_detail?: {
			readonly category: string | null;
			readonly brand_en: string | null;
			readonly brand?: { readonly name: string } | null;
		} | null;
		readonly purchase_order?: LedgerPurchaseOrderInfo | null;
		readonly purchase_order_line?: {
			readonly id?: Id<'order_lines'>;
			readonly product: Id<'products'>;
			readonly quantity: string;
			readonly unit: string;
			readonly unit_price: string;
			readonly tax_rate?: string | null | undefined;
			readonly net: string;
			readonly tax: string;
			readonly total: string;
			readonly currency: string;
		} | null;
	})[];
	readonly transactions: readonly {
		readonly id: Id<'transactions'>;
		readonly kind: 'invoice' | 'delivery';
		readonly reference: string;
		readonly status: 'draft' | 'issued' | 'void';
		readonly issued_on: PlainDate | null;
		readonly due_on: PlainDate | null;
		readonly total: string | null;
		readonly items?:
			| readonly {
					readonly order_line_id: string;
					readonly quantity: string;
			  }[]
			| null;
	}[];
};

export type LedgerCostLineInput = {
	readonly order_line: string | null;
	readonly order: Id<'orders'> | null;
	readonly quantity: string;
	readonly unit: string;
	readonly cost_currency: string | null;
	readonly cost: string | null;
	readonly margin: string | null;
};

export type LedgerPurchaseDutyInput = {
	readonly poNumber: string;
	readonly duty: string | null;
	readonly importVat: string | null;
	readonly taxPaidOn?: PlainDate | null | undefined;
};

export type LedgerCommissionLineInput = {
	readonly order: Id<'orders'> | null;
	readonly status: 'earned' | 'ineligible' | 'unresolved' | 'adjustment';
	readonly currency: string;
	readonly amount: string | null;
};

export type ContractSettlementRow = {
	readonly $id: Id<'order_lines'>;
	readonly orderId: Id<'orders'>;
	readonly contNo: string;
	readonly orderNumber: string;
	readonly contDate: PlainDate;
	readonly shippedOn: PlainDate | null;
	readonly arrivedOn: PlainDate | null;
	readonly deliveryDate: PlainDate | null;
	readonly commodity: string | null;
	readonly grade: string;
	readonly brand: string | null;
	readonly packaging: string | null;
	readonly qtyDisplay: string;
	readonly unit: string;
	readonly customer: string;
	readonly customerNature: 'related' | 'third_party';
	readonly customerPoNo: string | null;
	readonly salesCurrency: string;
	readonly salesUnitPrice: string | null;
	readonly shippingMode: string;
	readonly paymentTerms: string | null;
	readonly salesTotal: string;
	readonly invoiceNo: string | null;
	readonly invoiceDate: PlainDate | null;
	readonly receivedAmount: string | null;
	readonly receiptDate: PlainDate | null;
	readonly receivableBalance: string | null;
	readonly acceptanceDiscountFee: string | null;
	readonly collectionDays: number | null;
	readonly financingInterest: string | null;
	readonly poId: Id<'orders'> | null;
	readonly poNo: string | null;
	readonly supplier: string | null;
	readonly poContractNo: string | null;
	readonly poDate: PlainDate | null;
	readonly poExchangeRate: string | null;
	readonly estFxRate: string | null;
	readonly poCurrency: string | null;
	readonly poUnitPrice: string | null;
	readonly estTaxInclUnitPriceRmb: string | null;
	readonly poTerms: string | null;
	readonly poExTaxValue: string | null;
	readonly poTotal: string | null;
	readonly inputInvoiceNo: string | null;
	readonly inputInvoiceDate: PlainDate | null;
	readonly taxPaidDate: PlainDate | null;
	readonly poPaidAmount: string | null;
	readonly poPayableBalance: string | null;
	readonly poPaidDate: PlainDate | null;
	readonly customsDuty: string | null;
	readonly inputVat: string | null;
	readonly logisticsFee: string | null;
	readonly otherFreight: string | null;
	readonly estGrossProfit: string | null;
	readonly estGrossProfitPerUnit: string | null;
	readonly landedUnitCost: string | null;
	readonly costCurrency: string | null;
	readonly grossProfit: string | null;
	readonly grossProfitPerUnit: string | null;
	readonly commission: string | null;
	readonly commissionCurrency: string | null;
	readonly salesPic: string;
	readonly logPic: string | null;
};

export type ContractSettlementTotals = {
	readonly currency: string;
	readonly salesTotal: string;
	readonly receivedTotal: string;
	readonly receivableTotal: string;
	readonly grossProfitTotal: string | null;
	readonly costCurrency: string | null;
	readonly lineCount: number;
};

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
	const fallbackWeight = parseDecimalUnsafe('1');
	const useEqual = cmpDecimal(totalWeight, DECIMAL_ZERO) <= 0;
	const denom = useEqual ? parseDecimalUnsafe(String(weights.length)) : totalWeight;
	let allocated: ScaledDecimal = DECIMAL_ZERO;
	return weights.map((w, idx) => {
		if (idx === weights.length - 1) return subDecimal(total, allocated);
		const share =
			divDecimal(
				mulDecimal(total, useEqual ? fallbackWeight : w),
				denom,
				digits,
				'half-from-zero'
			) ?? DECIMAL_ZERO;
		allocated = addDecimal(allocated, share);
		return share;
	});
}

const HUNDRED = parseDecimalUnsafe('100');
const DAYS_IN_YEAR = parseDecimalUnsafe('365');
const ONE = parseDecimalUnsafe('1');

/**
 * Unifies Sales Contract terms, Delivery/Arrival/Invoice/Receipt/Financing status, Linked Purchase Order & Tax,
 * Freight, Estimated FX Profit, Kingdee Cost/Gross Profit, and Commission into one structured ledger per SO line.
 */
export function buildContractSettlementLedger(args: {
	readonly orders: readonly LedgerOrderInput[];
	readonly payments: readonly InvoicePaymentInput[];
	readonly costLines: readonly LedgerCostLineInput[];
	readonly purchaseDuties: readonly LedgerPurchaseDutyInput[];
	readonly commissionLines?: readonly LedgerCommissionLineInput[] | undefined;
	readonly financingInterestRatePct?: string | null | undefined;
}): {
	readonly rows: readonly ContractSettlementRow[];
	readonly totals: readonly ContractSettlementTotals[];
} {
	const { sums: paidByInv, paidDates: paidDateByInv } = settledByInvoice(args.payments);
	const ratePctDec = dec(args.financingInterestRatePct ?? '12.00');
	const dutyByPo = new Map<
		string,
		{
			duty: ScaledDecimal;
			vat: ScaledDecimal;
			hasDuty: boolean;
			hasVat: boolean;
			taxPaidOn: PlainDate | null;
		}
	>();
	for (const entry of args.purchaseDuties) {
		const key = entry.poNumber.trim();
		if (!key) continue;
		const curr = dutyByPo.get(key) ?? {
			duty: DECIMAL_ZERO,
			vat: DECIMAL_ZERO,
			hasDuty: false,
			hasVat: false,
			taxPaidOn: null
		};
		if (entry.duty !== null) {
			curr.duty = addDecimal(curr.duty, dec(entry.duty));
			curr.hasDuty = true;
		}
		if (entry.importVat !== null) {
			curr.vat = addDecimal(curr.vat, dec(entry.importVat));
			curr.hasVat = true;
		}
		if (entry.taxPaidOn) {
			curr.taxPaidOn = latestDate([curr.taxPaidOn, entry.taxPaidOn]);
		}
		dutyByPo.set(key, curr);
	}

	const commissionByOrder = new Map<Id<'orders'>, { amount: ScaledDecimal; currency: string }>();
	for (const cl of args.commissionLines ?? []) {
		if (
			cl.order === null ||
			cl.amount === null ||
			(cl.status !== 'earned' && cl.status !== 'adjustment')
		) {
			continue;
		}
		const prev = commissionByOrder.get(cl.order);
		if (prev === undefined) {
			commissionByOrder.set(cl.order, { amount: dec(cl.amount), currency: cl.currency });
		} else if (prev.currency === cl.currency) {
			prev.amount = addDecimal(prev.amount, dec(cl.amount));
		}
	}

	const costByLine = new Map<
		string,
		{
			cost: ScaledDecimal;
			margin: ScaledDecimal;
			qty: ScaledDecimal;
			currency: string;
			hasCost: boolean;
		}
	>();
	for (const cl of args.costLines) {
		if (!cl.order_line || !cl.cost_currency) continue;
		const curr = costByLine.get(cl.order_line) ?? {
			cost: DECIMAL_ZERO,
			margin: DECIMAL_ZERO,
			qty: DECIMAL_ZERO,
			currency: cl.cost_currency,
			hasCost: false
		};
		if (cl.cost !== null) {
			curr.cost = addDecimal(curr.cost, dec(cl.cost));
			curr.hasCost = true;
		}
		if (cl.margin !== null) curr.margin = addDecimal(curr.margin, dec(cl.margin));
		curr.qty = addDecimal(curr.qty, dec(cl.quantity));
		costByLine.set(cl.order_line, curr);
	}

	const rows: ContractSettlementRow[] = [];
	for (const order of args.orders) {
		if (order.direction !== 'sales') continue;
		const digits = currencyDigits(order.currency);
		const salesInvoices = order.transactions.filter(
			(tx) => tx.kind === 'invoice' && tx.status === 'issued'
		);
		const salesDeliveries = order.transactions.filter(
			(tx) => tx.kind === 'delivery' && tx.status === 'issued'
		);
		const lineTotals = order.lines.map((line) => dec(line.total));
		const lineQtyWeights = order.lines.map((line) =>
			dec(qtyToDisplay(line.quantity, line.unit) ?? line.quantity)
		);
		const orderReceived = salesInvoices.reduce(
			(acc, inv) => addDecimal(acc, paidByInv.get(inv.id) ?? DECIMAL_ZERO),
			DECIMAL_ZERO
		);
		const orderInvoiced = salesInvoices.reduce(
			(acc, inv) => addDecimal(acc, dec(inv.total)),
			DECIMAL_ZERO
		);
		const invoicedShares = allocateOrderShares(
			salesInvoices.length > 0 ? orderInvoiced : null,
			lineTotals,
			digits
		);
		const receivedShares = allocateOrderShares(
			salesInvoices.length > 0 ? orderReceived : null,
			lineTotals,
			digits
		);
		const logisticsShares = allocateOrderShares(
			order.logistics_fee != null && order.logistics_fee.trim() !== ''
				? dec(order.logistics_fee)
				: null,
			lineQtyWeights,
			2
		);
		const otherFreightShares = allocateOrderShares(
			order.other_freight != null && order.other_freight.trim() !== ''
				? dec(order.other_freight)
				: null,
			lineQtyWeights,
			2
		);
		const discountShares = allocateOrderShares(
			order.acceptance_discount_fee != null && order.acceptance_discount_fee.trim() !== ''
				? dec(order.acceptance_discount_fee)
				: null,
			lineTotals,
			2
		);
		const orderComm = commissionByOrder.get(order.id);
		const commDigits = currencyDigits(orderComm?.currency ?? order.currency);
		const commissionShares = allocateOrderShares(
			orderComm ? orderComm.amount : null,
			lineTotals,
			commDigits
		);

		const orderReceiptDate = latestDate(
			salesInvoices.map((inv) => paidDateByInv.get(inv.id) ?? null)
		);
		const orderInvoiceNo =
			salesInvoices.length > 0
				? [...new Set(salesInvoices.map((inv) => inv.reference))].join(', ')
				: null;
		const orderInvoiceDate = latestDate(salesInvoices.map((inv) => inv.issued_on));

		const shippingMode =
			order.trade?.kind === 'foreign'
				? order.trade.shipping_terms
					? `foreign:${order.trade.shipping_terms}`
					: 'foreign'
				: 'domestic';

		for (let idx = 0; idx < order.lines.length; idx++) {
			const line = order.lines[idx];
			if (!line) continue;
			const lineDeliveries = salesDeliveries.filter((d) =>
				(d.items ?? []).some((item) => item.order_line_id === line.id)
			);
			const shippedOn = latestDate(
				(lineDeliveries.length > 0 ? lineDeliveries : salesDeliveries).map((d) => d.issued_on)
			);
			const arrivedOn = line.group?.arrived_on ?? null;
			const deliveryDate = line.group?.estimated_delivery_date ?? order.estimated_delivery_date;

			const lineTotalDec = lineTotals[idx] ?? DECIMAL_ZERO;
			const lineShareInvoiced = invoicedShares[idx] ?? null;
			const lineShareReceived = receivedShares[idx] ?? null;
			const lineReceivable =
				lineShareInvoiced !== null && lineShareReceived !== null
					? (() => {
							const diff = subDecimal(lineShareInvoiced, lineShareReceived);
							return cmpDecimal(diff, DECIMAL_ZERO) < 0 ? DECIMAL_ZERO : diff;
						})()
					: null;
			const collectionDays =
				orderReceiptDate !== null && orderInvoiceDate !== null
					? Math.max(0, PlainDate.diffDays(orderReceiptDate, orderInvoiceDate))
					: null;
			const financingInterestDec =
				lineShareReceived !== null && collectionDays !== null
					? collectionDays === 0 || cmpDecimal(ratePctDec, DECIMAL_ZERO) <= 0
						? DECIMAL_ZERO
						: (divDecimal(
								mulDecimal(
									mulDecimal(lineShareReceived, ratePctDec),
									parseDecimalUnsafe(String(collectionDays))
								),
								mulDecimal(HUNDRED, DAYS_IN_YEAR),
								digits,
								'half-from-zero'
							) ?? DECIMAL_ZERO)
					: null;

			const poInfo = resolvePurchaseLinkInfo(line);
			const po = line.purchase_order ?? null;
			const poLine =
				line.purchase_order_line ?? po?.lines?.find((l) => l.product === line.product) ?? null;
			const poDigits = currencyDigits(poInfo.poCurrency ?? po?.currency ?? order.currency);
			const poInvoices = (po?.transactions ?? []).filter(
				(tx) => tx.kind === 'invoice' && tx.status === 'issued'
			);
			const poPaidDec = poInvoices.reduce(
				(acc, inv) => addDecimal(acc, paidByInv.get(inv.id) ?? DECIMAL_ZERO),
				DECIMAL_ZERO
			);
			const poInvoicedDec = poInvoices.reduce(
				(acc, inv) => addDecimal(acc, dec(inv.total)),
				DECIMAL_ZERO
			);
			const poPayableDec = subDecimal(poInvoicedDec, poPaidDec);
			const poDuty = poInfo.poNumber ? dutyByPo.get(poInfo.poNumber) : undefined;

			// Estimated FX rate (物流参考汇率): explicit PO estimate, falling back to Kingdee PO exchange rate.
			const estFxRate = po
				? po.estimated_fx_rate?.trim() ||
					po.kingdee?.exchange_rate?.trim() ||
					(po.currency === 'CNY' ? '1' : null)
				: null;
			const fxDec = estFxRate ? dec(estFxRate) : null;
			const poTaxFactor = poLine?.tax_rate
				? addDecimal(
						ONE,
						divDecimal(dec(poLine.tax_rate), HUNDRED, 8, 'half-from-zero') ?? DECIMAL_ZERO
					)
				: ONE;
			const poUnitStored = poLine ? dec(poLine.unit_price) : null;
			const poExTaxStored =
				poUnitStored !== null && po !== null
					? po.tax_inclusive && cmpDecimal(poTaxFactor, DECIMAL_ZERO) > 0
						? (divDecimal(poUnitStored, poTaxFactor, 8, 'half-from-zero') ?? poUnitStored)
						: poUnitStored
					: poUnitStored;
			const estTaxInclStoredRmb =
				poUnitStored !== null &&
				po !== null &&
				fxDec !== null &&
				cmpDecimal(fxDec, DECIMAL_ZERO) > 0
					? po.tax_inclusive
						? mulDecimal(poUnitStored, fxDec)
						: mulDecimal(mulDecimal(poUnitStored, fxDec), poTaxFactor)
					: null;
			const estTaxInclUnitPriceRmb =
				estTaxInclStoredRmb !== null && poLine !== null
					? shownPrice(formatDecimalFixed(estTaxInclStoredRmb, 8), poLine.unit, 'CNY')
					: null;

			const lineLogisticsDec = logisticsShares[idx] ?? null;
			const lineOtherFreightDec = otherFreightShares[idx] ?? null;
			const lineDiscountDec = discountShares[idx] ?? null;
			const lineCommDec = commissionShares[idx] ?? null;

			const qtyMtStr = qtyToDisplay(line.quantity, line.unit) ?? line.quantity;
			const qtyMtDec = dec(qtyMtStr);
			const salesFx =
				order.currency === 'CNY'
					? ONE
					: order.kingdee?.exchange_rate
						? dec(order.kingdee.exchange_rate)
						: null;
			const salesTotalRmb =
				salesFx !== null && cmpDecimal(salesFx, DECIMAL_ZERO) > 0
					? mulDecimal(lineTotalDec, salesFx)
					: null;
			const estPurchaseCostRmb =
				estTaxInclStoredRmb !== null && poLine !== null && poLine.unit === line.unit
					? mulDecimal(estTaxInclStoredRmb, dec(line.quantity))
					: estTaxInclStoredRmb !== null &&
						  poLine !== null &&
						  cmpDecimal(dec(poLine.quantity), DECIMAL_ZERO) > 0
						? (divDecimal(
								mulDecimal(mulDecimal(estTaxInclStoredRmb, dec(poLine.quantity)), qtyMtDec),
								dec(qtyToDisplay(poLine.quantity, poLine.unit) ?? poLine.quantity),
								2,
								'half-from-zero'
							) ?? null)
						: null;
			const estGrossProfitDec =
				salesTotalRmb !== null && estPurchaseCostRmb !== null
					? subDecimal(
							subDecimal(
								subDecimal(salesTotalRmb, estPurchaseCostRmb),
								lineLogisticsDec ?? DECIMAL_ZERO
							),
							lineOtherFreightDec ?? DECIMAL_ZERO
						)
					: null;
			const estGrossProfit =
				estGrossProfitDec !== null ? formatDecimalFixed(estGrossProfitDec, 2) : null;
			const estGrossProfitPerUnit =
				estGrossProfitDec !== null && cmpDecimal(qtyMtDec, DECIMAL_ZERO) > 0
					? (() => {
							const per = divDecimal(estGrossProfitDec, qtyMtDec, 2, 'half-from-zero');
							return per === undefined ? null : formatDecimalFixed(per, 2);
						})()
					: null;

			const costAgg = costByLine.get(line.id);
			const costDigits = currencyDigits(costAgg?.currency ?? order.currency);
			const landedUnitCost =
				costAgg?.hasCost && cmpDecimal(costAgg.qty, DECIMAL_ZERO) > 0
					? (() => {
							const perStored = divDecimal(costAgg.cost, costAgg.qty, 8, 'half-from-zero');
							return perStored === undefined
								? null
								: shownPrice(formatDecimalFixed(perStored, 8), line.unit, costAgg.currency);
						})()
					: null;
			const grossProfit = costAgg?.hasCost ? formatDecimalFixed(costAgg.margin, costDigits) : null;
			const grossProfitPerUnit =
				costAgg?.hasCost && cmpDecimal(qtyMtDec, DECIMAL_ZERO) > 0
					? (() => {
							const per = divDecimal(costAgg.margin, qtyMtDec, costDigits, 'half-from-zero');
							return per === undefined ? null : formatDecimalFixed(per, costDigits);
						})()
					: null;

			rows.push({
				$id: line.id,
				orderId: order.id,
				contNo: order.kingdee?.reference ?? order.number,
				orderNumber: order.number,
				contDate: order.ordered_on,
				shippedOn,
				arrivedOn,
				deliveryDate,
				commodity: line.product_detail?.category ?? null,
				grade: line.product_spec || line.product_name,
				brand: line.product_detail?.brand?.name ?? line.product_detail?.brand_en ?? null,
				packaging: line.packaging?.name ?? null,
				qtyDisplay: qtyMtStr,
				unit: line.unit,
				customer: order.party?.name ?? '—',
				customerNature: order.party?.related_party ? 'related' : 'third_party',
				customerPoNo: order.party_order_no,
				salesCurrency: order.currency,
				salesUnitPrice: shownPrice(line.unit_price, line.unit, order.currency),
				shippingMode,
				paymentTerms: order.payment_terms?.name ?? null,
				salesTotal: formatDecimalFixed(lineTotalDec, digits),
				invoiceNo: orderInvoiceNo,
				invoiceDate: orderInvoiceDate,
				receivedAmount:
					lineShareReceived === null ? null : formatDecimalFixed(lineShareReceived, digits),
				receiptDate: orderReceiptDate,
				receivableBalance:
					lineReceivable === null ? null : formatDecimalFixed(lineReceivable, digits),
				acceptanceDiscountFee:
					lineDiscountDec === null ? null : formatDecimalFixed(lineDiscountDec, 2),
				collectionDays,
				financingInterest:
					financingInterestDec === null ? null : formatDecimalFixed(financingInterestDec, digits),
				poId: poInfo.poId,
				poNo: poInfo.poNumber,
				supplier: po?.party_name ?? null,
				poContractNo: po?.party_order_no ?? null,
				poDate: poInfo.poDate,
				poExchangeRate: po?.kingdee?.exchange_rate ?? null,
				estFxRate,
				poCurrency: poInfo.poCurrency,
				poUnitPrice:
					poExTaxStored !== null && poLine !== null
						? shownPrice(
								formatDecimalFixed(poExTaxStored, 8),
								poLine.unit,
								poInfo.poCurrency ?? order.currency
							)
						: poInfo.poUnitPrice === null
							? null
							: shownPrice(
									poInfo.poUnitPrice,
									poInfo.poUnit ?? line.unit,
									poInfo.poCurrency ?? order.currency
								),
				estTaxInclUnitPriceRmb,
				poTerms: po?.payment_terms?.name ?? null,
				poExTaxValue: poLine ? formatDecimalFixed(dec(poLine.net), poDigits) : null,
				poTotal: poLine ? formatDecimalFixed(dec(poLine.total), poDigits) : null,
				inputInvoiceNo:
					poInvoices.length > 0
						? [...new Set(poInvoices.map((inv) => inv.reference))].join(', ')
						: null,
				inputInvoiceDate: latestDate(poInvoices.map((inv) => inv.issued_on)),
				taxPaidDate: poDuty?.taxPaidOn ?? null,
				poPaidAmount: poInvoices.length > 0 ? formatDecimalFixed(poPaidDec, poDigits) : null,
				poPayableBalance:
					poInvoices.length > 0
						? formatDecimalFixed(
								cmpDecimal(poPayableDec, DECIMAL_ZERO) < 0 ? DECIMAL_ZERO : poPayableDec,
								poDigits
							)
						: null,
				poPaidDate: latestDate(poInvoices.map((inv) => paidDateByInv.get(inv.id) ?? null)),
				customsDuty: poDuty?.hasDuty ? formatDecimalFixed(poDuty.duty, 2) : null,
				inputVat: poDuty?.hasVat
					? formatDecimalFixed(poDuty.vat, 2)
					: poLine && cmpDecimal(absDecimal(dec(poLine.tax)), DECIMAL_ZERO) > 0
						? formatDecimalFixed(dec(poLine.tax), poDigits)
						: null,
				logisticsFee: lineLogisticsDec === null ? null : formatDecimalFixed(lineLogisticsDec, 2),
				otherFreight:
					lineOtherFreightDec === null ? null : formatDecimalFixed(lineOtherFreightDec, 2),
				estGrossProfit,
				estGrossProfitPerUnit,
				landedUnitCost,
				costCurrency: costAgg?.hasCost ? costAgg.currency : null,
				grossProfit,
				grossProfitPerUnit,
				commission: lineCommDec === null ? null : formatDecimalFixed(lineCommDec, commDigits),
				commissionCurrency: orderComm?.currency ?? null,
				salesPic: order.owner_name ?? '—',
				logPic: order.logistics_handler?.name ?? null
			});
		}
	}

	rows.sort((a, b) => compareAscii(b.contDate, a.contDate) || compareAscii(b.contNo, a.contNo));

	const byCurr = new Map<
		string,
		{
			sales: ScaledDecimal;
			received: ScaledDecimal;
			receivable: ScaledDecimal;
			profit: ScaledDecimal;
			hasProfit: boolean;
			costCurrency: string | null;
			lineCount: number;
		}
	>();
	for (const row of rows) {
		const curr = byCurr.get(row.salesCurrency) ?? {
			sales: DECIMAL_ZERO,
			received: DECIMAL_ZERO,
			receivable: DECIMAL_ZERO,
			profit: DECIMAL_ZERO,
			hasProfit: false,
			costCurrency: null,
			lineCount: 0
		};
		curr.sales = addDecimal(curr.sales, dec(row.salesTotal));
		curr.received = addDecimal(curr.received, dec(row.receivedAmount));
		curr.receivable = addDecimal(curr.receivable, dec(row.receivableBalance));
		if (row.grossProfit !== null) {
			curr.profit = addDecimal(curr.profit, dec(row.grossProfit));
			curr.hasProfit = true;
			curr.costCurrency = curr.costCurrency ?? row.costCurrency;
		}
		curr.lineCount += 1;
		byCurr.set(row.salesCurrency, curr);
	}

	const totals = [...byCurr]
		.sort(([a], [b]) => compareAscii(a, b))
		.map(([currency, agg]): ContractSettlementTotals => {
			const digits = currencyDigits(currency);
			const costDigits = currencyDigits(agg.costCurrency ?? currency);
			return {
				currency,
				salesTotal: formatDecimalFixed(agg.sales, digits),
				receivedTotal: formatDecimalFixed(agg.received, digits),
				receivableTotal: formatDecimalFixed(agg.receivable, digits),
				grossProfitTotal: agg.hasProfit ? formatDecimalFixed(agg.profit, costDigits) : null,
				costCurrency: agg.costCurrency,
				lineCount: agg.lineCount
			};
		});

	return { rows, totals };
}
