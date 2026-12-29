// Pure zero-runtime-dep centralised Reserved Goods view and non-leaking conservation totals service.
import {
	DECIMAL_ZERO,
	addDecimal,
	cmpDecimal,
	type Id,
	type PlainDate,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import type { Delivery } from '../projection/+service.js';
import type { ProjectedStock, StockScope } from '../stock_availability/+service.js';

const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Whether a line's warehouse region key matches the active warehouse filter scope. */
export function matchesReservedScope(regionKey: string | null, scope: StockScope): boolean {
	if (scope === 'all') return true;
	if (scope === 'none') return regionKey === null;
	return regionKey === scope;
}

export type ReservedGoodsRow = {
	readonly $id: string;
	readonly productId: Id<'products'>;
	readonly productName: string;
	readonly productCode: string;
	readonly regionKey: string | null;
	readonly warehouse: string | null;
	readonly orderId: Id<'orders'> | null;
	readonly orderNumber: string;
	readonly batchLabel: string;
	readonly ownerId: Id<'sys_user'> | null;
	readonly ownerName: string | null;
	readonly date: PlainDate;
	readonly unit: string | null;
	readonly reserved: ScaledDecimal;
	readonly open: ScaledDecimal;
	readonly held: boolean;
	readonly delivery: Delivery;
	readonly product: ProjectedStock;
};

export type ReservedUnitTotals = {
	readonly unit: string | null;
	readonly visibleReserved: ScaledDecimal;
	readonly othersReserved: ScaledDecimal;
	readonly totalReserved: ScaledDecimal;
	readonly visibleLines: number;
	readonly othersLines: number;
};

export type ReservedGoodsView = {
	readonly rows: readonly ReservedGoodsRow[];
	readonly totalsByUnit: readonly ReservedUnitTotals[];
};

/**
 * Extracts every reserved sales delivery across projected products within `scope`.
 * Orders readable by the viewer appear in `rows`; anonymous `others` reservations never leak into `rows`
 * and are rolled into `totalsByUnit.othersReserved` so visible + others === total reserved per unit.
 */
export function buildReservedGoodsView(
	products: readonly ProjectedStock[],
	scope: StockScope
): ReservedGoodsView {
	const rows: ReservedGoodsRow[] = [];
	const byUnit = new Map<
		string,
		{
			unit: string | null;
			visibleReserved: ScaledDecimal;
			othersReserved: ScaledDecimal;
			visibleLines: number;
			othersLines: number;
		}
	>();
	const bucketFor = (unit: string | null) => {
		const key = unit ?? '';
		const found = byUnit.get(key);
		if (found !== undefined) return found;
		const created = {
			unit,
			visibleReserved: DECIMAL_ZERO,
			othersReserved: DECIMAL_ZERO,
			visibleLines: 0,
			othersLines: 0
		};
		byUnit.set(key, created);
		return created;
	};

	for (const product of products) {
		const unit = product.parts.unit;
		for (const delivery of product.projection.deliveries) {
			if (cmpDecimal(delivery.reserved, DECIMAL_ZERO) <= 0) continue;
			if (!matchesReservedScope(delivery.line.regionKey, scope)) continue;
			const totals = bucketFor(unit);
			if (delivery.line.kind === 'others') {
				totals.othersReserved = addDecimal(totals.othersReserved, delivery.reserved);
				totals.othersLines += delivery.line.lines;
				continue;
			}
			totals.visibleReserved = addDecimal(totals.visibleReserved, delivery.reserved);
			totals.visibleLines += 1;
			const warehouse =
				product.regions.find((r) => r.region_key === delivery.line.regionKey)?.region ?? null;
			rows.push({
				$id: delivery.line.lineId,
				productId: product.$id,
				productName: product.product,
				productCode: product.code,
				regionKey: delivery.line.regionKey,
				warehouse,
				orderId: delivery.line.orderId,
				orderNumber: delivery.line.orderNumber,
				batchLabel: delivery.line.batchLabel,
				ownerId: delivery.line.ownerId,
				ownerName: delivery.line.ownerName,
				date: delivery.day,
				unit,
				reserved: delivery.reserved,
				open: delivery.open,
				held: delivery.line.held,
				delivery,
				product
			});
		}
	}

	rows.sort(
		(a, b) =>
			compareAscii(a.date, b.date) ||
			compareAscii(a.productName, b.productName) ||
			compareAscii(a.orderNumber, b.orderNumber)
	);

	const totalsByUnit = [...byUnit.values()]
		.sort((a, b) => compareAscii(a.unit ?? '', b.unit ?? ''))
		.map((entry): ReservedUnitTotals => ({
			unit: entry.unit,
			visibleReserved: entry.visibleReserved,
			othersReserved: entry.othersReserved,
			totalReserved: addDecimal(entry.visibleReserved, entry.othersReserved),
			visibleLines: entry.visibleLines,
			othersLines: entry.othersLines
		}));

	return { rows, totalsByUnit };
}
