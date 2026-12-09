import { haversineKm, type GeoPoint } from './geo.js';

/** One vehicle's run: the stops it makes, in order. */
export type PlannedRun<C, S> = {
	readonly crew: C;
	readonly stops: readonly S[];
	/** Minutes to drive to each stop from the one before it, the first from where the crew starts. */
	readonly legs: readonly number[];
};

/** The most stops on one run: a route holds this many waypoints. */
export const MAX_STOPS_PER_RUN = 100;

/** Minutes to unload at a stop. */
const UNLOAD_MINUTES = 10;
/** A road is this much longer than the straight line, and driven at this speed. */
const ROAD_FACTOR = 1.22;
const ROAD_KMH = 42;
/** What a minute more than the lightest run costs, against a minute's drive. */
const BALANCE_WEIGHT = 0.65;
/** The plan's worth: how long its longest run takes, against all the driving in it. */
const LONGEST_WEIGHT = 0.55;
const DRIVING_WEIGHT = 0.45;
/** A move must be worth this many minutes; the search stops after this many passes. */
const WORTHWHILE = 0.05;
const PASSES = 20;

/** Minutes between two points by road, as the crow's distance suggests. */
const roadMinutes = (from: GeoPoint, to: GeoPoint): number =>
	((haversineKm(from, to) * ROAD_FACTOR) / ROAD_KMH) * 60;

type Run = { readonly start: number; readonly stops: number[]; drive: number };
/** Minutes from a stop or start to a stop; none to a run's end. */
type Leg = (from: number, to: number | undefined) => number;

const loadOf = (run: Run): number => run.drive + run.stops.length * UNLOAD_MINUTES;

/** What each position costs a run to take `stop`, and the cheapest of them. */
function cheapestPlace(run: Run, stop: number, leg: Leg): { at: number; added: number } {
	let best = { at: 0, added: Number.POSITIVE_INFINITY };
	for (let at = 0; at <= run.stops.length; at++) {
		const before = run.stops[at - 1] ?? run.start;
		const after = run.stops[at];
		const added = leg(before, stop) + leg(stop, after) - leg(before, after);
		if (added < best.added) best = { at, added };
	}
	return best;
}

/** Reverses any stretch of a run that crosses itself (2-opt). */
function untangle(run: Run, leg: Leg): void {
	const { start, stops } = run;
	for (let pass = 0, better = true; better && pass < PASSES; pass++) {
		better = false;
		for (let i = 0; i < stops.length - 1; i++) {
			for (let j = i + 1; j < stops.length; j++) {
				const first = stops[i];
				const last = stops[j];
				if (first === undefined || last === undefined) continue;
				const before = stops[i - 1] ?? start;
				const after = stops[j + 1];
				const saved = leg(before, first) + leg(last, after) - leg(before, last) - leg(first, after);
				if (saved <= 1e-6) continue;
				stops.splice(i, j - i + 1, ...stops.slice(i, j + 1).reverse());
				better = true;
			}
		}
	}
	let at = start;
	run.drive = 0;
	for (const stop of stops) {
		run.drive += leg(at, stop);
		at = stop;
	}
}

/** Groups the stops by place: first the far-apart ones, one a run, then each other stop where it costs least. */
function byPlace(count: number, starts: readonly number[], leg: Leg): Run[] {
	const open = new Set(Array.from({ length: count }, (_, stop) => stop));
	const free = new Set(starts);
	const runs: Run[] = [];
	// how far each stop is from the nearest chosen so far; the first choice is the one farthest from where they start
	const apart = new Map([...open].map((stop) => [stop, leg(starts[0] ?? 0, stop)]));
	while (runs.length < Math.min(starts.length, count)) {
		let seed = -1;
		let farthest = -1;
		for (const stop of open) {
			const distance = apart.get(stop) ?? 0;
			if (distance > farthest) [seed, farthest] = [stop, distance];
		}
		let start = -1;
		let nearest = Number.POSITIVE_INFINITY;
		for (const candidate of free) {
			const minutes = leg(candidate, seed);
			if (minutes < nearest) [start, nearest] = [candidate, minutes];
		}
		for (const stop of open) {
			const distance = leg(seed, stop);
			apart.set(
				stop,
				runs.length === 0 ? distance : Math.min(apart.get(stop) ?? distance, distance)
			);
		}
		open.delete(seed);
		free.delete(start);
		runs.push({ start, stops: [seed], drive: nearest });
	}

	// each open stop's cheapest place in each run, worked out again only for the run that changed
	const places = runs.map(
		(run) => new Map([...open].map((stop) => [stop, cheapestPlace(run, stop, leg)]))
	);
	while (open.size > 0) {
		const lightest = Math.min(...runs.map(loadOf));
		let chosen: { index: number; run: Run; stop: number; at: number; added: number } | null = null;
		let cheapest = Number.POSITIVE_INFINITY;
		for (const [index, run] of runs.entries()) {
			if (run.stops.length === MAX_STOPS_PER_RUN) continue;
			for (const stop of open) {
				const place = places[index]?.get(stop);
				if (place === undefined) continue;
				const over = loadOf(run) + place.added + UNLOAD_MINUTES - lightest;
				const cost = place.added + BALANCE_WEIGHT * Math.max(0, over);
				if (cost < cheapest) [chosen, cheapest] = [{ index, run, stop, ...place }, cost];
			}
		}
		if (chosen === null) break;
		const { index, run, stop, at, added } = chosen;
		run.stops.splice(at, 0, stop);
		run.drive += added;
		open.delete(stop);
		places[index] = new Map([...open].map((other) => [other, cheapestPlace(run, other, leg)]));
	}
	return runs;
}

