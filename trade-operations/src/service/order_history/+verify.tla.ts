// Direct-import formal verification of Trade Operations `src/service/order_history/+service.ts`.
// Proves logistics/commercial amendment fail-closed allowlist and order financial ledger balance conservation.
import { PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import { buildOrderFinancialLedger, isCommercialAmendmentField } from './+service.ts';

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

export function setHistoryCase(s: InvStatus, p: PayMode, cn: boolean) {
	invStatus = s;
	payMode = p;
	hasCreditNote = cn;
}

/** Commercial field allowlist fails closed and ledger net/settled/open identities hold across every case. */
export function orderFinancialLedgerSound() {
	if (isCommercialAmendmentField('数量') || isCommercialAmendmentField('quantity')) return false;
	if (!isCommercialAmendmentField('单价') || !isCommercialAmendmentField('unknown_custom_field')) {
		return false;
	}

	const inv1 = testId<'transactions'>('tx-inv-1');
	const invCn = testId<'transactions'>('tx-cn-1');
	const pay1 = testId<'source_payments'>('pay-1');
	const pay2 = testId<'source_payments'>('pay-2');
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
								}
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
	const net = Number(s.invoicedNet);
	const settled = Number(s.totalSettled);
	const open = Number(s.openBalance);

	if (Math.abs(net - (gross - cn)) > 1e-6) return false;
	if (Math.abs(open - (net - settled)) > 1e-6) return false;
	if (invStatus === 'issued' && payMode === 'full_with_offset' && Math.abs(open) > 1e-6)
		return false;
	if (invStatus === 'void' && gross !== 0) return false;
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

	const invRow = ledger.rows.find((r) => r.id === `inv:${inv1}`);
	if (!invRow || invRow.state === 'unmatched') return false;
	if (invStatus === 'void') return invRow.state === 'void' && invRow.open === null;
	if (payMode === 'full_with_offset') return invRow.state === 'settled';
	if (payMode === 'partial') return invRow.state === 'part';
	return invRow.state === 'open';
}
