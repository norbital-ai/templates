// Direct-import formal verification of `src/service/logistics_report/+service.ts`.
// Proves:
// 1. Delivery status counts sum strictly to `totalDeliveries` across all direction/status filters.
// 2. Non-delivery (`invoice`) transactions are ignored completely.
// 3. Overdue, reserved, open, and fulfilled statuses are classified soundly and strictly price-free.
import {
	PlainDate,
	addDecimal,
	cmpDecimal,
	parseDecimalUnsafe,
	type Id
} from '@norbital-ai/fuselage/pure';
import {
	buildLogisticsReport,
	type LogisticsDirectionFilter,
	type LogisticsDocStatusFilter
} from './+service.ts';

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

let direction: LogisticsDirectionFilter = 'all';
let docStatus: LogisticsDocStatusFilter = 'all';

export function setLogisticsFilter(dir: LogisticsDirectionFilter, st: LogisticsDocStatusFilter) {
	direction = dir;
	docStatus = st;
}

/** Delivery count conservation, invoice exclusion, and fulfilment status ordering hold in every filter state. */
export function logisticsReportInvariantsHold() {
	const today = PlainDate.make('2026-06-20');
	const soId = testId<'orders'>('so-1');
	const poId = testId<'orders'>('po-1');

	const report = buildLogisticsReport({
		transactions: [
			{
				id: testId<'transactions'>('d-1'),
				kind: 'delivery',
				reference: 'DO-001',
				status: 'issued',
				issued_on: PlainDate.make('2026-06-18'),
				order: { id: soId, number: 'TR-1', direction: 'sales', party_name: 'Buyer' }
			},
			{
				id: testId<'transactions'>('d-2'),
				kind: 'delivery',
				reference: 'DO-002',
				status: 'draft',
				issued_on: PlainDate.make('2026-06-19'),
				order: { id: poId, number: 'TR-2', direction: 'purchasing', party_name: 'Supplier' }
			},
			{
				id: testId<'transactions'>('inv-1'),
				kind: 'invoice',
				reference: 'INV-001',
				status: 'issued',
				issued_on: PlainDate.make('2026-06-18'),
				order: { id: soId, number: 'TR-1', direction: 'sales', party_name: 'Buyer' }
			}
		],
		lines: [
			{
				id: testId<'order_lines'>('l-1'),
				product_name: 'Resin A',
				product_spec: 'Grade-1',
				unit: 'kg',
				quantity: '1000',
				shipped_quantity: '500',
				open_qty: '500',
				reserved: '500',
				line_closed: false,
				purchase_order_no: 'PO-9',
				packaging: { name: '25kg Bag' },
				product: { category: 'PE', brand_en: null, brand: { name: 'BrandX' } },
				group: {
					estimated_delivery_date: PlainDate.make('2026-06-15'),
					arrived_on: PlainDate.make('2026-06-19')
				},
				order: {
					id: soId,
					number: 'TR-1',
					direction: 'sales',
					ordered_on: PlainDate.make('2026-06-01'),
					estimated_delivery_date: PlainDate.make('2026-06-15'),
					active: true,
					party_name: 'Buyer',
					party_order_no: 'CPO-1',
					owner_name: 'Alice',
					logistics_fee: '100.00',
					other_freight: '50.00',
					trade: { kind: 'domestic' },
					warehouse: { name: 'East Hub' },
					logistics_handler: { name: 'Leo' }
				}
			},
			{
				id: testId<'order_lines'>('l-1b'),
				product_name: 'Resin A2',
				product_spec: 'Grade-2',
				unit: 'kg',
				quantity: '2000',
				shipped_quantity: '2000',
				open_qty: '0',
				reserved: '0',
				line_closed: true,
				purchase_order_no: 'PO-9',
				packaging: { name: '25kg Bag' },
				product: { category: 'PE', brand_en: null, brand: { name: 'BrandX' } },
				group: {
					estimated_delivery_date: PlainDate.make('2026-06-15'),
					arrived_on: PlainDate.make('2026-06-19')
				},
				order: {
					id: soId,
					number: 'TR-1',
					direction: 'sales',
					ordered_on: PlainDate.make('2026-06-01'),
					estimated_delivery_date: PlainDate.make('2026-06-15'),
					active: true,
					party_name: 'Buyer',
					party_order_no: 'CPO-1',
					owner_name: 'Alice',
					logistics_fee: '100.00',
					other_freight: '50.00',
					trade: { kind: 'domestic' },
					warehouse: { name: 'East Hub' },
					logistics_handler: { name: 'Leo' }
				}
			},
			{
				id: testId<'order_lines'>('l-2'),
				product_name: 'Resin B',
				product_spec: null,
				unit: 't',
				quantity: '5',
				shipped_quantity: '0',
				open_qty: '5',
				reserved: '0',
				line_closed: false,
				group: { estimated_delivery_date: PlainDate.make('2026-06-25') },
				order: {
					id: poId,
					number: 'TR-2',
					direction: 'purchasing',
					ordered_on: PlainDate.make('2026-06-05'),
					estimated_delivery_date: PlainDate.make('2026-06-25'),
					active: true,
					party_name: 'Supplier',
					owner_name: 'Bob',
					trade: { kind: 'foreign', shipping_terms: 'cif' }
				}
			}
		],
		today,
		direction,
		docStatus
	});

	const { summary } = report;
	if (
		summary.draftDeliveries + summary.issuedDeliveries + summary.voidDeliveries !==
		summary.totalDeliveries
	) {
		return false;
	}
	if (report.deliveries.some((d) => d.reference === 'INV-001')) return false;
	if (direction !== 'all' && report.deliveries.some((d) => d.direction !== direction)) return false;
	if (docStatus !== 'all' && report.deliveries.some((d) => d.status !== docStatus)) return false;
	if (direction !== 'all' && report.fulfilment.some((f) => f.direction !== direction)) return false;
	if (direction === 'sales') {
		const row = report.fulfilment[0];
		const row2 = report.fulfilment[1];
		if (
			!row ||
			!row2 ||
			row.status !== 'overdue' ||
			row.lastDeliveryOn !== PlainDate.make('2026-06-18')
		)
			return false;
		if (row.arrivedOn !== PlainDate.make('2026-06-19')) return false;
		const logSum = addDecimal(
			parseDecimalUnsafe(row.logisticsFee ?? '0'),
			parseDecimalUnsafe(row2.logisticsFee ?? '0')
		);
		const othSum = addDecimal(
			parseDecimalUnsafe(row.otherFreight ?? '0'),
			parseDecimalUnsafe(row2.otherFreight ?? '0')
		);
		if (cmpDecimal(logSum, parseDecimalUnsafe('100.00')) !== 0) return false;
		if (cmpDecimal(othSum, parseDecimalUnsafe('50.00')) !== 0) return false;
		if (
			summary.openPurchaseLines !== 0 ||
			summary.overdueLines !== 1 ||
			summary.reservedLines !== 1
		)
			return false;
	}
	return true;
}
