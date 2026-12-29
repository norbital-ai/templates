// Pure zero-runtime-dep price-free Logistics Delivery Orders (DO / GRN) service.
// Zero commercial price, currency, invoice, or margin fields exist in inputs or outputs.
import {
	DECIMAL_ZERO,
	addDecimal,
	formatDecimalFixed,
	parseDecimalUnsafe,
	type Id,
	type PlainDate,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import { qtyToDisplay } from '../quantities/+service.js';

const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const dec = (value: string | null | undefined): ScaledDecimal =>
	value && value.trim() !== '' ? parseDecimalUnsafe(value) : DECIMAL_ZERO;
const latestDate = (dates: readonly (PlainDate | null | undefined)[]): PlainDate | null =>
	dates.reduce<PlainDate | null>((best, d) => (d && (!best || d > best) ? d : best), null);

export type LogisticsDirectionFilter = 'all' | 'sales' | 'purchasing';
export type LogisticsDocStatusFilter = 'all' | 'draft' | 'issued' | 'void';

export type DeliveryOrderItemInput = {
	readonly product_name: string;
	readonly lot_number?: string | null | undefined;
	readonly quantity: string;
	readonly unit: string;
};

export type LogisticsDeliveryInput = {
	readonly id: Id<'transactions'>;
	readonly kind: 'delivery' | 'invoice';
	readonly reference: string;
	readonly status: 'draft' | 'issued' | 'void';
	readonly issued_on: PlainDate | null;
	readonly items?: readonly DeliveryOrderItemInput[] | null | undefined;
	readonly order: {
		readonly id: Id<'orders'>;
		readonly number: string;
		readonly direction: 'sales' | 'purchasing';
		readonly party_name: string | null;
		readonly warehouse?: { readonly name: string } | null | undefined;
		readonly groups?:
			readonly { readonly arrived_on?: PlainDate | null | undefined }[] | null | undefined;
	} | null;
};

export type DeliveryOrderItemRow = {
	readonly productName: string;
	readonly lotNumber: string | null;
	readonly quantityDisplay: string;
	readonly unit: string;
};

export type LogisticsDeliveryRow = {
	readonly $id: Id<'transactions'>;
	readonly reference: string;
	readonly direction: 'sales' | 'purchasing';
	readonly orderId: Id<'orders'> | null;
	readonly orderNumber: string;
	readonly partyName: string;
	readonly warehouseName: string | null;
	readonly productSummary: string;
	readonly totalQtyDisplay: string | null;
	readonly totalQtyUnit: string | null;
	readonly itemCount: number;
	readonly items: readonly DeliveryOrderItemRow[];
	readonly issuedOn: PlainDate | null;
	readonly arrivedOn: PlainDate | null;
	readonly status: 'draft' | 'issued' | 'void';
};

export type LogisticsReportSummary = {
	readonly totalDeliveries: number;
	readonly salesDeliveries: number;
	readonly purchaseReceipts: number;
	readonly draftDeliveries: number;
	readonly issuedDeliveries: number;
	readonly voidDeliveries: number;
};

export type LogisticsReport = {
	readonly deliveries: readonly LogisticsDeliveryRow[];
	readonly summary: LogisticsReportSummary;
};

/**
 * Summarizes a delivery order's line items strictly price-free (product headline, total display quantity
 * when units agree, and clean price-free line items).
 */
export function summarizeDeliveryItems(
	rawItems: readonly DeliveryOrderItemInput[] | null | undefined
): {
	readonly productSummary: string;
	readonly totalQtyDisplay: string | null;
	readonly totalQtyUnit: string | null;
	readonly items: readonly DeliveryOrderItemRow[];
} {
	const list = rawItems ?? [];
	if (list.length === 0) {
		return { productSummary: '—', totalQtyDisplay: null, totalQtyUnit: null, items: [] };
	}
	const items: DeliveryOrderItemRow[] = [];
	const names: string[] = [];
	const seenNames = new Set<string>();
	const qtyByUnit = new Map<string, ScaledDecimal>();

	for (const item of list) {
		const display = qtyToDisplay(item.quantity, item.unit) ?? item.quantity;
		items.push({
			productName: item.product_name,
			lotNumber: item.lot_number ?? null,
			quantityDisplay: display,
			unit: item.unit
		});
		if (!seenNames.has(item.product_name)) {
			seenNames.add(item.product_name);
			names.push(item.product_name);
		}
		const unitKey = item.unit.trim().toUpperCase() === 'KG' ? 'KG' : item.unit;
		qtyByUnit.set(unitKey, addDecimal(qtyByUnit.get(unitKey) ?? DECIMAL_ZERO, dec(display)));
	}

	const firstName = names[0] ?? '—';
	const productSummary = names.length > 1 ? `${firstName} +${names.length - 1}` : firstName;
	if (qtyByUnit.size === 1) {
		const entry = [...qtyByUnit.entries()][0];
		if (entry) {
			return {
				productSummary,
				totalQtyDisplay: formatDecimalFixed(entry[1], 3),
				totalQtyUnit: entry[0],
				items
			};
		}
	}
	return { productSummary, totalQtyDisplay: null, totalQtyUnit: null, items };
}

/**
 * Builds the strictly price-free Logistics Delivery Orders (`1 row = 1 actual DO/GRN`) register.
 * Invariants:
 * - Non-delivery (`invoice`) rows are strictly ignored.
 * - `draftDeliveries + issuedDeliveries + voidDeliveries === totalDeliveries`.
 * - `salesDeliveries + purchaseReceipts === totalDeliveries`.
 */
export function buildDeliveryOrdersReport(args: {
	readonly transactions: readonly LogisticsDeliveryInput[];
	readonly direction: LogisticsDirectionFilter;
	readonly docStatus: LogisticsDocStatusFilter;
}): LogisticsReport {
	const deliveries: LogisticsDeliveryRow[] = [];
	let salesDeliveries = 0;
	let purchaseReceipts = 0;
	let draftDeliveries = 0;
	let issuedDeliveries = 0;
	let voidDeliveries = 0;

	for (const tx of args.transactions) {
		if (tx.kind !== 'delivery') continue;
		const direction = tx.order?.direction ?? 'sales';
		if (args.direction !== 'all' && direction !== args.direction) continue;

		if (direction === 'sales') salesDeliveries += 1;
		else purchaseReceipts += 1;

		if (tx.status === 'draft') draftDeliveries += 1;
		else if (tx.status === 'issued') issuedDeliveries += 1;
		else voidDeliveries += 1;

		if (args.docStatus !== 'all' && tx.status !== args.docStatus) continue;

		const summary = summarizeDeliveryItems(tx.items);
		const arrivedOn = latestDate((tx.order?.groups ?? []).map((g) => g.arrived_on));

		deliveries.push({
			$id: tx.id,
			reference: tx.reference,
			direction,
			orderId: tx.order?.id ?? null,
			orderNumber: tx.order?.number ?? '—',
			partyName: tx.order?.party_name ?? '—',
			warehouseName: tx.order?.warehouse?.name ?? null,
			productSummary: summary.productSummary,
			totalQtyDisplay: summary.totalQtyDisplay,
			totalQtyUnit: summary.totalQtyUnit,
			itemCount: summary.items.length,
			items: summary.items,
			issuedOn: tx.issued_on,
			arrivedOn,
			status: tx.status
		});
	}

	deliveries.sort(
		(a, b) =>
			compareAscii(b.issuedOn ?? '', a.issuedOn ?? '') || compareAscii(b.reference, a.reference)
	);

	return {
		deliveries,
		summary: {
			totalDeliveries: draftDeliveries + issuedDeliveries + voidDeliveries,
			salesDeliveries,
			purchaseReceipts,
			draftDeliveries,
			issuedDeliveries,
			voidDeliveries
		}
	};
}