/** Moves stops to the run they suit better until no move is worth it. No run is left without a stop. */
function improve(runs: readonly Run[], leg: Leg): void {
	const worth = (longest: number, driving: number): number =>
		LONGEST_WEIGHT * longest + DRIVING_WEIGHT * driving;
	for (const run of runs) untangle(run, leg);
	for (let pass = 0, moved = true; moved && pass < PASSES; pass++) {
		moved = false;
		for (const from of runs) {
			for (const stop of [...from.stops]) {
				if (from.stops.length === 1) break;
				const at = from.stops.indexOf(stop);
				const before = from.stops[at - 1] ?? from.start;
				const after = from.stops[at + 1];
				const saved = leg(before, stop) + leg(stop, after) - leg(before, after);
				const driving = runs.reduce((sum, run) => sum + run.drive, 0);
				// a move changes two runs' loads, so the longest of the others is among the three longest
				const longest = [...runs].sort((a, b) => loadOf(b) - loadOf(a)).slice(0, 3);
				let best: { run: Run; at: number; added: number } | null = null;
				let least = worth(longest[0] === undefined ? 0 : loadOf(longest[0]), driving) - WORTHWHILE;
				for (const to of runs) {
					if (to === from || to.stops.length === MAX_STOPS_PER_RUN) continue;
					const place = cheapestPlace(to, stop, leg);
					const other = longest.find((run) => run !== from && run !== to);
					const next = worth(
						Math.max(
							loadOf(from) - saved - UNLOAD_MINUTES,
							loadOf(to) + place.added + UNLOAD_MINUTES,
							other === undefined ? 0 : loadOf(other)
						),
						driving - saved + place.added
					);
					if (next < least) [best, least] = [{ run: to, ...place }, next];
				}
				if (best === null) continue;
				from.stops.splice(at, 1);
				best.run.stops.splice(best.at, 0, stop);
				untangle(from, leg);
				untangle(best.run, leg);
				moved = true;
			}
		}
	}
}

/**
 * Plans who makes which stops: grouped by place, balancing how long each run takes against how much is driven. Each
 * crew makes at most one run, of at most `MAX_STOPS_PER_RUN` stops, so give it no more stops than its crews can carry.
 */
export function planRuns<
	C extends { readonly origin: GeoPoint },
	S extends { readonly location: GeoPoint }
>(crews: readonly C[], stops: readonly S[]): readonly PlannedRun<C, S>[] {
	if (crews.length === 0 || stops.length === 0) return [];
	// every leg once, the crews' starts after the stops
	const count = stops.length;
	const places = [...stops.map((stop) => stop.location), ...crews.map((crew) => crew.origin)];
	const minutes = new Float64Array(places.length * count);
	for (const [from, place] of places.entries()) {
		for (const [to, stop] of stops.entries())
			minutes[from * count + to] = roadMinutes(place, stop.location);
	}
	const leg: Leg = (from, to) => (to === undefined ? 0 : (minutes[from * count + to] ?? 0));

	const runs = byPlace(
		count,
		crews.map((_, crew) => count + crew),
		leg
	);
	improve(runs, leg);

	return runs.flatMap((run) => {
		const crew = crews[run.start - count];
		if (crew === undefined) return [];
		return [
			{
				crew,
				stops: run.stops.flatMap((stop) => stops[stop] ?? []),
				legs: run.stops.map((stop, at) => leg(run.stops[at - 1] ?? run.start, stop))
			}
		];
	});
}

/** When a run driven in these legs reaches each stop, and when it has unloaded at the last, in minutes after it leaves. */
export function runTimes(legs: readonly number[]): {
	readonly arrivals: readonly number[];
	readonly minutes: number;
} {
	let clock = 0;
	const arrivals = legs.map((leg) => {
		const arrival = clock + leg;
		clock = arrival + UNLOAD_MINUTES;
		return Math.max(1, Math.round(arrival));
	});
	return { arrivals, minutes: Math.round(clock) };
}
