import { BigDecimal } from 'effect';
import type { Id, QueryRow, Row } from '@norbital-ai/fuselage';
import { unitRatio } from './commercial.js';
import type { Reader } from './reads.js';

export const purchaseLotCostRead = (source: Id<'sys_integration'>) =>
	({ name: 'row', where: { source: { eq: source } }, limit: 1 }) as const;

export type PurchaseLotCosts = Pick<Row<'source_lot_costs'>, 'currency' | 'entries'>;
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
export const inventoryReads = <E>({ query }: Reader<E>, product: Id<'products'>) => ({
	products: query.products({ name: 'stock', where: { id: { eq: product } }, limit: 1 }),
	lots: query.stock_snapshots({ name: 'row', where: { product: { eq: product } }, limit: 10_000 })
});
/** Whether a proposed floor (net of tax when tax-inclusive) is below the remaining inventory's weighted cost. */
export function inventoryCost(
	product: Pick<QueryRow<'products', 'stock'>, 'external_code'> | undefined,
	lots: Parameters<typeof averageLotCost>[0],
	floor: {
		unit: string;
		currency: string;
		price: string;
		tax_inclusive: boolean;
		tax_rate: string;
	},
	purchase?: PurchaseLotCosts
) {
	const code = product?.external_code;
	const average =
		purchase && purchase.currency === floor.currency
			? averageLotCost(
					lots,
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
