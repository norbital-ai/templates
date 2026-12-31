// Direct-import formal verification of Trade Operations `src/service/order_history/+service.ts`.
// Proves logistics/commercial amendment fail-closed allowlist, credit/debit invoice classification,
// and order financial ledger balance conservation across invoices, credit notes, debit notes, and settlements.
import { PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import {
	buildOrderFinancialLedger,
	classifyInvoiceDocument,
	isCommercialAmendmentField
} from './+service.ts';

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

type InvStatus = 'issued' | 'void';
type PayMode = 'none' | 'partial' | 'full_with_offset' | 'foreign';

let invStatus: InvStatus = 'issued';
let payMode: PayMode = 'none';
let hasCreditNote = false;
let hasDebitNote = false;

export function setHistoryCase(s: InvStatus, p: PayMode, cn: boolean, dn: boolean) {
	invStatus = s;
	payMode = p;
	hasCreditNote = cn;
	hasDebitNote = dn;
}

/** Commercial field allowlist fails closed, classification is disjoint, and ledger net/settled/open identities hold across every case. */
export function orderFinancialLedgerSound() {
	if (isCommercialAmendmentField('数量') || isCommercialAmendmentField('quantity')) return false;
	if (!isCommercialAmendmentField('单价') || !isCommercialAmendmentField('unknown_custom_field')) {
		return false;
	}

	// Direct classification proofs: normal invoice, red credit note, negative credit note,
	// invoice-linked debit note, price-only zero-qty debit note, and mixed-line normal invoice.
	if (
		classifyInvoiceDocument({ total: '100.00', items: [{ quantity: '10.000' }] }) !== 'invoice' ||
		classifyInvoiceDocument({ credit_note: true, total: '20.00' }) !== 'credit_note' ||
		classifyInvoiceDocument({ total: '-20.00', debit_note: true }) !== 'credit_note' ||
		classifyInvoiceDocument({ debit_note: true, total: '15.00', original_invoice: 'INV-1' }) !==
			'debit_note' ||
		classifyInvoiceDocument({ total: '15.00', original_invoice: 'INV-1' }) !== 'debit_note' ||
		classifyInvoiceDocument({ total: '15.00', items: [{ quantity: '0.000' }] }) !== 'debit_note' ||
		classifyInvoiceDocument({
			total: '115.00',
			items: [{ quantity: '10.000' }, { quantity: '0.000' }]
		}) !== 'invoice'
	) {
		return false;
	}

	const inv1 = testId<'transactions'>('tx-inv-1');
	const invCn = testId<'transactions'>('tx-cn-1');
	const invDn = testId<'transactions'>('tx-dn-1');
	const pay1 = testId<'source_payments'>('pay-1');
	const pay2 = testId<'source_payments'>('pay-2');
	const payDn = testId<'source_payments'>('pay-dn-1');
	const d1 = PlainDate.make('2026-04-05');
	const d2 = PlainDate.make('2026-04-10');

	const ledger = buildOrderFinancialLedger({
		orderCurrency: 'CNY',
		transactions: [
			{
				id: inv1,
				kind: 'invoice',
				reference: 'INV-1',
				status: invStatus,
				issued_on: d1,
				due_on: d2,
				total: '100.00',
				currency: 'CNY',
				items: []
			},
			...(hasCreditNote
				? [
						{
							id: invCn,
							kind: 'invoice' as const,
							reference: 'CN-1',
							status: 'issued' as const,
							credit_note: true,
							original_invoice: 'INV-1',
							issued_on: d2,
							due_on: null,
							total: '-20.00',
							currency: 'CNY',
							items: []
						}
					]
				: []),
			...(hasDebitNote
				? [
						{
							id: invDn,
							kind: 'invoice' as const,
							reference: 'DN-1',
							status: invStatus,
							debit_note: true,
							original_invoice: 'INV-1',
							issued_on: d2,
							due_on: d2,
							total: '15.00',
							currency: 'CNY',
							items: [
								{
									order_line_id: '',
									product_name: 'Price adjustment',
									unit: 'KG',
									lot_number: null,
									delivery: null,
									quantity: '0.000',
									net_amount: '15.00'
								}
							]
						}
					]
				: [])
		],
		payments:
			payMode === 'none'
				? []
				: payMode === 'partial'
					? [
							{
								id: pay1,
								kind: 'receipt',
								reference: 'REC-1',
								offset_against: null,
								settled_on: d2,
								amount: '40.00',
								currency: 'CNY',
								invoice: inv1,
								active: true
							}
						]
					: payMode === 'full_with_offset'
						? [
								{
									id: pay1,
									kind: 'receipt',
									reference: 'REC-1',
									offset_against: null,
									settled_on: d2,
									amount: hasCreditNote ? '80.00' : '70.00',
									currency: 'CNY',
									invoice: inv1,
									active: true
								},
								{
									id: pay2,
									kind: 'offset',
									reference: 'OFF-1',
									offset_against: hasCreditNote ? 'CN-1' : 'CN-EXTERNAL',
									settled_on: d2,
									amount: hasCreditNote ? '20.00' : '30.00',
									currency: 'CNY',
									invoice: inv1,
									active: true
								},
								...(hasDebitNote
									? [
											{
												id: payDn,
												kind: 'receipt' as const,
												reference: 'REC-DN-1',
												offset_against: null,
												settled_on: d2,
												amount: '15.00',
												currency: 'CNY',
												invoice: invDn,
												active: true
											}
										]
									: [])
							]
						: [
								{
									id: pay1,
									kind: 'receipt',
									reference: 'REC-USD',
									offset_against: null,
									settled_on: d2,
									amount: '10.00',
									currency: 'USD',
									invoice: null,
									active: true
								}
							]
	});

	const s = ledger.summary;
	const gross = Number(s.invoicedGross);
	const cn = Number(s.creditNotes);
	const dn = Number(s.debitNotes);
	const net = Number(s.invoicedNet);
	const settled = Number(s.totalSettled);
	const open = Number(s.openBalance);

	if (Math.abs(net - (gross + dn - cn)) > 1e-6) return false;
	if (Math.abs(open - (net - settled)) > 1e-6) return false;
	if (invStatus === 'issued' && payMode === 'full_with_offset' && Math.abs(open) > 1e-6)
		return false;
	if (invStatus === 'void' && (gross !== 0 || dn !== 0)) return false;
	if (payMode === 'foreign' && !s.hasForeignCurrency) return false;

	if (hasCreditNote) {
		const cnRow = ledger.rows.find((r) => r.id === `inv:${invCn}`);
		if (
			!cnRow ||
			cnRow.rowKind !== 'credit_note' ||
			cnRow.originalInvoice !== 'INV-1' ||
			cnRow.docStatus !== 'issued' ||
			!cnRow.amount.startsWith('-')
		) {
			return false;
		}
	}

	if (hasDebitNote) {
		const dnRow = ledger.rows.find((r) => r.id === `inv:${invDn}`);
		if (!dnRow || dnRow.rowKind !== 'debit_note' || dnRow.originalInvoice !== 'INV-1') {
			return false;
		}
		if (invStatus === 'void' && (dnRow.state !== 'void' || dnRow.open !== null)) return false;
		if (invStatus === 'issued' && payMode === 'full_with_offset' && dnRow.state !== 'settled')
			return false;
		if (invStatus === 'issued' && payMode !== 'full_with_offset' && dnRow.state !== 'open')
			return false;
	}

	const invRow = ledger.rows.find((r) => r.id === `inv:${inv1}`);
	if (!invRow || invRow.state === 'unmatched') return false;
	if (invStatus === 'void') return invRow.state === 'void' && invRow.open === null;
	if (payMode === 'full_with_offset') return invRow.state === 'settled';
	if (payMode === 'partial') return invRow.state === 'part';
	return invRow.state === 'open';
}
