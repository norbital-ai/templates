import {
	formatDecimal,
	haversineKm,
	roundCoord,
	UNLOAD_MINUTES,
	type GeoPoint
} from '../geo/+service.ts';

export type PlannedRun<C, S> = {
	readonly crew: C;
	readonly stops: readonly S[];
	readonly legs: readonly number[];
};

export const MAX_STOPS_PER_RUN = 100;
const ROAD_FACTOR = 1.22;
const ROAD_KMH = 42;
const BALANCE_WEIGHT = 0.65;
const LONGEST_WEIGHT = 0.55;
const DRIVING_WEIGHT = 0.45;
const WORTHWHILE = 0.05;
const PASSES = 20;

const roadMinutes = (from: GeoPoint, to: GeoPoint): number =>
	((haversineKm(from, to) * ROAD_FACTOR) / ROAD_KMH) * 60;

type Run = { readonly start: number; readonly stops: number[]; drive: number };
type Leg = (from: number, to: number | undefined) => number;

const loadOf = (run: Run): number => run.drive + run.stops.length * UNLOAD_MINUTES;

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

function byPlace(count: number, starts: readonly number[], leg: Leg): Run[] {
	const open = new Set(Array.from({ length: count }, (_, stop) => stop));
	const free = new Set(starts);
	const runs: Run[] = [];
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

export function planRuns<
	C extends { readonly origin: GeoPoint },
	S extends { readonly location: GeoPoint }
>(crews: readonly C[], stops: readonly S[]): readonly PlannedRun<C, S>[] {
	if (crews.length === 0 || stops.length === 0) return [];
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

/** A pasted line, and the stop it names; `null` when it cannot be read. */
export type PastedLine = {
	readonly line: string;
	readonly stop: {
		readonly consignee_name: string;
		readonly address: string;
		readonly ordered_qty: string;
		readonly do_reference: string | null;
		/** Where it is, when the line says; else the address finds it. */
		readonly location: GeoPoint | null;
	} | null;
};

const HEADER = /^consignee.*address/i;
const POINT = /^(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)$/;
/** `<name>, <address>, <lat>, <lng>` or `<address> @<lat>, <lng>`: only written with decimals are they coordinates. */
const WITH_POINT = /^(.+?)\s*[,@]\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)$/;

function pointOf(lat: string | undefined, lng: string | undefined): GeoPoint | null {
	const point = { lat: roundCoord(Number(lat)), lng: roundCoord(Number(lng)) };
	return Math.abs(point.lat) <= 90 && Math.abs(point.lng) <= 180 ? point : null;
}

function readStop(line: string): PastedLine['stop'] {
	if (/[|\t]/.test(line)) {
		const [name = '', place = '', quantity = '', reference = '', ...at] = line
			.split(/[|\t]/)
			.map((cell) => cell.trim());
		const address = place || name;
		const ordered = quantity === '' ? 1 : Number(quantity);
		const written = at.filter((cell) => cell !== '').join(',');
		const found = POINT.exec(written);
		const location = found === null ? null : pointOf(found[1], found[2]);
		if (address === '' || !(ordered > 0) || (written !== '' && location === null)) return null;
		return {
			consignee_name: name || address,
			address,
			ordered_qty: formatDecimal(ordered, 2),
			do_reference: reference || null,
			location
		};
	}
	const [, named = line, lat, lng] = WITH_POINT.exec(line) ?? [];
	const location = lat === undefined ? null : pointOf(lat, lng);
	if (lat !== undefined && location === null) return null;
	// only beside coordinates is a comma the end of the name: an address has commas of its own
	const comma = location === null ? -1 : named.indexOf(',');
	return {
		consignee_name: comma === -1 ? named : named.slice(0, comma).trim(),
		address: comma === -1 ? named : named.slice(comma + 1).trim(),
		ordered_qty: '1.00',
		do_reference: null,
		location
	};
}

/**
 * Reads a pasted list of stops, one a line: `Consignee | Address | Qty | DO | lat, lng` (or the same columns copied
 * from a sheet), `Consignee, Address, lat, lng`, or an address alone. A header line is skipped.
 */
export const readStopLines = (text: string): readonly PastedLine[] =>
	text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line !== '' && !HEADER.test(line))
		.map((line) => ({ line, stop: readStop(line) }));
