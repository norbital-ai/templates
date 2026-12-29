// Direct-import formal verification of production Fleet Management route planner (`./+service.ts`).
// Proves stop assignment bijection (every stop assigned once, zero drops/duplicates) and monotonic ETA arrivals.
import { planRuns, readStopLines, runTimes } from './+service.ts';

type CrewCount = 1 | 2;
type StopCount = 1 | 2 | 3 | 4;

const CREWS = [
	{ id: 'c1', origin: { lat: 1.3, lng: 103.8 } },
	{ id: 'c2', origin: { lat: 1.38, lng: 103.9 } }
] as const;

const STOPS = [
	{ id: 's1', location: { lat: 1.31, lng: 103.81 } },
	{ id: 's2', location: { lat: 1.33, lng: 103.84 } },
	{ id: 's3', location: { lat: 1.36, lng: 103.87 } },
	{ id: 's4', location: { lat: 1.39, lng: 103.92 } }
] as const;

let crewCount: CrewCount = 1;
let stopCount: StopCount = 1;

export function addCrew() {
	if (crewCount < 2) crewCount = 2;
}

export function addStop() {
	stopCount = stopCount === 1 ? 2 : stopCount === 2 ? 3 : 4;
}

export function resetDispatch(c: CrewCount, s: StopCount) {
	crewCount = c;
	stopCount = s;
}

/** `planRuns` partitions all stops across crews without dropping or duplicating any stop, with monotonic arrival times. */
export function routePlannerCoversAllStopsOnceWithMonotonicEtas() {
	const activeCrews = CREWS.slice(0, crewCount);
	const activeStops = STOPS.slice(0, stopCount);
	const runs = planRuns(activeCrews, activeStops);
	const assigned = runs.flatMap((r) => r.stops.map((s) => s.id));
	if (assigned.length !== activeStops.length) return false;
	if (new Set(assigned).size !== activeStops.length) return false;
	for (const run of runs) {
		if (run.legs.length !== run.stops.length) return false;
		const times = runTimes(run.legs);
		if (times.arrivals.length !== run.stops.length) return false;
		for (let i = 0; i < times.arrivals.length; i++) {
			const cur = times.arrivals[i];
			const prev = times.arrivals[i - 1];
			if (cur === undefined || cur < 1) return false;
			if (prev !== undefined && cur < prev) return false;
		}
	}
	const pasted = readStopLines(
		'Consignee | Address | Qty | DO | Coords\nAcme | 10 Tuas Rd | 3 | DO-1 | 1.31, 103.81\nBad | 10 Tuas Rd | -2\nHarbor, 5 Pier Rd, 1.32, 103.82'
	);
	if (
		pasted.length !== 3 ||
		pasted[0]?.stop?.ordered_qty !== '3.00' ||
		pasted[1]?.stop !== null ||
		pasted[2]?.stop?.consignee_name !== 'Harbor'
	) {
		return false;
	}
	return true;
}
