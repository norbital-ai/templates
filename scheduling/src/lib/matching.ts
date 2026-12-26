/**
 * Pure scheduling and matching rules: which providers satisfy hard requirements and how feasible
 * candidates rank.
 *
 * Hard: provider is active, holds the service's skill, works that weekday and local hours, is not on
 * time off, and has no overlapping appointment once travel time plus turnaround buffer is added on
 * both sides.
 * Soft: added route travel plus marginal squared weekly utilization. Recurring continuity adds a small
 * preference bonus; ties preserve scarce skills. Existing appointments never move during matching.
 *
 * Drive times use cached Google Routes legs (~1 km grid squares) when available, else Haversine estimate.
 */
import { PlainDate, type Id, type Instant, type PlainTime } from '@norbital-ai/fuselage';
import { DateTime, Duration } from 'effect';
import { epochMs, toInstant } from './format.js';

export const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export const REPEATS = ['once', 'weekly', 'fortnightly', 'monthly'] as const;

export const DEFAULTS = {
	slot_interval_minutes: 30,
	buffer_minutes: 15,
	booking_horizon_days: 14,
	eta_limit_minutes: 30,
	eta_check_lead_minutes: 60,
	shift_check_lead_minutes: 120,
	shift_reply_minutes: 60,
	free_change_hours: 24
};

export const BOOKING_AHEAD = 8;
const UNKNOWN_DRIVE_MINUTES = 30;
const KMH = 25;
const LOAD_BALANCE = 180;
const CONTINUITY = 15;

export const normalizeSkill = (value: string): string =>
	value.trim().toLowerCase().replace(/\s+/g, '_');

export type Point = {
	readonly lat: number;
	readonly lng: number;
};

export type Slot = {
	readonly start: Instant;
	readonly end: Instant;
};

export const closedSlot = (slot: {
	readonly start: Instant;
	readonly end: Instant | null;
}): Slot | null => (slot.end === null ? null : { start: slot.start, end: slot.end });

export type Provider = {
	readonly id: Id<'providers'>;
	readonly name: string;
	readonly skills: readonly string[];
	readonly home_location: Point | null;
	readonly work_days: readonly string[];
	readonly day_start: PlainTime;
	readonly day_end: PlainTime;
	readonly status: string;
};

type BusyBase = {
	readonly provider: Id<'providers'>;
	readonly slot: Slot;
	readonly location: Point | null;
};

export type Busy =
	| (BusyBase & { readonly kind: 'assigned'; readonly id: Id<'appointments'> })
	| (BusyBase & { readonly kind: 'proposal'; readonly id: Id<'appointments'> })
	| (BusyBase & { readonly kind: 'planned'; readonly id: string });

type Off = {
	readonly provider: Id<'providers'>;
	readonly period: {
		readonly from: string;
		readonly to: string | null;
	};
};

type Need = {
	readonly skill: string;
	readonly slot: Slot;
	readonly location: Point | null;
	readonly appointment?: string;
};

export type Pool = {
	readonly providers: readonly Provider[];
	readonly busy: readonly Busy[];
	readonly off: readonly Off[];
	readonly drive?: ReadonlyMap<string, number>;
	readonly bufferMinutes?: number;
	readonly slotIntervalMinutes?: number;
};

export type Candidate = {
	readonly provider: Id<'providers'>;
	readonly name: string;
	readonly score: number;
	readonly drive_minutes: number;
	readonly week_hours: number;
};

export type Refusal = 'inactive' | 'skill' | 'day' | 'hours' | 'time_off' | 'booked';

const bufferOf = (pool: Pool): number => pool.bufferMinutes ?? DEFAULTS.buffer_minutes;
const intervalOf = (pool: Pool): number =>
	pool.slotIntervalMinutes ?? DEFAULTS.slot_interval_minutes;

/** The ~1 km square (0.01 deg) containing `p`. */
export const cellOf = (p: Point): string => `${p.lat.toFixed(2)},${p.lng.toFixed(2)}`;

/** Cache key for the directed leg from `a` to `b`, or `null` when unknown or same square. */
export function legOf(a: Point | null, b: Point | null): string | null {
	if (a === null || b === null) return null;
	const from = cellOf(a);
	const to = cellOf(b);
	return from === to ? null : `${from}>${to}`;
}

