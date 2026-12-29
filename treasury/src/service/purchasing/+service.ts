// Pure zero-runtime-dep purchase-order payment day, invoice verification, and PO status service.
import type { MessageKey } from '@norbital-ai/fuselage';
import { absDecimal, cmpDecimal, mulDecimal, subDecimal } from '@norbital-ai/fuselage/pure';
import { ZERO, decimal, ratio, sum, text } from '../calculations/+service.ts';

const weekday = (date: string): number => {
	const [y = 1970, m = 1, d = 1] = date.split('-').map(Number);
	return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

/** Treasury pays on Tuesdays (urgent) and Fridays; no date is fine until one is chosen. */
export const paymentDay = (date: string | null): boolean =>
	date === null || [2, 5].includes(weekday(date));

/** A Tuesday payment is the urgent one. */
export const urgentPayment = (date: string | null): boolean => date !== null && weekday(date) === 2;

const PRICE_TOLERANCE = decimal('0.005');
const QTY_TOLERANCE = decimal('0.001');

type PoLine = {
	readonly id: string;
	readonly item: string;
	readonly quantity: string;
	readonly amount: string;
	readonly invoiced_quantity: string;
};
type InvoiceIn = {
	readonly invoice_number: string;
	readonly currency: string;
	readonly amount: string;
	readonly lines: readonly {
		readonly po_line: string;
		readonly quantity: string;
		readonly amount: string;
	}[];
};
type Financing = {
	readonly supplier: string | null;
	readonly amount: string;
	readonly invoiced: string;
} | null;
type Finding = {
	readonly key: MessageKey;
	readonly values: Readonly<Record<string, string>>;
};

const unitPrice = (amount: string, quantity: string) => ratio(decimal(amount), decimal(quantity));

/** Every difference between one invoice and its PO; empty when it matches. */
export function invoiceFindings(
	invoice: InvoiceIn,
	po: {
		readonly currency: string;
		readonly supplier: string | null;
		readonly lines: readonly PoLine[];
	},
	financing: Financing
): Finding[] {
	const out: Finding[] = [];
	const lineTotal = sum(invoice.lines.map((l) => decimal(l.amount)));
	if (cmpDecimal(lineTotal, decimal(invoice.amount)) !== 0)
		out.push({ key: 'finding.total', values: { total: invoice.amount, lines: text(lineTotal) } });
	if (invoice.currency !== po.currency)
		out.push({ key: 'finding.currency', values: { invoice: invoice.currency, po: po.currency } });
	for (const l of invoice.lines) {
		const ordered = po.lines.find((p) => p.id === l.po_line);
		if (ordered === undefined) continue;
		const poPrice = unitPrice(ordered.amount, ordered.quantity);
		const price = unitPrice(l.amount, l.quantity);
		if (
			poPrice !== null &&
			price !== null &&
			cmpDecimal(absDecimal(subDecimal(price, poPrice)), mulDecimal(poPrice, PRICE_TOLERANCE)) > 0
		)
			out.push({
				key: 'finding.price',
				values: { item: ordered.item, invoiced: text(price, 4), ordered: text(poPrice, 4) }
			});
		if (
			cmpDecimal(
				subDecimal(decimal(ordered.invoiced_quantity), decimal(ordered.quantity)),
				QTY_TOLERANCE
			) > 0
		)
			out.push({
				key: 'finding.quantity',
				values: {
					item: ordered.item,
					invoiced: ordered.invoiced_quantity,
					ordered: ordered.quantity
				}
			});
	}
	if (financing !== null) {
		if (financing.supplier !== null && po.supplier !== null && financing.supplier !== po.supplier)
			out.push({ key: 'finding.financing_supplier', values: {} });
		if (cmpDecimal(decimal(financing.invoiced), decimal(financing.amount)) > 0)
			out.push({
				key: 'finding.financing_over',
				values: { invoiced: financing.invoiced, amount: financing.amount }
			});
	}
	return out;
}

type PoStatus = 'cancelled' | 'over_invoiced' | 'open' | 'partly_invoiced' | 'invoiced';
/** Where a PO stands against its invoices. */
export function poStatus(po: {
	readonly is_cancelled: boolean;
	readonly lines: readonly PoLine[];
}): PoStatus {
	if (po.is_cancelled) return 'cancelled';
	if (po.lines.some((l) => cmpDecimal(decimal(l.invoiced_quantity), decimal(l.quantity)) > 0))
		return 'over_invoiced';
	const invoiced = sum(po.lines.map((l) => decimal(l.invoiced_quantity)));
	if (cmpDecimal(invoiced, ZERO) === 0) return 'open';
	return cmpDecimal(invoiced, sum(po.lines.map((l) => decimal(l.quantity)))) < 0
		? 'partly_invoiced'
		: 'invoiced';
}
