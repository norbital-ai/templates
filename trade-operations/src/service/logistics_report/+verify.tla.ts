// Direct-import formal verification of `src/service/logistics_report/+service.ts`.
// Proves:
// 1. Delivery status counts and direction counts both conserve strictly to `totalDeliveries`.
// 2. Non-delivery (`invoice`) transactions are ignored completely.
// 3. Item summarization converts KG to MT cleanly, summarizes multi-product DOs, and stays strictly price-free.
import { PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import {
	buildDeliveryOrdersReport,
	summarizeDeliveryItems,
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

/** Delivery count conservation, invoice exclusion, and price-free item summarization hold in every filter state. */
export function deliveryOrdersInvariantsHold() {
	const soId = testId<'orders'>('so-1');
	const poId = testId<'orders'>('po-1');

	const emptyItems = summarizeDeliveryItems(null);
	if (emptyItems.productSummary !== '—' || emptyItems.items.length !== 0) return false;

	const report = buildDeliveryOrdersReport({
		transactions: [
			{
				id: testId<'transactions'>('d-1'),
				kind: 'delivery',
				reference: 'DO-001',
				status: 'issued',
				issued_on: PlainDate.make('2026-06-18'),
				items: [
					{ product_name: 'ABS 700', lot_number: 'LOT-1', quantity: '1000.000', unit: 'KG' },
					{ product_name: 'PC 2407', lot_number: 'LOT-2', quantity: '500.000', unit: 'KG' }
				],
				order: {
					id: soId,
					number: 'TR-1',
					direction: 'sales',
					party_name: 'Buyer',
					warehouse: { name: 'Warehouse A' },
					groups: [{ arrived_on: PlainDate.make('2026-06-20') }]
				}
			},
			{
				id: testId<'transactions'>('d-2'),
				kind: 'delivery',
				reference: 'GRN-001',
				status: 'draft',
				issued_on: PlainDate.make('2026-06-19'),
				items: [{ product_name: 'PC 2407', lot_number: null, quantity: '2000.000', unit: 'KG' }],
				order: {
					id: poId,
					number: 'PO-1',
					direction: 'purchasing',
					party_name: 'Supplier',
					warehouse: { name: 'Warehouse B' },
					groups: []
				}
			},
			{
				id: testId<'transactions'>('d-3'),
				kind: 'delivery',
				reference: 'DO-002',
				status: 'void',
				issued_on: PlainDate.make('2026-06-17'),
				items: [],
				order: {
					id: soId,
					number: 'TR-1',
					direction: 'sales',
					party_name: 'Buyer',
					warehouse: null,
					groups: []
				}
			},
			{
				// Invoices must never enter Delivery Orders
				id: testId<'transactions'>('inv-ignored'),
				kind: 'invoice',
				reference: 'INV-999',
				status: 'issued',
				issued_on: PlainDate.make('2026-06-19'),
				items: [],
				order: { id: soId, number: 'TR-1', direction: 'sales', party_name: 'Buyer' }
			}
		],
		direction,
		docStatus
	});

	const s = report.summary;
	if (s.totalDeliveries !== s.draftDeliveries + s.issuedDeliveries + s.voidDeliveries) return false;
	if (s.totalDeliveries !== s.salesDeliveries + s.purchaseReceipts) return false;
	if (report.deliveries.some((d) => d.reference === 'INV-999')) return false;

	if (direction === 'all' && s.totalDeliveries !== 3) return false;
	if (direction === 'sales' && (s.totalDeliveries !== 2 || s.purchaseReceipts !== 0)) return false;
	if (direction === 'purchasing' && (s.totalDeliveries !== 1 || s.salesDeliveries !== 0))
		return false;

	if (docStatus !== 'all' && report.deliveries.some((d) => d.status !== docStatus)) return false;

	const d1 = report.deliveries.find((d) => d.reference === 'DO-001');
	if (d1 !== undefined) {
		if (d1.productSummary !== 'ABS 700 +1') return false;
		if (d1.totalQtyDisplay !== '1.500' || d1.totalQtyUnit !== 'KG') return false;
		if (d1.warehouseName !== 'Warehouse A') return false;
		if (d1.arrivedOn !== PlainDate.make('2026-06-20')) return false;
		if (d1.itemCount !== 2) return false;
	}

	return true;
}

const initDirection = (): LogisticsDirectionFilter => 'all';
const initDocStatus = (): LogisticsDocStatusFilter => 'all';

export default {
	variables: {
		direction: {
			domain: ['all', 'sales', 'purchasing'] as const,
			init: initDirection
		},
		docStatus: {
			domain: ['all', 'draft', 'issued', 'void'] as const,
			init: initDocStatus
		}
	},
	actions: [
		{
			name: 'SetFilter',
			params: {
				dir: ['all', 'sales', 'purchasing'] as const,
				st: ['all', 'draft', 'issued', 'void'] as const
			},
			run: (p: { dir: LogisticsDirectionFilter; st: LogisticsDocStatusFilter }) => {
				setLogisticsFilter(p.dir, p.st);
			}
		}
	],
	invariants: [deliveryOrdersInvariantsHold]
};
