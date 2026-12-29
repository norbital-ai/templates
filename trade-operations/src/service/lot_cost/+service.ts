// Pure zero-runtime-dep weighted-average remaining inventory lot cost and floor comparison service.
import {
	DECIMAL_ZERO,
	addDecimal,
	cmpDecimal,
	divDecimal,
	mulDecimal,
	parseDecimalUnsafe,
	type Id,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import type { QueryRow, Row } from '@norbital-ai/fuselage';
import { unitRatio } from '../quantities/+service.js';

const ONE: ScaledDecimal = { value: 1n, scale: 0 };
const HUNDRED: ScaledDecimal = { value: 100n, scale: 0 };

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
): ScaledDecimal | null {
	const costOf = new Map(costs.map((cost) => [cost.lot_number, cost]));
	const held = lots.filter(
		({ on_hand }) => cmpDecimal(parseDecimalUnsafe(on_hand), DECIMAL_ZERO) > 0
	);
	const known = held.flatMap(({ lot_number, unit: from, on_hand }) => {
		const cost = lot_number ? costOf.get(lot_number) : undefined;
		const ratio = from ? unitRatio(from, unit) : null;
		const toCost = from && cost ? unitRatio(from, cost.unit) : null;
		if (!cost || !ratio || !toCost) return [];
		const left = parseDecimalUnsafe(on_hand);
		return [
			{
				quantity: mulDecimal(left, ratio),
				value: mulDecimal(mulDecimal(left, toCost), parseDecimalUnsafe(cost.unit_cost))
			}
		];
	});
	if (held.length === 0 || known.length < held.length) return null;
	let totalValue: ScaledDecimal = DECIMAL_ZERO;
	let totalQty: ScaledDecimal = DECIMAL_ZERO;
	for (const entry of known) {
		totalValue = addDecimal(totalValue, entry.value);
		totalQty = addDecimal(totalQty, entry.quantity);
	}
	return divDecimal(totalValue, totalQty, 8, 'half-from-zero') ?? null;
}

/** Net unit price of a proposed floor (stripping tax when `tax_inclusive`). */
export function floorNetPrice(floor: {
	readonly price: string;
	readonly tax_inclusive: boolean;
	readonly tax_rate: string;
}): ScaledDecimal {
	const divisor = floor.tax_inclusive
		? addDecimal(
				ONE,
				divDecimal(parseDecimalUnsafe(floor.tax_rate), HUNDRED, 8, 'half-from-zero') ?? DECIMAL_ZERO
			)
		: ONE;
	return divDecimal(parseDecimalUnsafe(floor.price), divisor, 8, 'half-from-zero') ?? DECIMAL_ZERO;
}

/** Whether a proposed floor (net of tax when tax-inclusive) is below the remaining inventory's weighted cost. */
export function inventoryCost(
	product: Pick<QueryRow<'products', 'stock'>, 'external_code'> | undefined,
	lots: Parameters<typeof averageLotCost>[0],
	floor: {
		readonly unit: string;
		readonly currency: string;
		readonly price: string;
		readonly tax_inclusive: boolean;
		readonly tax_rate: string;
	},
	purchase?: PurchaseLotCosts
): { readonly below: boolean; readonly average: ScaledDecimal | null } {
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
		below: average !== null && cmpDecimal(floorNetPrice(floor), average) < 0,
		average
	};
}
