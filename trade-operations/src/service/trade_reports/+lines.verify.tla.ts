// Direct-import formal verification of `./+service.ts` (`latest`, `ordersReportRead`, `orderLines`, `purchaseEntryLines`, `borderNotices`, `mergePurchaseLines`).
import { Instant, PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import type { InstanceId } from '@norbital-ai/fuselage';
import {
	borderNotices,
	latest,
	mergePurchaseLines,
	orderLines,
	ordersReportRead,
	purchaseEntryLines
} from './+service.ts';

type PayMode = 'unpaid' | 'partial' | 'paid';

const D1 = PlainDate.make('2026-06-10');
const D2 = PlainDate.make('2026-06-15');

let payMode: PayMode = 'partial';
let hasBorderVat = true;
let coveredLedger = false;

export function setLinesCase(p: PayMode, vat: boolean, covered: boolean) {
	payMode = p;
	hasBorderVat = vat;
	coveredLedger = covered;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

const isTestInstanceId = <D extends string>(raw: string): raw is InstanceId<D> => raw.length > 0;
const testInstanceId = <D extends string>(raw: string): InstanceId<D> => {
	if (!isTestInstanceId<D>(raw)) throw new RangeError('Empty test instance id');
	return raw;
};

/** Invoice proration across order lines conserves invoice total/paid cents, import VAT subtracts invoice VAT, and merge ordering is deterministic. */
export function orderAndPurchaseListingLinesSound() {
	if (latest([null, D1, D2]) !== D2 || latest([null]) !== null) return false;

	const s1 = testInstanceId<'kingdee'>('s1');
	const o1 = testId<'orders'>('o1');
	const l1 = testId<'order_lines'>('l1');
	const l2 = testId<'order_lines'>('l2');
	const p1 = testId<'products'>('p1');
	const pt1 = testId<'parties'>('pt1');
	const set1 = testId<'settlements'>('set1');
	const inv1 = testId<'transactions'>('inv1');

	const spec = ordersReportRead('purchasing', { from: D1, to: D2 }, coveredLedger ? [s1] : []);
	if (coveredLedger && !('or' in spec.where)) return false;

	const paidAmt = payMode === 'unpaid' ? '0.00' : payMode === 'partial' ? '50.00' : '100.00';
	const lines = orderLines(
		[
			{
				id: o1,
				revision: 1,
				direction: 'purchasing',
				ledger: s1,
				linked: true,
				voided: false,
				number: 'PO-1',
				ordered_on: D1,
				currency: 'CNY',
				owner_name: 'Buyer',
				contract_remarks: null,
				party: { id: pt1, revision: 1, name: 'Supp', related_party: false },
				payment_terms: { id: set1, revision: 1, name: 'Net 30' },
				lines: [
					{
						id: l1,
						revision: 1,
						product: p1,
						product_name: 'Resin A',
						product_spec: 'RA-1',
						unit: 't',
						quantity: '1',
						net: '30.00',
						tax: '3.33',
						total: '33.33',
						shipped_quantity: '1'
					},
					{
						id: l2,
						revision: 1,
						product: p1,
						product_name: 'Resin A',
						product_spec: 'RA-2',
						unit: 't',
						quantity: '2',
						net: '60.00',
						tax: '6.67',
						total: '66.67',
						shipped_quantity: '2'
					}
				],
				transactions: [
					{
						id: inv1,
						revision: 1,
						kind: 'invoice',
						status: 'issued',
						reference: 'INV-1',
						issued_on: D2,
						due_on: D2,
						total: '100.00',
						items: [
							{
								order_line_id: l1,
								product_name: 'Resin A',
								quantity: '1',
								unit: 't',
								net_amount: '30.00'
							},
							{
								order_line_id: l2,
								product_name: 'Resin A',
								quantity: '2',
								unit: 't',
								net_amount: '60.00'
							}
						]
					}
				]
			}
		],
		new Map([[p1, 'Polymer']]),
		payMode === 'unpaid' ? [] : [{ invoice: inv1, amount: paidAmt, settled_on: D2 }]
	);
	if (lines.length !== 2) return false;
	const [first, second] = lines;
	if (!first || !second) return false;
	if (first.invoiced !== '33.33' || second.invoiced !== '66.67') return false;
	if (first.payment !== payMode || second.payment !== payMode) return false;

	const entryLines = purchaseEntryLines(
		[
			{
				id: testId<'source_purchase_orders'>('spo1'),
				revision: 1,
				source: s1,
				period: '2026-06',
				currency: 'CNY',
				expense_notice: null,
				observed_at: Instant.make('2026-06-15T00:00:00.000Z'),
				created_at: Instant.make('2026-06-15T00:00:00.000Z'),
				created_by: null,
				updated_at: Instant.make('2026-06-15T00:00:00.000Z'),
				updated_by: null,
				entries: [
					{
						order_id: '100',
						entry_id: '1',
						order_number: 'PO-2',
						ordered_on: D2,
						supplier_id: 'SUP1',
						supplier_name: 'Overseas',
						product_category: 'Polymer',
						product_spec: 'RA-1',
						unit: 't',
						quantity: '5',
						currency: 'USD',
						unit_price: '100',
						exchange_rate: '7',
						amount: '500.00',
						amount_base: '3500.00',
						received_qty: '2',
						last_received_on: D2,
						invoice_numbers: 'PINV-1',
						invoiced_on: D2,
						invoiced_qty: '5',
						invoice_amount: '113.00',
						duty: '10.00',
						vat_amount: hasBorderVat ? '20.00' : '13.00',
						net_amount: '100.00',
						settlement: 'Net 30',
						due_on: D2,
						paid_amount: '113.00',
						paid_on: D2,
						payment_status: 'paid',
						note: null
					}
				]
			}
		],
		{ from: D1, to: D2 },
		new Set([`${s1}:SUP1`]),
		new Map()
	);
	if (entryLines.length !== 1) return false;
	const poLine = entryLines[0];
	if (!poLine || !poLine.related_party || poLine.unmoved_qty !== '3.000') return false;
	if (hasBorderVat && poLine.import_vat !== '7.00') return false;
	if (!hasBorderVat && poLine.import_vat !== null) return false;

	const notices = borderNotices([
		{
			currency: 'CNY',
			expense_notice: {
				unattached_rows: 1,
				unattached_amount: '12.00',
				before_start_rows: 0,
				before_start_amount: '0.00'
			}
		}
	]);
	const merged = mergePurchaseLines(entryLines, lines);
	return notices.length === 1 && merged.length === 3 && merged[0]?.order_number === 'PO-2';
}
