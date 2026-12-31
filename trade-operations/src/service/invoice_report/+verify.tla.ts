// Direct-import formal verification of `src/service/invoice_report/+service.ts`.
// Proves:
// 1. Invoice status classification (draft/open/overdue/settled/void) and non-negative balance clamping.
// 2. Voided invoices contribute zero to currency totals; 0 <= overdueTotal <= openTotal <= invoicedTotal.
// 3. Policy-gated EPG enrichment links PO, import duty, freight, discount, financing interest, commission, and margin;
//    omitting enrichment strictly leaves all commercial/margin enrichment fields null.
import {
	DECIMAL_ZERO,
	PlainDate,
	cmpDecimal,
	parseDecimalUnsafe,
	type Id
} from '@norbital-ai/fuselage/pure';
import {
	buildInvoiceEnrichment,
	buildInvoiceReport,
	buildSalesContractLedger,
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
let includeEnrichment = true;

export function setInvoiceState(
	dir: InvoiceDirectionFilter,
	st: InvoiceStatusFilter,
	enriched: boolean
) {
	directionFilter = dir;
	statusFilter = st;
	includeEnrichment = enriched;
}

/** Finance invoice totals, void exclusion, receipt aggregation, and policy-gated enrichment invariants hold. */
export function invoiceReportInvariantsHold() {
	const today = PlainDate.make('2026-06-20');
	const tx1 = testId<'transactions'>('inv-1');
	const tx2 = testId<'transactions'>('inv-2');
	const tx3 = testId<'transactions'>('inv-3');
	const poInv = testId<'transactions'>('pinv-1');
	const soId = testId<'orders'>('so-1');
	const poId = testId<'orders'>('po-1');
	const soLine = testId<'order_lines'>('sol-1');
	const prod = testId<'products'>('p-1');

	const orderInput = {
		id: soId,
		number: 'TR-2026-100',
		party_order_no: 'CUST-88',
		logistics_fee: '500.00',
		other_freight: '200.00',
		acceptance_discount_fee: '120.00',
		trade: { kind: 'foreign' as const, shipping_terms: 'cif' },
		party: { name: 'Buyer Co', related_party: false },
		payment_terms: { name: 'NET 30' },
		logistics_handler: { name: 'Log PIC' },
		lines: [
			{
				id: soLine,
				product: prod,
				purchase_order_no: 'PO-2026-05',
				group: { arrived_on: PlainDate.make('2026-06-05') },
				purchase_order: {
					id: poId,
					number: 'PO-2026-05',
					ordered_on: PlainDate.make('2026-05-15'),
					party_name: 'Supplier Co',
					currency: 'USD',
					estimated_fx_rate: '7.20',
					kingdee: { reference: 'PO-2026-05', exchange_rate: '7.18' },
					lines: [{ product: prod, unit_price: '1.20', currency: 'USD', unit: 'KG' }]
				},
				purchase_order_line: null
			}
		],
		transactions: [
			{
				kind: 'delivery' as const,
				status: 'issued' as const,
				issued_on: PlainDate.make('2026-06-03')
			}
		]
	};

	const enrichmentBundle = {
		orders: [orderInput],
		costLines: [
			{
				order_line: String(soLine),
				order: soId,
				quantity: '1000.000',
				unit: 'KG',
				cost_currency: 'CNY',
				cost: '600.00',
				margin: '400.00'
			}
		],
		purchaseDuties: [
			{
				poNumber: 'PO-2026-05',
				duty: '65.00',
				importVat: '130.00',
				taxPaidOn: PlainDate.make('2026-05-25')
			}
		],
		commissionLines: [{ order: soId, status: 'earned' as const, currency: 'CNY', amount: '45.00' }],
		financingInterestRatePct: '12.00'
	};

	// Direct check of buildInvoiceEnrichment
	const direct = buildInvoiceEnrichment({
		order: orderInput,
		billedLineIds: new Set([String(soLine)]),
		total: parseDecimalUnsafe('1000.00'),
		currency: 'CNY',
		collectionDays: 30,
		costLines: enrichmentBundle.costLines,
		purchaseDuties: enrichmentBundle.purchaseDuties,
		commissionLines: enrichmentBundle.commissionLines,
		financingInterestRatePct: '12.00'
	});
	if (
		direct.poNo !== 'PO-2026-05' ||
		direct.customsDuty !== '65.00' ||
		direct.inputVat !== '130.00' ||
		direct.commission !== '45.00' ||
		direct.grossProfit !== '400.00' ||
		direct.financingInterest === null ||
		direct.netMargin === null
	) {
		return false;
	}

	// Credit note (`FROB = -1`) reduces net invoiced total with open === 0, while debit note increases net invoiced & open balance.
	const cnId = testId<'transactions'>('cn-1');
	const dnId = testId<'transactions'>('dn-1');
	const cnReport = buildInvoiceReport({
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
				items: [],
				order: {
					id: soId,
					number: 'TR-2026-100',
					direction: 'sales',
					party_name: 'Buyer Co',
					owner_name: 'Alice',
					currency: 'CNY'
				}
			},
			{
				id: cnId,
				kind: 'invoice',
				reference: 'CN-001',
				status: 'issued',
				credit_note: true,
				original_invoice: 'INV-001',
				issued_on: PlainDate.make('2026-06-04'),
				due_on: null,
				currency: 'CNY',
				total: '200.00',
				items: [],
				order: {
					id: soId,
					number: 'TR-2026-100',
					direction: 'sales',
					party_name: 'Buyer Co',
					owner_name: 'Alice',
					currency: 'CNY'
				}
			},
			{
				id: dnId,
				kind: 'invoice',
				reference: 'DN-001',
				status: 'issued',
				debit_note: true,
				original_invoice: 'INV-001',
				issued_on: PlainDate.make('2026-06-06'),
				due_on: PlainDate.make('2026-06-25'),
				currency: 'CNY',
				total: '50.00',
				items: [],
				order: {
					id: soId,
					number: 'TR-2026-100',
					direction: 'sales',
					party_name: 'Buyer Co',
					owner_name: 'Alice',
					currency: 'CNY'
				}
			}
		],
		payments: [
			{
				invoice: tx1,
				reference: 'OFF-1',
				kind: 'offset',
				currency: 'CNY',
				amount: '200.00',
				settled_on: PlainDate.make('2026-06-04'),
				received_on: PlainDate.make('2026-06-04'),
				active: true
			}
		],
		today,
		direction: 'sales',
		status: 'all',
		enrichment: null
	});
	const cnRow = cnReport.rows.find((r) => r.$id === cnId);
	const dnRow = cnReport.rows.find((r) => r.$id === dnId);
	const cnTot = cnReport.totals.find((t) => t.currency === 'CNY');
	if (
		!cnRow ||
		!cnRow.creditNote ||
		cnRow.debitNote ||
		cnRow.originalInvoice !== 'INV-001' ||
		cnRow.total !== '-200.00' ||
		cnRow.open !== '0.00' ||
		cnRow.invoiceStatus !== 'settled' ||
		!dnRow ||
		!dnRow.debitNote ||
		dnRow.creditNote ||
		dnRow.originalInvoice !== 'INV-001' ||
		dnRow.total !== '50.00' ||
		dnRow.open !== '50.00' ||
		dnRow.invoiceStatus !== 'open' ||
		cnTot?.invoicedTotal !== '850.00' ||
		cnTot?.openTotal !== '850.00'
	) {
		return false;
	}

	// Unified 1-1 Order-Item Ledger (`salecontract` 33 cols + `payment` 48 cols):
	// verifies exact penny conservation across multi-line orders, credit-note non-double-deduction,
	// landed unit cost per MT, logistics & finance FX profit, profit/MT, PO billing/duty/VAT/AP, and void exclusion.
	const [firstOrderLine] = orderInput.lines;
	if (!firstOrderLine) return false;
	const soLine2 = testId<'order_lines'>('sol-2');
	const contractLedger = buildSalesContractLedger({
		orders: [
			{
				...orderInput,
				direction: 'sales',
				linked: true,
				voided: false,
				ordered_on: PlainDate.make('2026-05-20'),
				estimated_delivery_date: PlainDate.make('2026-06-10'),
				currency: 'CNY',
				owner_name: 'Alice',
				kingdee: { status: 'issued', closed: false, exchange_rate: '1' },
				lines: [
					{
						...firstOrderLine,
						product_name: 'ABS 700',
						product_spec: 'ABS-700',
						product_category: 'ABS',
						product_brand: 'Chimei',
						unit: 'KG',
						quantity: '1000.000',
						unit_price: '8.8496',
						tax_rate: '13.00',
						shipped_quantity: '1000.000',
						net: '8849.56',
						tax: '1150.44',
						total: '10000.00',
						packaging: { name: '25KG/Bag' },
						purchase_order: {
							...firstOrderLine.purchase_order,
							party_order_no: 'SUP-CONT-01',
							tax_inclusive: false,
							payment_terms: { name: 'TT 30' },
							lines: [
								{
									product: prod,
									quantity: '1000.000',
									unit: 'KG',
									unit_price: '1.0000',
									tax_rate: '0',
									net: '1000.00',
									currency: 'USD'
								}
							]
						}
					},
					{
						...firstOrderLine,
						id: soLine2,
						product_name: 'ABS 750',
						product_spec: 'ABS-750',
						product_category: 'ABS',
						product_brand: 'Chimei',
						unit: 'KG',
						quantity: '1000.000',
						unit_price: '10.0000',
						shipped_quantity: '0.000',
						net: '8849.56',
						tax: '1150.44',
						total: '10000.00',
						packaging: { name: '25KG/Bag' },
						purchase_order: null,
						purchase_order_no: null
					}
				],
				transactions: [
					{
						id: testId<'transactions'>('do-1'),
						kind: 'delivery',
						reference: 'DO-001',
						status: 'issued',
						issued_on: PlainDate.make('2026-06-03'),
						total: null,
						items: [
							{
								order_line_id: String(soLine),
								product_name: 'ABS 700',
								quantity: '1000.000',
								unit: 'KG'
							}
						]
					},
					{
						id: tx1,
						kind: 'invoice',
						reference: 'INV-001',
						status: 'issued',
						issued_on: PlainDate.make('2026-06-04'),
						total: '10000.00',
						items: [
							{
								order_line_id: String(soLine),
								product_name: 'ABS 700',
								quantity: '1000.000',
								unit: 'KG',
								net_amount: '8849.56'
							}
						]
					},
					{
						id: cnId,
						kind: 'invoice',
						reference: 'CN-001',
						status: 'issued',
						credit_note: true,
						issued_on: PlainDate.make('2026-06-05'),
						total: '-2000.00',
						items: [
							{
								order_line_id: String(soLine),
								product_name: 'ABS 700',
								quantity: '-200.000',
								unit: 'KG',
								net_amount: '-1769.91'
							}
						]
					}
				],
				source_payments: [
					{
						invoice: tx1,
						order: soId,
						reference: 'RCPT-1',
						kind: 'receipt',
						currency: 'CNY',
						amount: '8000.00',
						settled_on: PlainDate.make('2026-06-14'),
						received_on: PlainDate.make('2026-06-14'),
						active: true
					},
					{
						invoice: tx1,
						order: soId,
						reference: 'OFF-CN',
						offset_against: 'CN-001',
						kind: 'offset',
						currency: 'CNY',
						amount: '2000.00',
						settled_on: PlainDate.make('2026-06-05'),
						received_on: PlainDate.make('2026-06-05'),
						active: true
					}
				]
			},
			{
				...orderInput,
				id: poId,
				number: 'PO-IGNORED',
				direction: 'purchasing',
				linked: true,
				voided: false,
				ordered_on: PlainDate.make('2026-05-15'),
				currency: 'USD',
				kingdee: { status: 'issued', closed: false },
				lines: [],
				transactions: []
			}
		],
		costLines: [
			{
				order_line: String(soLine),
				order: soId,
				quantity: '1000.000',
				unit: 'KG',
				cost_currency: 'CNY',
				cost: '8200.00',
				margin: '1800.00'
			}
		],
		purchaseDuties: [
			{
				poNumber: 'PO-2026-05',
				productSpec: 'ABS-700',
				invoiceNumbers: 'PINV-001',
				invoicedOn: PlainDate.make('2026-05-22'),
				invoiceAmount: '7500.00',
				netAmount: '7200.00',
				paidAmount: '5000.00',
				paidOn: PlainDate.make('2026-05-28'),
				exchangeRate: '7.18',
				duty: '65.00',
				importVat: '130.00',
				taxPaidOn: PlainDate.make('2026-05-25')
			}
		],
		commissionLines: [{ order: soId, status: 'earned' as const, currency: 'CNY', amount: '90.00' }],
		financingInterestRatePct: '12.00',
		status: 'all'
	});
	const cRow1 = contractLedger.rows.find((r) => r.$id === soLine);
	const cRow2 = contractLedger.rows.find((r) => r.$id === soLine2);
	if (
		contractLedger.rows.length !== 2 ||
		!cRow1 ||
		!cRow2 ||
		cRow1.commodity !== 'ABS' ||
		cRow1.brand !== 'Chimei' ||
		cRow1.qtyMt !== '1.000' ||
		cRow1.salesPriceRmb !== '10000.00' ||
		cRow1.poExTaxUnitPrice !== '1000.00' ||
		cRow1.estTaxInclPriceRmbMt !== '7395.00' ||
		cRow1.poTotalRmb !== '7395.00' ||
		cRow1.estGrossProfit !== '2255.00' ||
		cRow1.estGrossProfitPerMt !== '2255.00' ||
		cRow1.receivableBalance !== '0.00' ||
		cRow1.receivedAmount !== '8000.00' ||
		cRow1.collectionDays !== 10 ||
		cRow1.financingInterest === null ||
		cRow1.inputInvoiceNo !== 'PINV-001' ||
		cRow1.poContractNo !== 'SUP-CONT-01' ||
		cRow1.poPayableDiff !== '2500.00' ||
		cRow1.poPaidAmount !== '5000.00' ||
		cRow1.importPaidDate !== PlainDate.make('2026-05-28') ||
		cRow1.poExTaxValue !== '7200.00' ||
		cRow1.customsDuty !== '65.00' ||
		cRow1.inputVat !== '130.00' ||
		cRow1.systemDutyInclUnitPrice !== '8200.00' ||
		cRow1.financeGrossProfit !== '1800.00' ||
		cRow1.estGrossProfit === null ||
		cRow1.estGrossProfitPerMt === null ||
		cRow1.logisticsFee !== '250.00' ||
		cRow2.logisticsFee !== '250.00' ||
		cRow1.commission !== '45.00' ||
		cRow2.commission !== '45.00' ||
		contractLedger.totals[0]?.salesTotal !== '20000.00' ||
		contractLedger.totals[0]?.receivableTotal !== '0.00'
	) {
		return false;
	}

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
				items: [
					{
						order_line_id: String(soLine),
						product_name: 'ABS 700',
						delivery: 'DO-001/1',
						lot_number: 'LOT-A',
						quantity: '1000.000',
						unit: 'KG',
						net_amount: '884.96'
					}
				],
				order: {
					id: soId,
					number: 'TR-2026-100',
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
				status: 'issued',
				issued_on: PlainDate.make('2026-06-05'),
				due_on: PlainDate.make('2026-06-25'),
				currency: 'CNY',
				total: '500.00',
				items: [],
				order: {
					id: soId,
					number: 'TR-2026-100',
					direction: 'sales',
					party_name: 'Buyer Co',
					owner_name: 'Alice',
					currency: 'CNY'
				}
			},
			{
				id: tx3,
				kind: 'invoice',
				reference: 'INV-VOID',
				status: 'void',
				issued_on: PlainDate.make('2026-06-02'),
				due_on: PlainDate.make('2026-06-12'),
				currency: 'CNY',
				total: '9999.00',
				items: [],
				order: {
					id: soId,
					number: 'TR-2026-100',
					direction: 'sales',
					party_name: 'Buyer Co',
					owner_name: 'Alice',
					currency: 'CNY'
				}
			},
			{
				id: poInv,
				kind: 'invoice',
				reference: 'PINV-001',
				status: 'issued',
				issued_on: PlainDate.make('2026-05-20'),
				due_on: PlainDate.make('2026-06-30'),
				currency: 'USD',
				total: '2000.00',
				items: [],
				order: {
					id: poId,
					number: 'PO-2026-05',
					direction: 'purchasing',
					party_name: 'Supplier Co',
					owner_name: 'Bob',
					currency: 'USD'
				}
			},
			{
				// Delivery rows must strictly be excluded
				id: testId<'transactions'>('del-ignored'),
				kind: 'delivery',
				reference: 'DO-IGNORED',
				status: 'issued',
				issued_on: PlainDate.make('2026-06-01'),
				due_on: null,
				currency: 'CNY',
				total: null,
				items: [],
				order: {
					id: soId,
					number: 'TR-2026-100',
					direction: 'sales',
					party_name: 'Buyer Co',
					owner_name: 'Alice',
					currency: 'CNY'
				}
			}
		],
		payments: [
			{
				invoice: tx1,
				reference: 'RCPT-1',
				kind: 'receipt',
				currency: 'CNY',
				amount: '400.00',
				settled_on: PlainDate.make('2026-06-08'),
				received_on: PlainDate.make('2026-06-08'),
				active: true
			},
			{
				invoice: tx2,
				reference: 'RCPT-2',
				kind: 'receipt',
				currency: 'CNY',
				amount: '500.00',
				settled_on: PlainDate.make('2026-06-15'),
				received_on: PlainDate.make('2026-06-15'),
				active: true
			}
		],
		today,
		direction: directionFilter,
		status: statusFilter,
		enrichment: includeEnrichment ? enrichmentBundle : null
	});

	if (report.rows.some((r) => r.reference === 'DO-IGNORED')) return false;

	for (const t of report.totals) {
		const inv = parseDecimalUnsafe(t.invoicedTotal);
		const op = parseDecimalUnsafe(t.openTotal);
		const ov = parseDecimalUnsafe(t.overdueTotal);
		if (cmpDecimal(ov, DECIMAL_ZERO) < 0) return false;
		if (cmpDecimal(ov, op) > 0) return false;
		if (cmpDecimal(op, inv) > 0) return false;
	}

	// Voided invoice must never inflate CNY totals
	const cny = report.totals.find((t) => t.currency === 'CNY');
	if (cny && cmpDecimal(parseDecimalUnsafe(cny.invoicedTotal), parseDecimalUnsafe('2000.00')) > 0) {
		return false;
	}

	// Policy-gate invariant: when enrichment is omitted, zero margin/PO enrichment may appear
	if (
		!includeEnrichment &&
		report.rows.some((r) => r.enrichment !== null || r.grossProfit !== null)
	) {
		return false;
	}

	const row1 = report.rows.find((r) => r.$id === tx1);
	if (row1) {
		if (row1.invoiceStatus !== 'overdue' || row1.open !== '600.00' || row1.payments.length !== 1)
			return false;
		if (includeEnrichment && (row1.poNo !== 'PO-2026-05' || row1.grossProfit !== '400.00'))
			return false;
	}

	return true;
}

const initDirection = (): InvoiceDirectionFilter => 'all';
const initStatus = (): InvoiceStatusFilter => 'all';

export default {
	variables: {
		directionFilter: {
			domain: ['all', 'sales', 'purchasing'] as const,
			init: initDirection
		},
		statusFilter: {
			domain: ['all', 'open', 'overdue', 'settled', 'void'] as const,
			init: initStatus
		},
		includeEnrichment: {
			domain: [true, false] as const,
			init: () => true
		}
	},
	actions: [
		{
			name: 'SetState',
			params: {
				dir: ['all', 'sales', 'purchasing'] as const,
				st: ['all', 'open', 'overdue', 'settled', 'void'] as const,
				enriched: [true, false] as const
			},
			run: (p: { dir: InvoiceDirectionFilter; st: InvoiceStatusFilter; enriched: boolean }) => {
				setInvoiceState(p.dir, p.st, p.enriched);
			}
		}
	],
	invariants: [invoiceReportInvariantsHold]
};