/** Great-circle (Haversine) kilometres from `a` to `b`. */
export function kilometres(a: Point, b: Point): number {
	const rad = Math.PI / 180;
	const h =
		Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
		Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
	return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** Drive minutes from `a` to `b`: cached Google Routes value when present, else Haversine estimate. */
export function driveMinutes(
	a: Point | null,
	b: Point | null,
	drive?: ReadonlyMap<string, number>
): number {
	if (a === null || b === null) return UNKNOWN_DRIVE_MINUTES;
	const known = drive?.get(legOf(a, b) ?? '');
	if (known !== undefined) return known;
	return Math.ceil((kilometres(a, b) / KMH) * 60);
}

const wallMinutes = (time: PlainTime): number => {
	const [h = '0', m = '0', s = '0'] = time.split(':');
	return Number(h) * 60 + Number(m) + Number(s) / 60;
};

export function workingNow(
	provider: Pick<Provider, 'status' | 'work_days' | 'day_start' | 'day_end'>,
	now: string | number,
	zone: string
): boolean {
	const parts = DateTime.toParts(DateTime.makeZonedUnsafe(now, { timeZone: zone }));
	const minutes = parts.hour * 60 + parts.minute + parts.second / 60;
	return (
		provider.status === 'active' &&
		provider.work_days.some((d) => d === DAYS.at(parts.weekDay)) &&
		minutes >= wallMinutes(provider.day_start) &&
		minutes < wallMinutes(provider.day_end)
	);
}

type IndexedBusy = {
	readonly busy: Busy;
	readonly startMs: number;
	readonly endMs: number;
	readonly minutes: number;
	readonly day: string;
};

type IndexedProvider = {
	readonly provider: Provider;
	readonly skills: ReadonlySet<string>;
	readonly skillList: readonly string[];
	readonly workDays: ReadonlySet<string>;
	readonly startMin: number;
	readonly endMin: number;
	readonly dayCapacity: number;
	readonly off: readonly Off[];
};

type PoolIndex = {
	readonly pool: Pool;
	readonly zone: string;
	readonly bufferMinutes: number;
	readonly providers: ReadonlyMap<Id<'providers'>, IndexedProvider>;
	readonly skillCounts: ReadonlyMap<string, number>;
	readonly byProvider: Map<Id<'providers'>, IndexedBusy[]>;
	readonly byProviderDay: Map<string, IndexedBusy[]>;
};

const localDateOf = (instant: string, zone: string): string =>
	DateTime.formatIsoDate(DateTime.makeZonedUnsafe(instant, { timeZone: zone }));

const indexBusy = (busy: Busy, zone: string): IndexedBusy => {
	const startMs = epochMs(busy.slot.start);
	const endMs = epochMs(busy.slot.end);
	return {
		busy,
		startMs,
		endMs,
		minutes: (endMs - startMs) / 60_000,
		day: localDateOf(busy.slot.start, zone)
	};
};

function addIndexedBusy(index: PoolIndex, item: IndexedBusy) {
	const list = index.byProvider.get(item.busy.provider);
	if (list === undefined) index.byProvider.set(item.busy.provider, [item]);
	else list.push(item);
	const key = `${item.busy.provider}|${item.day}`;
	const dayList = index.byProviderDay.get(key);
	if (dayList === undefined) index.byProviderDay.set(key, [item]);
	else {
		dayList.push(item);
		dayList.sort((a, b) => a.startMs - b.startMs);
	}
}

function removeIndexedBusy(index: PoolIndex, provider: Id<'providers'>, id: string, day: string) {
	const list = index.byProvider.get(provider);
	if (list !== undefined) {
		const idx = list.findIndex((x) => x.busy.id === id);
		if (idx >= 0) list.splice(idx, 1);
	}
	const key = `${provider}|${day}`;
	const dayList = index.byProviderDay.get(key);
	if (dayList !== undefined) {
		const idx = dayList.findIndex((x) => x.busy.id === id);
		if (idx >= 0) dayList.splice(idx, 1);
	}
}

function buildIndex(pool: Pool, zone: string): PoolIndex {
	const offByProvider = new Map<Id<'providers'>, Off[]>();
	for (const o of pool.off) {
		const list = offByProvider.get(o.provider);
		if (list === undefined) offByProvider.set(o.provider, [o]);
		else list.push(o);
	}
	const providers = new Map<Id<'providers'>, IndexedProvider>();
	const skillCounts = new Map<string, number>();
	for (const p of pool.providers) {
		const skillList = [...new Set(p.skills.map(normalizeSkill))];
		const startMin = wallMinutes(p.day_start);
		const endMin = wallMinutes(p.day_end);
		providers.set(p.id, {
			provider: p,
			skills: new Set(skillList),
			skillList,
			workDays: new Set(p.work_days),
			startMin,
			endMin,
			dayCapacity: endMin - startMin,
			off: offByProvider.get(p.id) ?? []
		});
		if (p.status === 'active')
			for (const s of skillList) skillCounts.set(s, (skillCounts.get(s) ?? 0) + 1);
	}
	const index: PoolIndex = {
		pool,
		zone,
		bufferMinutes: bufferOf(pool),
		providers,
		skillCounts,
		byProvider: new Map(),
		byProviderDay: new Map()
	};
	for (const b of pool.busy)
		if (providers.has(b.provider)) addIndexedBusy(index, indexBusy(b, zone));
	return index;
}

type ParsedNeed = {
	readonly need: Need;
	readonly wantSkill: string;
	readonly startMs: number;
	readonly endMs: number;
	readonly lengthMin: number;
	readonly day: string;
	readonly weekDay: string | undefined;
	readonly startMin: number;
	readonly mondayIso: string;
	readonly sundayIso: string;
	readonly weekDays: readonly { readonly day: string; readonly weekDay: string | undefined }[];
};

function parseNeed(need: Need, zone: string): ParsedNeed {
	const startMs = epochMs(need.slot.start);
	const endMs = epochMs(need.slot.end);
	const local = DateTime.makeZonedUnsafe(startMs, { timeZone: zone });
	const parts = DateTime.toParts(local);
	const monday = DateTime.startOf(local, 'week', { weekStartsOn: 1 });
	const weekDays = Array.from({ length: 7 }, (_, i) => {
		const d = DateTime.add(monday, { days: i });
		return { day: DateTime.formatIsoDate(d), weekDay: DAYS.at(DateTime.toParts(d).weekDay) };
	});
	const firstDay = weekDays[0]?.day ?? DateTime.formatIsoDate(monday);
	const lastDay = weekDays[6]?.day ?? firstDay;
	return {
		need,
		wantSkill: normalizeSkill(need.skill),
		startMs,
		endMs,
		lengthMin: (endMs - startMs) / 60_000,
		day: DateTime.formatIsoDate(local),
		weekDay: DAYS.at(parts.weekDay),
		startMin: parts.hour * 60 + parts.minute + parts.second / 60 + parts.millisecond / 60_000,
		mondayIso: firstDay,
		sundayIso: lastDay,
		weekDays
	};
}

function refusalIndexed(ip: IndexedProvider, parsed: ParsedNeed, index: PoolIndex): Refusal | null {
	if (ip.provider.status !== 'active') return 'inactive';
	if (!ip.skills.has(parsed.wantSkill)) return 'skill';
	if (parsed.weekDay === undefined || !ip.workDays.has(parsed.weekDay)) return 'day';
	if (parsed.startMin < ip.startMin || parsed.startMin + parsed.lengthMin > ip.endMin)
		return 'hours';
	if (
		ip.off.some(
			(o) => o.period.from <= parsed.day && (o.period.to === null || parsed.day <= o.period.to)
		)
	)
		return 'time_off';
	const list = index.byProvider.get(ip.provider.id);
	if (list !== undefined) {
		const settle = index.bufferMinutes;
		const drive = index.pool.drive;
		for (const item of list) {
			if (item.busy.id === parsed.need.appointment) continue;
			const [first, second] =
				item.startMs < parsed.startMs
					? [item.busy.location, parsed.need.location]
					: [parsed.need.location, item.busy.location];
			const padMs = (driveMinutes(first, second, drive) + settle) * 60_000;
			if (parsed.startMs < item.endMs + padMs && item.startMs < parsed.endMs + padMs)
				return 'booked';
		}
	}
	return null;
}

function detourIndexed(ip: IndexedProvider, parsed: ParsedNeed, index: PoolIndex): number {
	const day = index.byProviderDay.get(`${ip.provider.id}|${parsed.day}`) ?? [];
	let before: IndexedBusy | undefined;
	let after: IndexedBusy | undefined;
	for (const item of day) {
		if (item.busy.id === parsed.need.appointment) continue;
		if (item.endMs <= parsed.startMs && (before === undefined || item.endMs > before.endMs))
			before = item;
		if (item.startMs >= parsed.endMs && (after === undefined || item.startMs < after.startMs))
			after = item;
	}
	const from = before === undefined ? ip.provider.home_location : before.busy.location;
	const drive = index.pool.drive;
	if (after === undefined) return driveMinutes(from, parsed.need.location, drive);
	return Math.max(
		0,
		driveMinutes(from, parsed.need.location, drive) +
			driveMinutes(parsed.need.location, after.busy.location, drive) -
			driveMinutes(from, after.busy.location, drive)
	);
}

function weeklyLoadIndexed(ip: IndexedProvider, parsed: ParsedNeed, index: PoolIndex) {
	let service = 0;
	let travel = 0;
	const drive = index.pool.drive;
	let workingDays = 0;
	for (const wd of parsed.weekDays) {
		const dayList = index.byProviderDay.get(`${ip.provider.id}|${wd.day}`);
		if (dayList !== undefined && dayList.length > 0) {
			let prev = ip.provider.home_location;
			for (const item of dayList) {
				if (item.busy.id === parsed.need.appointment) continue;
				service += item.minutes;
				travel += driveMinutes(prev, item.busy.location, drive);
				prev = item.busy.location;
			}
		}
		if (
			wd.weekDay !== undefined &&
			ip.workDays.has(wd.weekDay) &&
			!ip.off.some(
				(o) => o.period.from <= wd.day && (o.period.to === null || wd.day <= o.period.to)
			)
		)
			workingDays += 1;
	}
	return { service, minutes: service + travel, capacity: workingDays * ip.dayCapacity };
}

function rankIndexed(
	parsed: ParsedNeed,
	index: PoolIndex,
	keep: Id<'providers'> | null = null,
	allowed?: ReadonlySet<Id<'providers'>>
): Candidate[] {
	const results: { readonly extra: number; readonly candidate: Candidate }[] = [];
	for (const ip of index.providers.values()) {
		if (allowed !== undefined && !allowed.has(ip.provider.id)) continue;
		if (refusalIndexed(ip, parsed, index) !== null) continue;
		const drive = detourIndexed(ip, parsed, index);
		const load = weeklyLoadIndexed(ip, parsed, index);
		const added = parsed.lengthMin + drive;
		const balance =
			(LOAD_BALANCE * ((load.minutes + added) ** 2 - load.minutes ** 2)) /
			Math.max(1, load.capacity) ** 2;
		let extra = 0;
		for (const skill of ip.skillList)
			if (skill !== parsed.wantSkill) extra += 1 / Math.max(1, index.skillCounts.get(skill) ?? 1);
		results.push({
			extra,
			candidate: {
				provider: ip.provider.id,
				name: ip.provider.name,
				score: -drive - balance + (ip.provider.id === keep ? CONTINUITY : 0),
				drive_minutes: drive,
				week_hours: Math.round((load.service / 60) * 10) / 10
			}
		});
	}
	return results
		.sort(
			(a, b) =>
				b.candidate.score - a.candidate.score ||
				a.extra - b.extra ||
				a.candidate.name.localeCompare(b.candidate.name) ||
				a.candidate.provider.localeCompare(b.candidate.provider)
		)
		.map(({ candidate }) => candidate);
}

/** First hard requirement `provider` fails for `need`, or `null` when eligible. */
export function refusal(provider: Provider, need: Need, pool: Pool, zone: string): Refusal | null {
	if (provider.status !== 'active') return 'inactive';
	const wantSkill = normalizeSkill(need.skill);
	if (!provider.skills.some((s) => normalizeSkill(s) === wantSkill)) return 'skill';
	const startMs = epochMs(need.slot.start);
	const endMs = epochMs(need.slot.end);
	const local = DateTime.makeZonedUnsafe(startMs, { timeZone: zone });
	const parts = DateTime.toParts(local);
	const date = DateTime.formatIsoDate(local);
	const minutes = parts.hour * 60 + parts.minute + parts.second / 60 + parts.millisecond / 60_000;
	const length = (endMs - startMs) / 60_000;
	if (!provider.work_days.some((d) => d === DAYS.at(parts.weekDay))) return 'day';
	if (minutes < wallMinutes(provider.day_start) || minutes + length > wallMinutes(provider.day_end))
		return 'hours';
	if (
		pool.off.some(
			(o) =>
				o.provider === provider.id &&
				o.period.from <= date &&
				(o.period.to === null || date <= o.period.to)
		)
	)
		return 'time_off';
	const settle = bufferOf(pool);
	const drive = pool.drive;
	for (const b of pool.busy) {
		if (b.provider !== provider.id || b.id === need.appointment) continue;
		const bStart = epochMs(b.slot.start);
		const bEnd = epochMs(b.slot.end);
		const [first, second] =
			bStart < startMs ? [b.location, need.location] : [need.location, b.location];
		const padMs = (driveMinutes(first, second, drive) + settle) * 60_000;
		if (startMs < bEnd + padMs && bStart < endMs + padMs) return 'booked';
	}
	return null;
}

/** Feasible providers ranked by route insertion cost and marginal utilization. */
export function rank(
	need: Need,
	pool: Pool,
	zone: string,
	keep: Id<'providers'> | null = null
): Candidate[] {
	return rankIndexed(parseNeed(need, zone), buildIndex(pool, zone), keep);
}

/** Shared planner for availability and confirmation. Writes nothing. */
export function planBooking(
	need: Omit<Need, 'slot'> & { readonly minutes: number },
	starts: readonly Instant[],
	pool: Pool,
	zone: string,
	preferred: readonly Id<'providers'>[] = []
) {
	const providers =
		preferred.length === 0
			? pool.providers
			: preferred.flatMap((id) => pool.providers.filter((p) => p.id === id));
	const index = buildIndex({ ...pool, providers }, zone);
	const appointments: { slot: Slot; provider: Id<'providers'> }[] = [];
	let keep: Id<'providers'> | null = null;
	for (const [i, start] of starts.entries()) {
		const slot = slotOf(start, need.minutes);
		const found = rankIndexed(parseNeed({ ...need, slot }, zone), index, keep);
		const best =
			preferred.length === 0
				? found[0]
				: preferred.flatMap((id) => found.filter((c) => c.provider === id))[0];
		if (best === undefined) return { appointments, missing: i };
		appointments.push({ slot, provider: best.provider });
		addIndexedBusy(
			index,
			indexBusy(
				{
					kind: 'planned',
					id: `planned-${i}`,
					provider: best.provider,
					slot,
					location: need.location
				},
				zone
			)
		);
		keep = best.provider;
	}
	return { appointments, missing: null };
}

/** Union of feasible starts across `days`; recurring starts must satisfy the full horizon. */
export function availableSlots(
	need: Omit<Need, 'slot'> & { readonly minutes: number },
	days: readonly PlainDate[],
	pool: Pool,
	zone: string,
	now: string,
	repeat: (typeof REPEATS)[number] = 'once',
	count = BOOKING_AHEAD,
	preferred: readonly Id<'providers'>[] = []
) {
	const providers = pool.providers.filter(
		(p) => preferred.length === 0 || preferred.includes(p.id)
	);
	const scoped = { ...pool, providers };
	return days.map((day) => {
		const possible = [
			...new Set(
				providers.flatMap((p) =>
					openSlots(p, need, [day], scoped, zone, now).flatMap((open) => open.starts)
				)
			)
		].sort((a, b) => epochMs(a) - epochMs(b));
		if (repeat === 'once') return { day, starts: possible };
		return {
			day,
			starts: possible.filter(
				(start) =>
					planBooking(need, occurrences(start, repeat, count, zone), scoped, zone, preferred)
						.missing === null
			)
		};
	});
}

/** Each provider's appointments grouped by local day, chronologically ordered. */
export function routes(pool: Pool, zone: string): [Busy, ...Busy[]][] {
	const by = new Map<string, [Busy, ...Busy[]]>();
	for (const b of pool.busy) {
		const key = `${b.provider}|${localDateOf(b.slot.start, zone)}`;
		const held = by.get(key);
		if (held === undefined) by.set(key, [b]);
		else held.push(b);
	}
	return [...by.values()].map((day) =>
		day.sort((a, b) => epochMs(a.slot.start) - epochMs(b.slot.start))
	);
}

/** Directed legs driven on a day: home to first appointment, then appointment to appointment. */
export function legsOf(day: readonly Busy[], home: Point | null): [Point | null, Point | null][] {
	let from = home;
	return day.map((b): [Point | null, Point | null] => {
		const leg: [Point | null, Point | null] = [from, b.location];
		from = b.location;
		return leg;
	});
}

/** Unique cache keys queried when matching over `spots`. */
export function lookups(pool: Pool, spots: readonly (Point | null)[], zone: string): string[] {
	const homes = new Map(pool.providers.map((p) => [p.id, p.home_location]));
	const legs = routes(pool, zone).flatMap((day) => legsOf(day, homes.get(day[0].provider) ?? null));
	for (const s of spots) {
		for (const b of pool.busy) legs.push([b.location, s], [s, b.location]);
		for (const p of pool.providers) legs.push([p.home_location, s]);
	}
	return [...new Set(legs.flatMap(([a, b]) => legOf(a, b) ?? []))];
}

function travelMinutes(pool: Pool, zone: string): number {
	const homes = new Map(pool.providers.map((p) => [p.id, p.home_location]));
	return routes(pool, zone).reduce(
		(sum, day) =>
			sum +
			legsOf(day, homes.get(day[0].provider) ?? null).reduce(
				(total, [a, b]) => total + driveMinutes(a, b, pool.drive),
				0
			),
		0
	);
}

/** Relocate-neighborhood local search lowering combined drive and squared weekly utilization. */
export function improve<A extends string>(
	pool: Pool,
	movable: readonly (Omit<Need, 'appointment'> & { readonly appointment: A })[],
	zone: string,
	sweeps = 20
) {
	const index = buildIndex(pool, zone);
	const parsedMovable = movable.map((need) => ({ need, parsed: parseNeed(need, zone) }));
	const currentById = new Map<string, IndexedBusy>();
	for (const list of index.byProvider.values())
		for (const item of list) currentById.set(item.busy.id, item);

	const moves = new Map<A, { from: Id<'providers'>; to: Id<'providers'> }>();
	for (let sweep = 0; sweep < sweeps; sweep++) {
		let moved = false;
		for (const { need, parsed } of parsedMovable) {
			const held = currentById.get(need.appointment);
			if (held === undefined) continue;
			const best = rankIndexed(parsed, index, held.busy.provider)[0];
			if (best === undefined || best.provider === held.busy.provider) continue;
			const nextBusy: Busy = { ...held.busy, provider: best.provider };
			const nextIndexed: IndexedBusy = { ...held, busy: nextBusy };
			removeIndexedBusy(index, held.busy.provider, held.busy.id, held.day);
			addIndexedBusy(index, nextIndexed);
			currentById.set(need.appointment, nextIndexed);
			const from = moves.get(need.appointment)?.from ?? held.busy.provider;
			if (from === best.provider) moves.delete(need.appointment);
			else moves.set(need.appointment, { from, to: best.provider });
			moved = true;
		}
		if (!moved) break;
	}
	const busy = pool.busy.map((b) => currentById.get(b.id)?.busy ?? b);
	return {
		moves: [...moves].map(([appointment, m]) => ({ appointment, ...m })),
		before: travelMinutes(pool, zone),
		after: travelMinutes({ ...pool, busy }, zone),
		busy
	};
}

function skillSimilarity(a: readonly string[], b: readonly string[]): number {
	const setA = new Set(a.map(normalizeSkill));
	const setB = new Set(b.map(normalizeSkill));
	const all = new Set([...setA, ...setB]);
	if (all.size === 0) return 0;
	let shared = 0;
	for (const s of setA) if (setB.has(s)) shared += 1;
	return shared / all.size;
}

/** Start instants of each occurrence at the same local wall time each week, fortnight or month. */
export function occurrences(
	start: string,
	repeat: (typeof REPEATS)[number],
	count: number,
	zone: string
): Instant[] {
	const first = DateTime.makeZonedUnsafe(start, { timeZone: zone });
	const n = repeat === 'once' ? 1 : count;
	return Array.from({ length: n }, (_, i) =>
		toInstant(
			DateTime.makeZonedUnsafe(
				DateTime.toEpochMillis(
					DateTime.add(
						DateTime.makeUnsafe(DateTime.toParts(first)),
						repeat === 'monthly' ? { months: i } : { days: i * (repeat === 'fortnightly' ? 14 : 7) }
					)
				),
				{ timeZone: zone, adjustForTimeZone: true }
			)
		)
	);
}

/** Closed slot of `minutes` starting at `start`. */
export const slotOf = (start: string, minutes: number): Slot => ({
	start: toInstant(DateTime.makeUnsafe(start)),
	end: toInstant(DateTime.add(DateTime.makeUnsafe(start), { minutes }))
});

/**
 * Feasible start times for `provider` on each day in `days`, strictly after `now`: regular grid
 * intervals inside working hours plus exact gap edges derived from adjacent appointments and travel.
 */
export function openSlots(
	provider: Provider,
	need: Omit<Need, 'slot'> & { readonly minutes: number },
	days: readonly PlainDate[],
	pool: Pool,
	zone: string,
	now: string
): { day: PlainDate; starts: Instant[] }[] {
	const QUARTER = 15;
	const step = intervalOf(pool);
	const settle = bufferOf(pool);
	const from = wallMinutes(provider.day_start);
	const to = wallMinutes(provider.day_end) - need.minutes;
	const nowMs = epochMs(now);
	const index = buildIndex({ ...pool, providers: [provider] }, zone);
	const ip = index.providers.get(provider.id);
	const providerBusy = index.byProvider.get(provider.id) ?? [];

	return days.map((day) => {
		if (ip === undefined) return { day, starts: [] };
		const candidates = new Set<number>();
		for (let m = from; m <= to; m += step) candidates.add(m);
		for (const item of providerBusy) {
			if (item.busy.id === need.appointment) continue;
			const startZ = DateTime.makeZonedUnsafe(item.startMs, { timeZone: zone });
			const endZ = DateTime.makeZonedUnsafe(item.endMs, { timeZone: zone });
			if (DateTime.formatIsoDate(endZ) === day) {
				const parts = DateTime.toParts(endZ);
				const arrive =
					parts.hour * 60 +
					parts.minute +
					parts.second / 60 +
					parts.millisecond / 60_000 +
					driveMinutes(item.busy.location, need.location, pool.drive) +
					settle;
				candidates.add(Math.ceil(arrive / QUARTER) * QUARTER);
			}
			if (DateTime.formatIsoDate(startZ) === day) {
				const parts = DateTime.toParts(startZ);
				const leave =
					parts.hour * 60 +
					parts.minute +
					parts.second / 60 +
					parts.millisecond / 60_000 -
					driveMinutes(need.location, item.busy.location, pool.drive) -
					settle -
					need.minutes;
				candidates.add(Math.floor(leave / QUARTER) * QUARTER);
			}
		}
		const starts: Instant[] = [];
		for (const m of [...candidates].sort((a, b) => a - b)) {
			if (m < from || m > to) continue;
			const slot = slotOf(
				DateTime.formatIso(
					DateTime.makeZonedUnsafe(DateTime.add(DateTime.makeUnsafe(day), { minutes: m }), {
						timeZone: zone,
						adjustForTimeZone: true
					})
				),
				need.minutes
			);
			if (
				epochMs(slot.start) > nowMs &&
				refusalIndexed(ip, parseNeed({ ...need, slot }, zone), index) === null
			)
				starts.push(slot.start);
		}
		return { day, starts };
	});
}

export function proposal(
	need: Need,
	departingSkills: readonly string[],
	pool: Pool,
	zone: string,
	minStart: Instant
): { provider: Id<'providers'>; slot: Slot } | null {
	const minutes = Duration.toMinutes(
		DateTime.distance(DateTime.makeUnsafe(need.slot.start), DateTime.makeUnsafe(need.slot.end))
	);
	const minMs = epochMs(minStart);
	const index = buildIndex(pool, zone);
	for (const shift of [0, -60, 60, -120, 120, 1440, 2880, 4320, 5760, 7200, 8640, 10080]) {
		const slot = slotOf(
			DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(need.slot.start), { minutes: shift })),
			minutes
		);
		if (epochMs(slot.start) < minMs) continue;
		const found = rankIndexed(parseNeed({ ...need, slot }, zone), index);
		if (found.length === 0) continue;
		const [best] = found
			.flatMap((c) => {
				const provider = pool.providers.find((p) => p.id === c.provider);
				return provider === undefined
					? []
					: [{ candidate: c, similarity: skillSimilarity(departingSkills, provider.skills) }];
			})
			.sort((a, b) => b.similarity - a.similarity || b.candidate.score - a.candidate.score);
		if (best === undefined) continue;
		return { provider: best.candidate.provider, slot };
	}
	return null;
}

