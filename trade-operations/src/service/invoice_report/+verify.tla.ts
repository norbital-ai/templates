// Direct-import formal verification of `src/service/invoice_report/+service.ts`.
// Proves:
// 1. Invoice status classification (draft/open/overdue/settled/void) and non-negative balance clamping.
// 2. Voided invoices contribute zero to currency totals; 0 <= overdueTotal <= openTotal <= invoicedTotal.
// 3. Contract-to-settlement master ledger links SO lines to PO pricing/dates, invoices, receipts, duty, and gross profit.
import {
	DECIMAL_ZERO,
	PlainDate,
	addDecimal,
	cmpDecimal,
	parseDecimalUnsafe,
	type Id
} from '@norbital-ai/fuselage/pure';
import {
	buildContractSettlementLedger,
	buildInvoiceReport,
	type InvoiceDirectionFilter,
	type InvoiceStatusFilter
} from './+service.ts';

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

let directionFilter: InvoiceDirectionFilter = 'all';
let statusFilter: InvoiceStatusFilter = 'all';

export function setInvoiceFilter(dir: InvoiceDirectionFilter, st: InvoiceStatusFilter) {
	directionFilter = dir;
	statusFilter = st;
}

/** Finance invoice totals and unified contract-to-settlement ledger maintain strict accounting invariants. */
export function invoiceReportAndLedgerSound() {
	const today = PlainDate.make('2026-06-20');
	const tx1 = testId<'transactions'>('inv-1');
	const tx2 = testId<'transactions'>('inv-2');
	const tx3 = testId<'transactions'>('inv-3');
	const poInv = testId<'transactions'>('pinv-1');
	const soId = testId<'orders'>('so-1');
	const poId = testId<'orders'>('po-1');
	const soLine = testId<'order_lines'>('sol-1');
	const soLine2 = testId<'order_lines'>('sol-2');
	const poLine = testId<'order_lines'>('pol-1');
	const prod = testId<'products'>('p-1');

	const report = buildInvoiceReport({
		transactions: [
			{
				id: tx1,
				kind: 'invoice',
				reference: 'INV-001',
				status: 'issued',
				issued_on: PlainDate.make('2026-06-01'),
				due_on: PlainDate.make('2026-06-10'),
				currency: 'CNY',
				total: '1000.00',
				order: {
					id: soId,
					number: 'TR-2026-0001',
					direction: 'sales',
					party_name: 'Buyer Co',
					owner_name: 'Alice',
					currency: 'CNY'
				}
			},
			{
				id: tx2,
				kind: 'invoice',
				reference: 'INV-002',
				status: 'void',
				issued_on: PlainDate.make('2026-06-02'),
				due_on: PlainDate.make('2026-06-12'),
				currency: 'CNY',
				total: '500.00',
				order: {
					id: soId,
					number: 'TR-2026-0001',
					direction: 'sales',
					party_name: 'Buyer Co',
					owner_name: 'Alice',
					currency: 'CNY'
				}
			},
			{
				id: tx3,
				kind: 'invoice',
				reference: 'PINV-001',
				status: 'issued',
				issued_on: PlainDate.make('2026-06-05'),
				due_on: PlainDate.make('2026-06-25'),
				currency: 'CNY',
				total: '700.00',
				order: {
					id: poId,
					number: 'TR-2026-0002',
					direction: 'purchasing',
					party_name: 'Supplier Co',
					owner_name: 'Bob',
					currency: 'CNY'
				}
			}
		],
		payments: [
			{
				invoice: tx1,
				kind: 'receipt',
				amount: '400.00',
				settled_on: PlainDate.make('2026-06-11'),
				received_on: PlainDate.make('2026-06-11'),
				active: true
			},
			{
				invoice: tx3,
				kind: 'payment',
				amount: '700.00',
				settled_on: PlainDate.make('2026-06-12'),
				active: true
			}
		],
		today,
		direction: directionFilter,
		status: statusFilter
	});

	for (const row of report.rows) {
		if (directionFilter !== 'all' && row.direction !== directionFilter) return false;
		if (statusFilter === 'void' && row.invoiceStatus !== 'void') return false;
		if (statusFilter === 'overdue' && row.invoiceStatus !== 'overdue') return false;
		if (statusFilter === 'settled' && row.invoiceStatus !== 'settled') return false;
		if (statusFilter === 'open' && row.invoiceStatus !== 'open' && row.invoiceStatus !== 'overdue')
			return false;
		if (cmpDecimal(parseDecimalUnsafe(row.open), DECIMAL_ZERO) < 0) return false;
		if (
			row.invoiceStatus === 'void' &&
			cmpDecimal(parseDecimalUnsafe(row.open), DECIMAL_ZERO) !== 0
		)
			return false;
	}
	for (const tot of report.totals) {
		const inv = parseDecimalUnsafe(tot.invoicedTotal);
		const open = parseDecimalUnsafe(tot.openTotal);
		const ov = parseDecimalUnsafe(tot.overdueTotal);
		if (cmpDecimal(open, DECIMAL_ZERO) < 0 || cmpDecimal(open, inv) > 0) return false;
		if (cmpDecimal(ov, DECIMAL_ZERO) < 0 || cmpDecimal(ov, open) > 0) return false;
	}
	// Void invoice must never enter totals.
	if (directionFilter === 'sales' && statusFilter === 'void' && report.totals.length !== 0)
		return false;

	const ledger = buildContractSettlementLedger({
		orders: [
			{
				id: soId,
				number: 'TR-2026-0001',
				direction: 'sales',
				ordered_on: PlainDate.make('2026-05-28'),
				estimated_delivery_date: PlainDate.make('2026-06-05'),
				currency: 'CNY',
				party_order_no: 'CUST-PO-9',
				owner_name: 'Alice',
				logistics_fee: '100.01',
				other_freight: '50.00',
				acceptance_discount_fee: '90.00',
				trade: { kind: 'domestic' },
				kingdee: { reference: 'SEORD001', exchange_rate: '1' },
				party: { name: 'Buyer Co', related_party: false },
				payment_terms: { name: 'Net 30' },
				logistics_handler: { name: 'Leo' },
				lines: [
					{
						id: soLine,
						product: prod,
						product_name: 'Resin A',
						product_spec: 'Grade-1',
						unit: 'kg',
						quantity: '1000.000',
						unit_price: '10.0000',
						net: '8849.56',
						tax: '1150.44',
						total: '10000.00',
						packaging: { name: '25kg Bag' },
						group: {
							estimated_delivery_date: PlainDate.make('2026-06-05'),
							arrived_on: PlainDate.make('2026-06-06')
						},
						product_detail: { category: 'PE', brand_en: null, brand: { name: 'BrandX' } },
						purchase_order_no: 'POORD002',
						purchase_order: {
							id: poId,
							number: 'TR-2026-0002',
							ordered_on: PlainDate.make('2026-05-20'),
							party_name: 'Supplier Co',
							party_order_no: 'SUP-C-1',
							currency: 'USD',
							tax_inclusive: false,
							estimated_fx_rate: '7.200000',
							kingdee: { reference: 'POORD002', exchange_rate: '7.100000' },
							payment_terms: { name: 'TT' },
							lines: [
								{
									id: poLine,
									product: prod,
									quantity: '3000.000',
									unit: 'kg',
									unit_price: '1.0000',
									tax_rate: '13.00',
									net: '3000.00',
									tax: '390.00',
									total: '3390.00',
									currency: 'USD'
								}
							],
							transactions: [
								{
									id: poInv,
									kind: 'invoice',
									reference: 'PINV-001',
									status: 'issued',
									issued_on: PlainDate.make('2026-06-05'),
									total: '3390.00'
								}
							]
						},
						purchase_order_line: {
							id: poLine,
							product: prod,
							quantity: '3000.000',
							unit: 'kg',
							unit_price: '1.0000',
							tax_rate: '13.00',
							net: '3000.00',
							tax: '390.00',
							total: '3390.00',
							currency: 'USD'
						}
					},
					{
						id: soLine2,
						product: prod,
						product_name: 'Resin A',
						product_spec: 'Grade-1',
						unit: 'kg',
						quantity: '1000.000',
						unit_price: '10.0000',
						net: '17699.12',
						tax: '2300.88',
						total: '20000.00',
						packaging: { name: '25kg Bag' },
						group: {
							estimated_delivery_date: PlainDate.make('2026-06-05'),
							arrived_on: PlainDate.make('2026-06-06')
						},
						product_detail: { category: 'PE', brand_en: null, brand: { name: 'BrandX' } },
						purchase_order_no: 'POORD002',
						purchase_order: null,
						purchase_order_line: null
					}
				],
				transactions: [
					{
						id: tx1,
						kind: 'invoice',
						reference: 'INV-001',
						status: 'issued',
						issued_on: PlainDate.make('2026-06-01'),
						due_on: PlainDate.make('2026-06-10'),
						total: '30000.00',
						items: [
							{ order_line_id: soLine, quantity: '1000.000' },
							{ order_line_id: soLine2, quantity: '2000.000' }
						]
					}
				]
			}
		],
		payments: [
			{
				invoice: tx1,
				kind: 'receipt',
				amount: '30000.00',
				settled_on: PlainDate.make('2026-06-11'),
				received_on: PlainDate.make('2026-06-11'),
				active: true
			}
		],
		costLines: [
			{
				order_line: soLine,
				order: soId,
				quantity: '1000.000',
				unit: 'kg',
				cost_currency: 'CNY',
				cost: '7500.00',
				margin: '1349.56'
			}
		],
		purchaseDuties: [
			{
				poNumber: 'POORD002',
				duty: '300.00',
				importVat: '1840.71',
				taxPaidOn: PlainDate.make('2026-06-04')
			}
		],
		commissionLines: [
			{ order: soId, status: 'earned', currency: 'CNY', amount: '450.00' },
			{ order: soId, status: 'ineligible', currency: 'CNY', amount: '999.00' }
		],
		financingInterestRatePct: '12.00'
	});

	if (ledger.rows.length !== 2) return false;
	const first = ledger.rows.find((r) => r.$id === soLine);
	const second = ledger.rows.find((r) => r.$id === soLine2);
	if (!first || !second) return false;
	// Exact penny conservation for order-level charges & commission across 1:2 split (33.33 + 66.67 = 100.00)
	const logSum = addDecimal(
		parseDecimalUnsafe(first.logisticsFee ?? '0'),
		parseDecimalUnsafe(second.logisticsFee ?? '0')
	);
	const othSum = addDecimal(
		parseDecimalUnsafe(first.otherFreight ?? '0'),
		parseDecimalUnsafe(second.otherFreight ?? '0')
	);
	const discSum = addDecimal(
		parseDecimalUnsafe(first.acceptanceDiscountFee ?? '0'),
		parseDecimalUnsafe(second.acceptanceDiscountFee ?? '0')
	);
	const commSum = addDecimal(
		parseDecimalUnsafe(first.commission ?? '0'),
		parseDecimalUnsafe(second.commission ?? '0')
	);
	if (cmpDecimal(logSum, parseDecimalUnsafe('100.01')) !== 0) return false;
	if (cmpDecimal(othSum, parseDecimalUnsafe('50.00')) !== 0) return false;
	if (cmpDecimal(discSum, parseDecimalUnsafe('90.00')) !== 0) return false;
	if (cmpDecimal(commSum, parseDecimalUnsafe('450.00')) !== 0) return false;
	return (
		first.contNo === 'SEORD001' &&
		first.poNo === 'POORD002' &&
		first.poDate === PlainDate.make('2026-05-20') &&
		first.arrivedOn === PlainDate.make('2026-06-06') &&
		first.taxPaidDate === PlainDate.make('2026-06-04') &&
		first.estFxRate === '7.200000' &&
		first.estTaxInclUnitPriceRmb !== null &&
		first.estGrossProfit !== null &&
		first.collectionDays === 10 &&
		first.financingInterest !== null &&
		cmpDecimal(parseDecimalUnsafe(first.financingInterest), DECIMAL_ZERO) > 0 &&
		first.receivableBalance === '0.00' &&
		first.customsDuty === '300.00' &&
		first.grossProfit === '1349.56' &&
		first.logPic === 'Leo'
	);
}
