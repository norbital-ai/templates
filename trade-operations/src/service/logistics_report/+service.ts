// Pure zero-runtime-dep price-free Logistics Operations & Deliveries report service.
// Zero commercial price, currency, invoice, or margin fields exist in inputs or outputs.
import {
	DECIMAL_ZERO,
	addDecimal,
	cmpDecimal,
	divDecimal,
	formatDecimalFixed,
	mulDecimal,
	parseDecimalUnsafe,
	subDecimal,
	type Id,
	type PlainDate,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import { qtyToDisplay } from '../quantities/+service.js';

const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const dec = (value: string | null | undefined) =>
	value && value.trim() !== '' ? parseDecimalUnsafe(value) : DECIMAL_ZERO;

export type LogisticsDirectionFilter = 'all' | 'sales' | 'purchasing';
export type LogisticsDocStatusFilter = 'all' | 'draft' | 'issued' | 'void';
export type FulfilmentLineStatus = 'fulfilled' | 'overdue' | 'reserved' | 'open';

export type LogisticsDeliveryInput = {
	readonly id: Id<'transactions'>;
	readonly kind: 'delivery' | 'invoice';
	readonly reference: string;
	readonly status: 'draft' | 'issued' | 'void';
	readonly issued_on: PlainDate | null;
	readonly order: {
		readonly id: Id<'orders'>;
		readonly number: string;
		readonly direction: 'sales' | 'purchasing';
		readonly party_name: string | null;
	} | null;
};

export type LogisticsFulfilmentLineInput = {
	readonly id: Id<'order_lines'>;
	readonly product_name: string;
	readonly product_spec: string | null;
	readonly unit: string;
	readonly quantity: string;
	readonly shipped_quantity: string | null;
	readonly open_qty: string | null;
	readonly reserved: string;
	readonly line_closed?: boolean | null;
	readonly purchase_order_no?: string | null;
	readonly packaging?: { readonly name: string } | null;
	readonly product?: {
		readonly category?: string | null;
		readonly brand_en?: string | null;
		readonly brand?: { readonly name: string } | null;
	} | null;
	readonly group?: {
		readonly estimated_delivery_date: PlainDate;
		readonly arrived_on?: PlainDate | null | undefined;
	} | null;
	readonly order: {
		readonly id: Id<'orders'>;
		readonly number: string;
		readonly direction: 'sales' | 'purchasing';
		readonly ordered_on: PlainDate;
		readonly estimated_delivery_date: PlainDate | null;
		readonly active: boolean;
		readonly party_name: string | null;
		readonly party_order_no?: string | null;
		readonly owner_name?: string | null;
		readonly logistics_fee?: string | null;
		readonly other_freight?: string | null;
		readonly trade?: {
			readonly kind: 'domestic' | 'foreign';
			readonly shipping_terms?: string | null;
		} | null;
		readonly warehouse?: { readonly name: string } | null;
		readonly logistics_handler?: { readonly name: string } | null;
	} | null;
};

export type LogisticsDeliveryRow = {
	readonly $id: Id<'transactions'>;
	readonly reference: string;
	readonly direction: 'sales' | 'purchasing';
	readonly orderId: Id<'orders'> | null;
	readonly orderNumber: string;
	readonly partyName: string;
	readonly status: 'draft' | 'issued' | 'void';
	readonly issuedOn: PlainDate | null;
};

export type LogisticsFulfilmentRow = {
	readonly $id: Id<'order_lines'>;
	readonly orderId: Id<'orders'>;
	readonly orderNumber: string;
	readonly orderDate: PlainDate;
	readonly direction: 'sales' | 'purchasing';
	readonly partyName: string;
	readonly partyOrderNo: string | null;
	readonly warehouseName: string | null;
	readonly commodity: string | null;
	readonly grade: string;
	readonly brand: string | null;
	readonly packaging: string | null;
	readonly unit: string;
	readonly quantityDisplay: string;
	readonly shippedDisplay: string;
	readonly openDisplay: string;
	readonly reservedDisplay: string;
	readonly plannedDate: PlainDate | null;
	readonly lastDeliveryOn: PlainDate | null;
	readonly arrivedOn: PlainDate | null;
	readonly logisticsFee: string | null;
	readonly otherFreight: string | null;
	readonly shippingMode: string;
	readonly purchaseOrderNo: string | null;
	readonly salesPic: string;
	readonly logPic: string | null;
	readonly status: FulfilmentLineStatus;
};

export type LogisticsReportSummary = {
	readonly totalDeliveries: number;
	readonly draftDeliveries: number;
	readonly issuedDeliveries: number;
	readonly voidDeliveries: number;
	readonly openSalesLines: number;
	readonly openPurchaseLines: number;
	readonly reservedLines: number;
	readonly overdueLines: number;
};

export type LogisticsReport = {
	readonly deliveries: readonly LogisticsDeliveryRow[];
	readonly fulfilment: readonly LogisticsFulfilmentRow[];
	readonly summary: LogisticsReportSummary;
};

const statusRank: Readonly<Record<FulfilmentLineStatus, number>> = {
	overdue: 0,
	reserved: 1,
	open: 2,
	fulfilled: 3
};

/**
 * Builds the strictly price-free Logistics report:
 * - Kingdee delivery/receipt document register
 * - Active operational sales & purchase fulfilment tracker (matching operational columns of the contract sheet)
 * - Exact non-negative summary counts across deliveries and open fulfilment lines
 */
export function buildLogisticsReport(args: {
	readonly transactions: readonly LogisticsDeliveryInput[];
	readonly lines: readonly LogisticsFulfilmentLineInput[];
	readonly today: PlainDate;
	readonly direction: LogisticsDirectionFilter;
	readonly docStatus: LogisticsDocStatusFilter;
}): LogisticsReport {
	const deliveries: LogisticsDeliveryRow[] = [];
	const lastDeliveryByOrder = new Map<Id<'orders'>, PlainDate>();
	let draftDeliveries = 0;
	let issuedDeliveries = 0;
	let voidDeliveries = 0;

	for (const tx of args.transactions) {
		if (tx.kind !== 'delivery') continue;
		const direction = tx.order?.direction ?? 'sales';
		if (tx.status === 'issued' && tx.issued_on !== null && tx.order !== null) {
			const prev = lastDeliveryByOrder.get(tx.order.id);
			if (prev === undefined || tx.issued_on > prev) {
				lastDeliveryByOrder.set(tx.order.id, tx.issued_on);
			}
		}
		if (args.direction !== 'all' && direction !== args.direction) continue;
		if (tx.status === 'draft') draftDeliveries += 1;
		else if (tx.status === 'issued') issuedDeliveries += 1;
		else voidDeliveries += 1;

		if (args.docStatus !== 'all' && tx.status !== args.docStatus) continue;
		deliveries.push({
			$id: tx.id,
			reference: tx.reference,
			direction,
			orderId: tx.order?.id ?? null,
			orderNumber: tx.order?.number ?? '—',
			partyName: tx.order?.party_name ?? '—',
			status: tx.status,
			issuedOn: tx.issued_on
		});
	}

	deliveries.sort(
		(a, b) =>
			compareAscii(b.issuedOn ?? '', a.issuedOn ?? '') || compareAscii(b.reference, a.reference)
	);

	const fulfilment: LogisticsFulfilmentRow[] = [];
	let openSalesLines = 0;
	let openPurchaseLines = 0;
	let reservedLines = 0;
	let overdueLines = 0;

	// Exact penny-conserving pro-rata freight allocation per order so multi-line totals never double-count.
	const activeLines = args.lines.filter(
		(line) =>
			line.order !== null &&
			line.order.active &&
			(args.direction === 'all' || line.order.direction === args.direction)
	);
	const freightByLine = new Map<
		Id<'order_lines'>,
		{ readonly logisticsFee: string | null; readonly otherFreight: string | null }
	>();
	const linesByOrder = new Map<Id<'orders'>, LogisticsFulfilmentLineInput[]>();
	for (const line of activeLines) {
		if (!line.order) continue;
		const bucket = linesByOrder.get(line.order.id);
		if (bucket) bucket.push(line);
		else linesByOrder.set(line.order.id, [line]);
	}
	const allocate = (
		totalStr: string | null | undefined,
		weights: readonly ScaledDecimal[]
	): readonly (string | null)[] => {
		if (!totalStr || totalStr.trim() === '' || weights.length === 0) return weights.map(() => null);
		const total = dec(totalStr);
		if (weights.length === 1) return [formatDecimalFixed(total, 2)];
		const sumW = weights.reduce((acc, w) => addDecimal(acc, w), DECIMAL_ZERO);
		const equal = cmpDecimal(sumW, DECIMAL_ZERO) <= 0;
		const denom = equal ? parseDecimalUnsafe(String(weights.length)) : sumW;
		const one = parseDecimalUnsafe('1');
		let used: ScaledDecimal = DECIMAL_ZERO;
		return weights.map((w, i) => {
			if (i === weights.length - 1) return formatDecimalFixed(subDecimal(total, used), 2);
			const share =
				divDecimal(mulDecimal(total, equal ? one : w), denom, 2, 'half-from-zero') ?? DECIMAL_ZERO;
			used = addDecimal(used, share);
			return formatDecimalFixed(share, 2);
		});
	};
	for (const group of linesByOrder.values()) {
		const order = group[0]?.order;
		if (!order) continue;
		const weights = group.map((l) => dec(qtyToDisplay(l.quantity, l.unit) ?? l.quantity));
		const logShares = allocate(order.logistics_fee, weights);
		const othShares = allocate(order.other_freight, weights);
		group.forEach((l, i) => {
			freightByLine.set(l.id, {
				logisticsFee: logShares[i] ?? null,
				otherFreight: othShares[i] ?? null
			});
		});
	}

	for (const line of activeLines) {
		const order = line.order;
		if (order === null) continue;

		const openDec = dec(line.open_qty);
		const reservedDec = dec(line.reserved);
		const isOpen = cmpDecimal(openDec, DECIMAL_ZERO) > 0;
		const hasReserved = order.direction === 'sales' && cmpDecimal(reservedDec, DECIMAL_ZERO) > 0;
		const plannedDate = line.group?.estimated_delivery_date ?? order.estimated_delivery_date;
		const isOverdue = isOpen && plannedDate !== null && plannedDate < args.today;

		if (isOpen) {
			if (order.direction === 'sales') openSalesLines += 1;
			else openPurchaseLines += 1;
		}
		if (hasReserved) reservedLines += 1;
		if (isOverdue) overdueLines += 1;

		const status: FulfilmentLineStatus = !isOpen
			? 'fulfilled'
			: isOverdue
				? 'overdue'
				: hasReserved
					? 'reserved'
					: 'open';

		const shippingMode =
			order.trade?.kind === 'foreign'
				? order.trade.shipping_terms
					? `foreign:${order.trade.shipping_terms}`
					: 'foreign'
				: 'domestic';

		fulfilment.push({
			$id: line.id,
			orderId: order.id,
			orderNumber: order.number,
			orderDate: order.ordered_on,
			direction: order.direction,
			partyName: order.party_name ?? '—',
			partyOrderNo: order.party_order_no ?? null,
			warehouseName: order.warehouse?.name ?? null,
			commodity: line.product?.category ?? null,
			grade: line.product_spec || line.product_name,
			brand: line.product?.brand?.name ?? line.product?.brand_en ?? null,
			packaging: line.packaging?.name ?? null,
			unit: line.unit,
			quantityDisplay: qtyToDisplay(line.quantity, line.unit) ?? line.quantity,
			shippedDisplay: qtyToDisplay(line.shipped_quantity ?? '0', line.unit) ?? '0',
			openDisplay: qtyToDisplay(line.open_qty ?? '0', line.unit) ?? '0',
			reservedDisplay: qtyToDisplay(line.reserved, line.unit) ?? '0',
			plannedDate,
			lastDeliveryOn: lastDeliveryByOrder.get(order.id) ?? null,
			arrivedOn: line.group?.arrived_on ?? null,
			logisticsFee: freightByLine.get(line.id)?.logisticsFee ?? null,
			otherFreight: freightByLine.get(line.id)?.otherFreight ?? null,
			shippingMode,
			purchaseOrderNo: line.purchase_order_no ?? null,
			salesPic: order.owner_name ?? '—',
			logPic: order.logistics_handler?.name ?? null,
			status
		});
	}

	fulfilment.sort(
		(a, b) =>
			statusRank[a.status] - statusRank[b.status] ||
			compareAscii(a.plannedDate ?? '9999-12-31', b.plannedDate ?? '9999-12-31') ||
			compareAscii(a.orderNumber, b.orderNumber)
	);

	return {
		deliveries,
		fulfilment,
		summary: {
			totalDeliveries: draftDeliveries + issuedDeliveries + voidDeliveries,
			draftDeliveries,
			issuedDeliveries,
			voidDeliveries,
			openSalesLines,
			openPurchaseLines,
			reservedLines,
			overdueLines
		}
	};
}