export type ProviderPreference =
	| { readonly mode: 'any' }
	| { readonly mode: 'preferred'; readonly providers: readonly Id<'providers'>[] };

export type BookingSlotRefusal =
	| { readonly key: 'errors.customer_service_required' }
	| { readonly key: 'errors.preferred_provider_required' }
	| { readonly key: 'errors.provider_unavailable' }
	| { readonly key: 'errors.provider_lacks_skill'; readonly values: { readonly name: string } };

export type Rematch = {
	readonly id: Id<'appointments'>;
	readonly slot: Slot;
	readonly skill: string;
	readonly location: Point | null;
	readonly provider: Id<'providers'> | null;
	readonly unavailable_provider: Id<'providers'> | null;
};

export function bookingWindow(
	input: {
		readonly from: PlainDate;
		readonly days: number;
		readonly repeat: (typeof REPEATS)[number];
		readonly appointments?: number;
	},
	tz: string
) {
	const days = Array.from({ length: input.days }, (_, i) => PlainDate.addDays(input.from, i));
	const midnight = (i: number) =>
		DateTime.formatIso(
			DateTime.makeZonedUnsafe(PlainDate.addDays(input.from, i), {
				timeZone: tz,
				adjustForTimeZone: true
			})
		);
	const edge = { from: midnight(0), to: midnight(input.days - 1) };
	return {
		days,
		from: edge.from,
		to:
			occurrences(edge.to, input.repeat, input.appointments ?? BOOKING_AHEAD, tz).at(-1) ?? edge.to
	};
}

