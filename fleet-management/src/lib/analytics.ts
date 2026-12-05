import { BigDecimal } from 'effect';
import { formatBigDecimal, toDecimal } from './geo.js';

const ZERO = BigDecimal.fromBigInt(0n);

type TcoLogSample = {
	readonly kind: 'inspection' | 'maintenance' | 'fuel' | 'incident';
	readonly cost?: string | null;
	readonly details?:
		| { readonly kind: 'inspection' }
		| { readonly kind: 'maintenance' }
		| {
				readonly kind: 'fuel';
				readonly fuel_liters?: number | null;
				readonly km_per_liter?: number | null;
		  }
		| { readonly kind: 'incident' }
		| null;
};

type TcoSummary = {
	readonly totalAmount: string;
	readonly maintenanceAmount: string;
	readonly fuelAmount: string;
	readonly incidentAmount: string;
	readonly currency: string;
	readonly avgKmPerLiter: string | null;
	readonly costPerKm: string | null;
};

/** Computes unified Total Cost of Ownership (TCO) and fuel efficiency from `vehicle_logs` and distance. */
export function computeTcoSummary(
	logs: readonly TcoLogSample[],
	totalDistanceKm: number | string | null | undefined
): TcoSummary {
	let total = ZERO;
	let maintenance = ZERO;
	let fuel = ZERO;
	let incident = ZERO;
	let kmlSum = ZERO;
	let kmlCount = 0;

	for (const log of logs) {
		if (log.cost != null && log.cost.trim() !== '') {
			const amt = toDecimal(log.cost, ZERO);
			total = BigDecimal.sum(total, amt);
			if (log.kind === 'maintenance') maintenance = BigDecimal.sum(maintenance, amt);
			else if (log.kind === 'fuel') fuel = BigDecimal.sum(fuel, amt);
			else if (log.kind === 'incident') incident = BigDecimal.sum(incident, amt);
		}
		if (
			log.kind === 'fuel' &&
			log.details?.kind === 'fuel' &&
			log.details.km_per_liter != null &&
			log.details.km_per_liter > 0
		) {
			kmlSum = BigDecimal.sum(kmlSum, toDecimal(log.details.km_per_liter, ZERO));
			kmlCount++;
		}
	}

	const distDec = toDecimal(totalDistanceKm, ZERO);
	const costPerKm = BigDecimal.isGreaterThan(distDec, ZERO)
		? formatBigDecimal(BigDecimal.divideUnsafe(total, distDec), 2)
		: null;
	const avgKmPerLiter =
		kmlCount > 0
			? formatBigDecimal(
					BigDecimal.divideUnsafe(kmlSum, BigDecimal.fromBigInt(BigInt(kmlCount))),
					2
				)
			: null;

	return {
		totalAmount: formatBigDecimal(total, 2),
		maintenanceAmount: formatBigDecimal(maintenance, 2),
		fuelAmount: formatBigDecimal(fuel, 2),
		incidentAmount: formatBigDecimal(incident, 2),
		currency: 'SGD',
		avgKmPerLiter,
		costPerKm
	};
}

type DriverScorecard = {
	readonly completedRoutes: number;
	readonly totalDistanceKm: string;
	readonly overspeedCount: number;
	readonly incidentCount: number;
	readonly safetyScore: number;
	readonly avgKmPerLiter: string | null;
};

/** Derives a driver safety & efficiency scorecard directly from routes, alerts, and logs (no stored counters). */
export function computeDriverScorecard(input: {
	readonly routes: readonly {
		readonly status: string;
		readonly actual_distance_km?: string | null;
		readonly planned_distance_km?: string | null;
	}[];
	readonly alerts: readonly {
		readonly alert_type: string;
		readonly occurrence_count?: number | null;
	}[];
	readonly logs: readonly TcoLogSample[];
}): DriverScorecard {
	let completedRoutes = 0;
	let totalKm = ZERO;
	for (const r of input.routes) {
		if (r.status === 'completed' || r.status === 'arrived') completedRoutes++;
		const km = r.actual_distance_km ?? r.planned_distance_km;
		if (km != null) totalKm = BigDecimal.sum(totalKm, toDecimal(km, ZERO));
	}

	let overspeedCount = 0;
	for (const a of input.alerts) {
		if (a.alert_type === 'overspeed') overspeedCount += Math.max(1, a.occurrence_count ?? 1);
	}

	let incidentCount = 0;
	for (const l of input.logs) {
		if (l.kind === 'incident') incidentCount++;
	}

	const penalty = Math.min(60, overspeedCount * 4 + incidentCount * 12);
	const safetyScore = Math.max(40, 100 - penalty);
	const tco = computeTcoSummary(input.logs, formatBigDecimal(totalKm, 2));

	return {
		completedRoutes,
		totalDistanceKm: formatBigDecimal(totalKm, 1),
		overspeedCount,
		incidentCount,
		safetyScore,
		avgKmPerLiter: tco.avgKmPerLiter
	};
}
