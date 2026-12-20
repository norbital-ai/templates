import { BigDecimal } from 'effect';
import type { Id, ReadAnswer } from '@norbital-ai/fuselage';
import { unitRatio } from './commercial.js';

export const purchaseLotCostRead = (source: Id<'sys_integration'>) =>
	({
		source_lot_costs: {
			where: { source: { eq: source } },
			fields: ['currency', 'observed_at', 'entries'],
			limit: 1
		}
	}) as const;

export type PurchaseLotCosts = ReadAnswer<
	ReturnType<typeof purchaseLotCostRead>
>['source_lot_costs']['rows'][number];
type PurchaseBasis = {
	readonly source?: string;
	readonly productCode: string;
	readonly purchase: PurchaseLotCosts;
};
/** Weighted cost of remaining stock in compatible units and currency; missing prices stay unknown. */
export function averageLotCost(
	rows: readonly {
		product: string;
		source?: string;
		lot_number?: string | null;
		unit: string | null;
		currency: string | null;
		on_hand: string;
		unit_cost: string | null;
	}[],
	product: string,
	unit: string,
	currency: string,
	purchase?: PurchaseBasis
) {
	if (
		rows.some(
			(r) =>
				r.product === product &&
				r.unit === null &&
				BigDecimal.isPositive(BigDecimal.fromStringUnsafe(r.on_hand))
		)
	)
		return null;
	const purchaseEntries =
		purchase && purchase.purchase.currency === currency
			? new Map(
					purchase.purchase.entries
						.filter((entry) => entry.product_code === purchase.productCode)
						.map((entry) => [entry.lot_number, entry])
				)
			: null;
	const lots = rows.flatMap((r) => {
		if (
			r.product !== product ||
			r.unit === null ||
			!BigDecimal.isPositive(BigDecimal.fromStringUnsafe(r.on_hand))
		)
			return [];
		const ratio = unitRatio(r.unit, unit);
		if (ratio === null) return [];
		if (r.currency !== null && r.currency !== currency) return [];
		if (r.currency === null) {
			if (
				!purchase ||
				purchase.purchase.currency !== currency ||
				(purchase.source !== undefined && r.source !== purchase.source)
			)
				return [];
		}
		return [{ row: r, ratio }];
	});
	const valued = lots.flatMap(({ row: r }) => {
		if (r.unit_cost !== null && r.currency === currency) {
			return [
				BigDecimal.multiply(
					BigDecimal.fromStringUnsafe(r.on_hand),
					BigDecimal.fromStringUnsafe(r.unit_cost)
				)
			];
		}
		if (
			purchaseEntries &&
			r.lot_number &&
			r.unit !== null &&
			(purchase?.source === undefined || r.source === purchase.source)
		) {
			const entry = purchaseEntries.get(r.lot_number);
			const toEntryUnit = entry ? unitRatio(r.unit, entry.unit) : null;
			if (entry && toEntryUnit !== null) {
				return [
					BigDecimal.multiply(
						BigDecimal.multiply(BigDecimal.fromStringUnsafe(r.on_hand), toEntryUnit),
						BigDecimal.fromStringUnsafe(entry.unit_cost)
					)
				];
			}
		}
		return [];
	});
	if (!lots.length || valued.length < lots.length) return null;
	return BigDecimal.scale(
		BigDecimal.round(
			BigDecimal.divideUnsafe(
				BigDecimal.sumAll(valued),
				BigDecimal.sumAll(
					lots.map(({ row: r, ratio }) =>
						BigDecimal.multiply(BigDecimal.fromStringUnsafe(r.on_hand), ratio)
					)
				)
			),
			{ scale: 8 }
		),
		8
	);
}
/** The remaining lots of one product a floor is compared with. */
export const inventoryCostRead = (product: Id<'products'>, group = '') =>
	({
		products: {
			where: { id: { eq: product } },
			fields: ['source', 'external_code'],
			source: { fields: ['active', 'status'] },
			limit: 1
		},
		warehouses: { where: { group_code: { eq: group } }, fields: ['source'], limit: 10000 },
		stock_snapshots: {
			where: { product: { eq: product } },
			fields: ['product', 'source', 'lot_number', 'unit', 'on_hand', 'currency', 'unit_cost'],
			limit: 10000
		}
	}) as const;
/** Whether a proposed floor (net of tax when tax-inclusive) is below the remaining inventory's weighted cost. */
export function inventoryCost(
	answer: ReadAnswer<ReturnType<typeof inventoryCostRead>>,
	floor: {
		product: string;
		unit: string;
		currency: string;
		price: string;
		tax_inclusive: boolean;
		tax_rate: string;
	},
	purchase?: PurchaseLotCosts
) {
	const productRow = answer.products.rows[0];
	const sourceId = productRow?.source?.id;
	const average = averageLotCost(
		answer.stock_snapshots.rows,
		floor.product,
		floor.unit,
		floor.currency,
		purchase && sourceId && productRow?.external_code
			? { source: sourceId, productCode: productRow.external_code, purchase }
			: undefined
	);
	return {
		below: average !== null && BigDecimal.isLessThan(floorNetPrice(floor), average),
		average
	};
}

function floorNetPrice(floor: { price: string; tax_inclusive: boolean; tax_rate: string }) {
	return BigDecimal.scale(
		BigDecimal.round(
			BigDecimal.divideUnsafe(
				BigDecimal.fromStringUnsafe(floor.price),
				floor.tax_inclusive
					? BigDecimal.sum(
							BigDecimal.fromBigInt(1n),
							BigDecimal.scale(
								BigDecimal.round(
									BigDecimal.divideUnsafe(
										BigDecimal.fromStringUnsafe(floor.tax_rate),
										BigDecimal.fromBigInt(100n)
									),
									{ scale: 8 }
								),
								8
							)
						)
					: BigDecimal.fromBigInt(1n)
			),
			{ scale: 8 }
		),
		8
	);
}