export function bookingSlots(
	targetCustomer: { readonly location: Point | null } | null,
	targetService: {
		readonly skill: string;
		readonly duration_minutes: number;
		readonly active: boolean;
	} | null,
	input: {
		readonly preference: ProviderPreference;
		readonly repeat: (typeof REPEATS)[number];
		readonly appointments?: number;
	},
	days: readonly PlainDate[],
	currentPool: Pool,
	tz: string,
	now: string
):
	readonly { readonly day: PlainDate; readonly starts: readonly Instant[] }[] | BookingSlotRefusal {
	if (targetCustomer === null || targetService === null || !targetService.active)
		return { key: 'errors.customer_service_required' };
	const preferred = input.preference.mode === 'preferred' ? input.preference.providers : [];
	if (input.preference.mode === 'preferred' && preferred.length === 0)
		return { key: 'errors.preferred_provider_required' };
	const wantSkill = normalizeSkill(targetService.skill);
	for (const id of preferred) {
		const p = currentPool.providers.find((row) => row.id === id);
		if (p === undefined) return { key: 'errors.provider_unavailable' };
		if (!p.skills.some((s) => normalizeSkill(s) === wantSkill))
			return { key: 'errors.provider_lacks_skill', values: { name: p.name } };
	}
	return availableSlots(
		{
			skill: targetService.skill,
			minutes: targetService.duration_minutes,
			location: targetCustomer.location
		},
		days,
		currentPool,
		tz,
		now,
		input.repeat,
		input.appointments ?? BOOKING_AHEAD,
		preferred
	);
}

