// Pure zero-runtime-dep fleet TCO and driver safety scorecard analytics service.
import { DECIMAL_ZERO, addDecimal, cmpDecimal, divDecimal } from '@norbital-ai/fuselage/pure';
import { formatScaledDecimal, toScaledDecimal } from '../geo/+service.ts';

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
	const sum = positive.reduce(
		(acc, v) => addDecimal(acc, toScaledDecimal(v, DECIMAL_ZERO)),
		DECIMAL_ZERO
	);
	const avg = divDecimal(sum, { value: BigInt(positive.length), scale: 0 }, 2, 'half-even');
	return avg === undefined ? null : formatScaledDecimal(avg, 2);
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
			.reduce((acc, row) => addDecimal(acc, toScaledDecimal(row.cost, DECIMAL_ZERO)), DECIMAL_ZERO);
	const total = input.costByKind.reduce(
		(acc, row) => addDecimal(acc, toScaledDecimal(row.cost, DECIMAL_ZERO)),
		DECIMAL_ZERO
	);
	const distDec = toScaledDecimal(input.distanceKm, DECIMAL_ZERO);
	const perKm =
		cmpDecimal(distDec, DECIMAL_ZERO) > 0 ? divDecimal(total, distDec, 2, 'half-even') : undefined;
	return {
		totalAmount: formatScaledDecimal(total, 2),
		maintenanceAmount: formatScaledDecimal(costOf('maintenance'), 2),
		fuelAmount: formatScaledDecimal(costOf('fuel'), 2),
		incidentAmount: formatScaledDecimal(costOf('incident'), 2),
		currency: input.currency ?? 'SGD',
		avgKmPerLiter: meanKmPerLiter(input.kmPerLiter),
		costPerKm: perKm === undefined ? null : formatScaledDecimal(perKm, 2)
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
		totalDistanceKm: formatScaledDecimal(
			input.distancesKm.reduce(
				(km, d) => addDecimal(km, toScaledDecimal(d, DECIMAL_ZERO)),
				DECIMAL_ZERO
			),
			1
		),
		overspeedCount: input.overspeedCount,
		incidentCount: input.incidentCount,
		safetyScore: Math.max(40, 100 - penalty),
		avgKmPerLiter: meanKmPerLiter(input.kmPerLiter)
	};
}
