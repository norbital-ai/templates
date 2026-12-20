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
type LotCost = PurchaseLotCosts['entries'][number];
/**
 * What a product's remaining stock cost on average: each lot's cost, weighted by what is left of it. Unknown while any
 * of it has no cost, or is counted in a unit that cannot be read in this one.
 */
export function averageLotCost(
	lots: readonly {
		readonly lot_number: string | null;
		readonly unit: string | null;
		readonly on_hand: string;
	}[],
	costs: readonly Pick<LotCost, 'lot_number' | 'unit' | 'unit_cost'>[],
	unit: string
) {
	const costOf = new Map(costs.map((cost) => [cost.lot_number, cost]));
	const held = lots.filter(({ on_hand }) =>
		BigDecimal.isPositive(BigDecimal.fromStringUnsafe(on_hand))
	);
	const known = held.flatMap(({ lot_number, unit: from, on_hand }) => {
		const cost = lot_number ? costOf.get(lot_number) : undefined;
		const ratio = from && unitRatio(from, unit);
		const toCost = from && cost ? unitRatio(from, cost.unit) : null;
		if (!cost || !ratio || !toCost) return [];
		const left = BigDecimal.fromStringUnsafe(on_hand);
		return [
			{
				quantity: BigDecimal.multiply(left, ratio),
				value: BigDecimal.multiply(
					BigDecimal.multiply(left, toCost),
					BigDecimal.fromStringUnsafe(cost.unit_cost)
				)
			}
		];
	});
	if (held.length === 0 || known.length < held.length) return null;
	return BigDecimal.scale(
		BigDecimal.round(
			BigDecimal.divideUnsafe(
				BigDecimal.sumAll(known.map(({ value }) => value)),
				BigDecimal.sumAll(known.map(({ quantity }) => quantity))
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
			fields: ['lot_number', 'unit', 'on_hand'],
			limit: 10000
		}
	}) as const;
/** Whether a proposed floor (net of tax when tax-inclusive) is below the remaining inventory's weighted cost. */
export function inventoryCost(
	answer: ReadAnswer<ReturnType<typeof inventoryCostRead>>,
	floor: {
		unit: string;
		currency: string;
		price: string;
		tax_inclusive: boolean;
		tax_rate: string;
	},
	purchase?: PurchaseLotCosts
) {
	const code = answer.products.rows[0]?.external_code;
	const average =
		purchase && purchase.currency === floor.currency
			? averageLotCost(
					answer.stock_snapshots.rows,
					purchase.entries.filter((entry) => entry.product_code === code),
					floor.unit
				)
			: null;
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