export function rebookingWindow(base: PlainDate, count: number, tz: string) {
	const midnight = (i: number) =>
		DateTime.formatIso(
			DateTime.makeZonedUnsafe(PlainDate.addDays(base, i), {
				timeZone: tz,
				adjustForTimeZone: true
			})
		);
	return { from: midnight(0), to: midnight(count - 1) };
}

export function rebookingSlots(
	target: Rematch,
	dates: readonly PlainDate[],
	pool: Pool,
	tz: string,
	now: string
): readonly { readonly day: PlainDate; readonly starts: readonly Instant[] }[] {
	const freed = {
		...pool,
		busy: pool.busy.filter((b) => b.id !== target.id),
		providers: pool.providers.filter((p) => p.id !== target.unavailable_provider)
	};
	const need = {
		skill: target.skill,
		location: target.location,
		minutes: Duration.toMinutes(
			DateTime.distance(
				DateTime.makeUnsafe(target.slot.start),
				DateTime.makeUnsafe(target.slot.end)
			)
		)
	};
	const starts = new Map(dates.map((d) => [d, new Set<Instant>()]));
	for (const p of freed.providers)
		for (const d of openSlots(p, need, dates, freed, tz, now))
			for (const s of d.starts) starts.get(d.day)?.add(s);
	return dates.map((day) => ({
		day,
		starts: [...(starts.get(day) ?? [])].sort((x, y) => epochMs(x) - epochMs(y))
	}));
}

export function candidatesFor(
	target: Rematch,
	slotStart: Instant | undefined,
	pool: Pool,
	tz: string
): Candidate[] {
	const need = {
		skill: target.skill,
		slot: slotOf(
			slotStart ?? target.slot.start,
			Duration.toMinutes(
				DateTime.distance(
					DateTime.makeUnsafe(target.slot.start),
					DateTime.makeUnsafe(target.slot.end)
				)
			)
		),
		location: target.location,
		appointment: target.id
	};
	return rank(
		need,
		{
			...pool,
			providers: pool.providers.filter(
				(p) =>
					(slotStart !== undefined || p.id !== target.provider) &&
					p.id !== target.unavailable_provider
			)
		},
		tz
	);
}
