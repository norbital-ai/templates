// Direct-import formal verification of `./+service.ts` (exact penny-conserving expense allocation, payment status, shownLine).
import {
	PlainDate,
	addDecimal,
	cmpDecimal,
	parseDecimalUnsafe,
	DECIMAL_ZERO
} from '@norbital-ai/fuselage/pure';
import {
	allocateExpenses,
	purchasePaymentStatus,
	sharesOffReport,
	shownLine,
	splitKingdeeExpenseLine,
	summarizeExpenses,
	type ExpenseSharePair
} from './+service.ts';

type WeightCase = '1' | '2' | '3';
type PayCode = 0 | 1 | 2;
type InvQty = '5' | '10';

let w1: WeightCase = '1';
let w2: WeightCase = '2';
let inReport2 = true;
let payCode: PayCode = 2;
let invQty: InvQty = '10';

export function setExpenseCase(a: WeightCase, b: WeightCase, keepSecond: boolean) {
	w1 = a;
	w2 = b;
	inReport2 = keepSecond;
}

export function setPaymentCase(code: PayCode, iq: InvQty) {
	payCode = code;
	invQty = iq;
}

/** Expense allocation conserves every single cent across PO lines, duty/VAT splits, and off-report buckets. */
export function expenseAllocationConservesExactCents() {
	const split002 = splitKingdeeExpenseLine(
		{
			expense_id: '20',
			expense_entry_id: '1',
			group_id: 'g1',
			dated_on: '2026-03-01',
			item_code: '002',
			amount: '150.00',
			tax_amount: '110.00'
		},
		2
	);
	const vatPart = split002.find((l) => l.kind === 'import_vat');
	const dutyPart = split002.find((l) => l.kind === 'duty');
	if (!vatPart || !dutyPart || vatPart.amount !== '110.00' || dutyPart.amount !== '40.00') {
		return false;
	}
	const split003 = splitKingdeeExpenseLine(
		{
			expense_id: '21',
			expense_entry_id: '1',
			group_id: 'g1',
			dated_on: '2026-03-01',
			item_code: '003',
			amount: '35.00',
			tax_amount: '0.00'
		},
		2
	);
	if (split003.length !== 1 || split003[0]?.kind !== 'duty' || split003[0]?.amount !== '35.00') {
		return false;
	}

	const reportKeys = new Set<string>(inReport2 ? ['1/1', '2/1'] : ['1/1']);
	const charge = '100.00';
	const summary = summarizeExpenses(
		[
			{
				expense_id: '10',
				expense_entry_id: '1',
				group_id: 'g1',
				dated_on: '2026-03-01',
				kind: 'duty',
				amount: charge
			},
			{
				expense_id: '11',
				expense_entry_id: '1',
				group_id: 'g_missing',
				dated_on: '2026-03-01',
				kind: 'duty',
				amount: '25.00'
			}
		],
		[
			{ group_id: 'g1', order_id: '1', entry_id: '1', weight: w1, in_report: true },
			{ group_id: 'g1', order_id: '2', entry_id: '1', weight: w2, in_report: inReport2 }
		],
		reportKeys
	);
	const s1 = parseDecimalUnsafe(summary.shares.get('1/1')?.duty ?? '0');
	const s2 = parseDecimalUnsafe(summary.shares.get('2/1')?.duty ?? '0');
	const sumAllocated = addDecimal(s1, s2);
	if (cmpDecimal(sumAllocated, parseDecimalUnsafe(charge)) !== 0) return false;
	if (summary.shares.get('1/1')?.tax_paid_on !== '2026-03-01') return false;
	if (summary.notice.unattached_rows !== 1 || summary.notice.unattached_amount !== '25.00')
		return false;

	const pairs: readonly ExpenseSharePair[] = [
		{
			expense_id: '10',
			expense_entry_id: '1',
			kind: 'duty',
			amount: charge,
			order_id: '1',
			entry_id: '1',
			weight: w1
		},
		{
			expense_id: '10',
			expense_entry_id: '1',
			kind: 'duty',
			amount: charge,
			order_id: '2',
			entry_id: '1',
			weight: w2
		}
	];
	const direct = allocateExpenses(pairs, 2);
	const off = sharesOffReport(pairs, direct, reportKeys);
	if (inReport2) return off.rows === 0 && cmpDecimal(off.amount, DECIMAL_ZERO) === 0;
	return off.rows === 1 && cmpDecimal(off.amount, s2) === 0;
}

/** Payment status downgrades paid -> partial when invoiced qty is strictly less than ordered qty, and shownLine scales kg->MT. */
export function paymentStatusAndShownLineSound() {
	const st = purchasePaymentStatus(1, payCode, payCode, invQty, '10', '100');
	if (payCode === 0 && st !== 'unpaid') return false;
	if (payCode === 1 && st !== 'partial') return false;
	if (payCode === 2) {
		if (invQty === '5' && st !== 'partial') return false;
		if (invQty === '10' && st !== 'paid') return false;
	}
	if (purchasePaymentStatus(0, null, null, null, '10') !== 'uninvoiced') return false;
	const shown = shownLine(
		{
			$id: '1',
			order: null,
			order_number: 'PO-1',
			ordered_on: PlainDate.unsafe('2026-03-01'),
			party_name: 'Vendor',
			related_party: false,
			staff_name: 'Buyer',
			model: 'P1',
			product_category: null,
			unit: 'kg',
			quantity: '2000',
			currency: 'SGD',
			net: '4000.00',
			tax: '360.00',
			total: '4360.00',
			moved_qty: '1000',
			unmoved_qty: '1000',
			moved_on: null,
			invoice_numbers: '',
			invoiced_on: null,
			billed_currency: 'SGD',
			invoiced: null,
			paid: null,
			unpaid: null,
			terms: null,
			due_on: null,
			payment: st,
			paid_on: null,
			note: null,
			duty: null,
			import_vat: null
		},
		'en'
	);
	return shown.quantity === '2' && shown.unit === 'MT' && shown.price === '2000.00';
}
