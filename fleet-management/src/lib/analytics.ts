import { BigDecimal } from 'effect';
import { formatBigDecimal, toDecimal } from './geo.js';

const ZERO = BigDecimal.fromBigInt(0n);

export const RECENT_FUEL_LOGS = 50;

type LogKind = 'inspection' | 'maintenance' | 'fuel' | 'incident';

export type TcoSummary = {
	readonly totalAmount: string;
	readonly maintenanceAmount: string;
	readonly fuelAmount: string;
	readonly incidentAmount: string;
	readonly currency: string;
	readonly avgKmPerLiter: string | null;
	readonly costPerKm: string | null;
};

function meanKmPerLiter(values: readonly number[]): string | null {
	const positive = values.filter((v) => Number.isFinite(v) && v > 0);
	if (positive.length === 0) return null;
	const sum = positive.reduce((acc, v) => BigDecimal.sum(acc, toDecimal(v, ZERO)), ZERO);
	return formatBigDecimal(
		BigDecimal.divideUnsafe(sum, BigDecimal.fromBigInt(BigInt(positive.length))),
		2
	);
}

export function computeTcoSummary(input: {
	readonly currency?: string;
	readonly costByKind: readonly {
		readonly kind: LogKind;
		readonly cost: string | null | undefined;
	}[];
	readonly distanceKm: string | null | undefined;
	readonly kmPerLiter: readonly number[];
}): TcoSummary {
	const costOf = (kind: LogKind) =>
		input.costByKind
			.filter((row) => row.kind === kind)
			.reduce((acc, row) => BigDecimal.sum(acc, toDecimal(row.cost, ZERO)), ZERO);
	const total = input.costByKind.reduce(
		(acc, row) => BigDecimal.sum(acc, toDecimal(row.cost, ZERO)),
		ZERO
	);
	const distDec = toDecimal(input.distanceKm, ZERO);
	return {
		totalAmount: formatBigDecimal(total, 2),
		maintenanceAmount: formatBigDecimal(costOf('maintenance'), 2),
		fuelAmount: formatBigDecimal(costOf('fuel'), 2),
		incidentAmount: formatBigDecimal(costOf('incident'), 2),
		currency: input.currency ?? 'SGD',
		avgKmPerLiter: meanKmPerLiter(input.kmPerLiter),
		costPerKm: BigDecimal.isGreaterThan(distDec, ZERO)
			? formatBigDecimal(BigDecimal.divideUnsafe(total, distDec), 2)
			: null
	};
}

export type DriverScorecard = {
	readonly completedRoutes: number;
	readonly totalDistanceKm: string;
	readonly overspeedCount: number;
	readonly incidentCount: number;
	readonly safetyScore: number;
	readonly avgKmPerLiter: string | null;
};

export function computeDriverScorecard(input: {
	readonly completedRoutes: number;
	readonly distancesKm: readonly (string | null | undefined)[];
	readonly overspeedCount: number;
	readonly incidentCount: number;
	readonly kmPerLiter: readonly number[];
}): DriverScorecard {
	const penalty = Math.min(60, input.overspeedCount * 4 + input.incidentCount * 12);
	return {
		completedRoutes: input.completedRoutes,
		totalDistanceKm: formatBigDecimal(
			input.distancesKm.reduce((km, d) => BigDecimal.sum(km, toDecimal(d, ZERO)), ZERO),
			1
		),
		overspeedCount: input.overspeedCount,
		incidentCount: input.incidentCount,
		safetyScore: Math.max(40, 100 - penalty),
		avgKmPerLiter: meanKmPerLiter(input.kmPerLiter)
	};
}
