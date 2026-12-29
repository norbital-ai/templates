// Direct-import formal verification of production Fleet Management analytics service (`./+service.ts`).
// Proves TCO component conservation and driver safety score floor/ceiling bounds.
import { computeDriverScorecard, computeTcoSummary } from './+service.ts';

let maintCost: 0 | 250 = 0;
let fuelCost: 0 | 150 = 0;
let distanceKm: 0 | 500 = 0;
let overspeeds: 0 | 20 = 0;
let incidents: 0 | 6 = 0;

export function recordCosts(m: 0 | 250, f: 0 | 150, d: 0 | 500) {
	maintCost = m;
	fuelCost = f;
	distanceKm = d;
}

export function recordDriverEvents(os: 0 | 20, inc: 0 | 6) {
	overspeeds = os;
	incidents = inc;
}

/** TCO totals equal sum of parts, costPerKm is null iff distance is zero, and safety score stays in [40, 100]. */
export function analyticsInvariantsHold() {
	const tco = computeTcoSummary({
		costByKind: [
			{ kind: 'maintenance', cost: String(maintCost) },
			{ kind: 'fuel', cost: String(fuelCost) }
		],
		distanceKm: String(distanceKm),
		kmPerLiter: distanceKm > 0 ? [8.5, 9.5] : []
	});
	const expectedTotal = maintCost + fuelCost;
	if (Math.abs(Number(tco.totalAmount) - expectedTotal) > 1e-6) return false;
	if (Math.abs(Number(tco.maintenanceAmount) - maintCost) > 1e-6) return false;
	if (Math.abs(Number(tco.fuelAmount) - fuelCost) > 1e-6) return false;
	if (distanceKm === 0 && tco.costPerKm !== null) return false;
	if (distanceKm > 0 && tco.costPerKm === null) return false;

	const card = computeDriverScorecard({
		completedRoutes: distanceKm > 0 ? 2 : 0,
		distancesKm: [String(distanceKm)],
		overspeedCount: overspeeds,
		incidentCount: incidents,
		kmPerLiter: distanceKm > 0 ? [9] : []
	});
	if (card.safetyScore < 40 || card.safetyScore > 100) return false;
	if (overspeeds === 0 && incidents === 0 && card.safetyScore !== 100) return false;
	return Math.abs(Number(card.totalDistanceKm) - distanceKm) <= 1e-6;
}
