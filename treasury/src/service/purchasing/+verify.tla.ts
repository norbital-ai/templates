// Direct-import formal verification of Treasury purchasing rules (`./+service.ts`).
import { invoiceFindings, paymentDay, poStatus, urgentPayment } from './+service.ts';

type DayCase = '2026-06-16' | '2026-06-19' | '2026-06-17'; // Tue, Fri, Wed
type QtyCase = '0' | '50' | '100' | '110';

let dayCase: DayCase = '2026-06-16';
let qtyCase: QtyCase = '0';
let cancelled = false;

export function setPurchasingCase(day: DayCase, qty: QtyCase, isCancelled: boolean) {
	dayCase = day;
	qtyCase = qty;
	cancelled = isCancelled;
}

/** Payment day classification (Tue urgent, Fri regular, other rejected), PO status, and invoice matching stay sound. */
export function purchasingRulesSound() {
	if (dayCase === '2026-06-16' && (!paymentDay(dayCase) || !urgentPayment(dayCase))) return false;
	if (dayCase === '2026-06-19' && (!paymentDay(dayCase) || urgentPayment(dayCase))) return false;
	if (dayCase === '2026-06-17' && (paymentDay(dayCase) || urgentPayment(dayCase))) return false;

	const lines = [
		{ id: 'l1', item: 'Steel', quantity: '100', amount: '1000.00', invoiced_quantity: qtyCase }
	];
	const status = poStatus({ is_cancelled: cancelled, lines });
	if (cancelled && status !== 'cancelled') return false;
	if (!cancelled) {
		if (qtyCase === '0' && status !== 'open') return false;
		if (qtyCase === '50' && status !== 'partly_invoiced') return false;
		if (qtyCase === '100' && status !== 'invoiced') return false;
		if (qtyCase === '110' && status !== 'over_invoiced') return false;
	}

	const findings = invoiceFindings(
		{
			invoice_number: 'INV-1',
			currency: 'USD',
			amount: '1000.00',
			lines: [{ po_line: 'l1', quantity: '100', amount: '1000.00' }]
		},
		{ currency: 'USD', supplier: 's1', lines },
		{ supplier: 's1', amount: '1000.00', invoiced: '1000.00' }
	);
	if (qtyCase === '110') return findings.some((f) => f.key === 'finding.quantity');
	return findings.length === 0;
}
