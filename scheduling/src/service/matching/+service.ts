// Pure zero-runtime-dep scheduling distance, drive-time, eligibility, ranking, slot planning, and local-search service.
import { Instant, PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import {
	DEFAULTS,
	epochMs,
	formatPartsDate,
	parsePlainDateParts,
	type Busy,
	type Off,
	type Point,
	type Pool,
	type Provider,
	type Slot,
	type ZoneClock
} from '../pool/+service.ts';

export { DEFAULTS, type Busy, type Point, type Pool, type Provider, type Slot, type ZoneClock };

export const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export const REPEATS = ['once', 'weekly', 'fortnightly', 'monthly'] as const;
export const BOOKING_AHEAD = 8;

const UNKNOWN_DRIVE_MINUTES = 30;
const KMH = 25;
const LOAD_BALANCE = 180;
const CONTINUITY = 15;

const cmpText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export type PurePoint = Point;
export type Refusal = 'inactive' | 'skill' | 'day' | 'hours' | 'time_off' | 'booked';
export type PureRefusal = Refusal;

export type PureOffPeriod = {
	readonly from: string;
	readonly to: string | null;
};

export type PureBusyInterval = {
	readonly id: string;
	readonly startMs: number;
	readonly endMs: number;
	readonly location: Point | null;
};

export type PureProviderEligibility = {
	readonly status: string;
	readonly skills: ReadonlySet<string>;
	readonly workDays: ReadonlySet<string>;
	readonly startMin: number;
	readonly endMin: number;
	readonly off: readonly PureOffPeriod[];
};

export type PureSlotNeed = {
	readonly wantSkill: string;
	readonly weekDay: string | undefined;
	readonly day: string;
	readonly startMin: number;
	readonly lengthMin: number;
	readonly startMs: number;
	readonly endMs: number;
	readonly location: Point | null;
	readonly appointment?: string | undefined;
};

export type Need = {
	readonly skill: string;
	readonly slot: Slot;
	readonly location: Point | null;
	readonly appointment?: string;
};

export type Candidate<P extends string = Id<'providers'>> = {
	readonly provider: P;
	readonly name: string;
	readonly score: number;
	readonly drive_minutes: number;
	readonly week_hours: number;
};

export type ProviderPreference<P extends string = Id<'providers'>> =
	{ readonly mode: 'any' } | { readonly mode: 'preferred'; readonly providers: readonly P[] };

export type BookingSlotRefusal =
	| { readonly key: 'errors.customer_service_required' }
	| { readonly key: 'errors.preferred_provider_required' }
	| { readonly key: 'errors.provider_unavailable' }
	| { readonly key: 'errors.provider_lacks_skill'; readonly values: { readonly name: string } };

export type Rematch<P extends string = Id<'providers'>, A extends string = Id<'appointments'>> = {
	readonly id: A;
	readonly slot: Slot;
	readonly skill: string;
	readonly location: Point | null;
	readonly provider: P | null;
	readonly unavailable_provider: P | null;
};

export const normalizeSkill = (value: string): string =>
	value.trim().toLowerCase().replace(/\s+/g, '_');

export const cellOf = (p: Point): string => `${p.lat.toFixed(2)},${p.lng.toFixed(2)}`;

export function legOf(a: Point | null, b: Point | null): string | null {
	if (a === null || b === null) return null;
	const from = cellOf(a);
	const to = cellOf(b);
	return from === to ? null : `${from}>${to}`;
}

export function kilometres(a: Point, b: Point): number {
	const rad = Math.PI / 180;
	const h =
		Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
		Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
	return 2 * 6371 * Math.asin(Math.sqrt(h));
}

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

const wallMinutes = (time: string): number => {
	const [h = '0', m = '0', s = '0'] = time.split(':');
	return Number(h) * 60 + Number(m) + Number(s) / 60;
};

export const closedSlot = (slot: {
	readonly start: Instant;
	readonly end: Instant | null;
}): Slot | null => (slot.end === null ? null : { start: slot.start, end: slot.end });

/**
 * Evaluates hard scheduling constraints in strict precedence order:
 * `inactive` -> `skill` -> `day` -> `hours` -> `time_off` -> `booked` (including travel + buffer padding).
 */
export function evaluateProviderRefusal(
	provider: PureProviderEligibility,
	need: PureSlotNeed,
	busy: readonly PureBusyInterval[],
	bufferMinutes: number,
	drive?: ReadonlyMap<string, number>
): Refusal | null {
	if (provider.status !== 'active') return 'inactive';
	if (!provider.skills.has(need.wantSkill)) return 'skill';
	if (need.weekDay === undefined || !provider.workDays.has(need.weekDay)) return 'day';
	if (need.startMin < provider.startMin || need.startMin + need.lengthMin > provider.endMin) {
		return 'hours';
	}
	if (provider.off.some((o) => o.from <= need.day && (o.to === null || need.day <= o.to))) {
		return 'time_off';
	}
	for (const item of busy) {
		if (item.id === need.appointment) continue;
		const [first, second] =
			item.startMs < need.startMs ? [item.location, need.location] : [need.location, item.location];
		const padMs = (driveMinutes(first, second, drive) + bufferMinutes) * 60_000;
		if (need.startMs < item.endMs + padMs && item.startMs < need.endMs + padMs) {
			return 'booked';
		}
	}
	return null;
}

const bufferOf = <P extends string, A extends string>(pool: Pool<P, A>): number =>
	pool.bufferMinutes ?? DEFAULTS.buffer_minutes;
const intervalOf = <P extends string, A extends string>(pool: Pool<P, A>): number =>
	pool.slotIntervalMinutes ?? DEFAULTS.slot_interval_minutes;

export function workingNow<P extends string>(
	provider: Pick<Provider<P>, 'status' | 'work_days' | 'day_start' | 'day_end'>,
	now: string | number,
	clock: ZoneClock
): boolean {
	const ms = typeof now === 'number' ? now : epochMs(now);
	const parts = clock.parts(ms);
	const minutes = parts.hour * 60 + parts.minute + parts.second / 60;
	return (
		provider.status === 'active' &&
		provider.work_days.some((d) => d === DAYS.at(parts.weekDay)) &&
		minutes >= wallMinutes(provider.day_start) &&
		minutes < wallMinutes(provider.day_end)
	);
}

type IndexedBusy<P extends string, A extends string> = {
	readonly busy: Busy<P, A>;
	readonly startMs: number;
	readonly endMs: number;
	readonly minutes: number;
	readonly day: string;
};

type IndexedProvider<P extends string> = {
	readonly provider: Provider<P>;
	readonly skills: ReadonlySet<string>;
	readonly skillList: readonly string[];
	readonly workDays: ReadonlySet<string>;
	readonly startMin: number;
	readonly endMin: number;
	readonly dayCapacity: number;
	readonly off: readonly Off<P>[];
};

type PoolIndex<P extends string, A extends string> = {
	readonly pool: Pool<P, A>;
	readonly clock: ZoneClock;
	readonly bufferMinutes: number;
	readonly providers: ReadonlyMap<P, IndexedProvider<P>>;
	readonly skillCounts: ReadonlyMap<string, number>;
	readonly byProvider: Map<P, IndexedBusy<P, A>[]>;
	readonly byProviderDay: Map<string, IndexedBusy<P, A>[]>;
};

const localDateOf = (ms: number, clock: ZoneClock): PlainDate => formatPartsDate(clock.parts(ms));

const indexBusy = <P extends string, A extends string>(
	busy: Busy<P, A>,
	clock: ZoneClock
): IndexedBusy<P, A> => {
	const startMs = epochMs(busy.slot.start);
	const endMs = epochMs(busy.slot.end);
	return {
		busy,
		startMs,
		endMs,
		minutes: (endMs - startMs) / 60_000,
		day: localDateOf(startMs, clock)
	};
};

function addIndexedBusy<P extends string, A extends string>(
	index: PoolIndex<P, A>,
	item: IndexedBusy<P, A>
) {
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

function removeIndexedBusy<P extends string, A extends string>(
	index: PoolIndex<P, A>,
	provider: P,
	id: string,
	day: string
) {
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

function buildIndex<P extends string, A extends string>(
	pool: Pool<P, A>,
	clock: ZoneClock
): PoolIndex<P, A> {
	const offByProvider = new Map<P, Off<P>[]>();
	for (const o of pool.off) {
		const list = offByProvider.get(o.provider);
		if (list === undefined) offByProvider.set(o.provider, [o]);
		else list.push(o);
	}
	const providers = new Map<P, IndexedProvider<P>>();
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
	const index: PoolIndex<P, A> = {
		pool,
		clock,
		bufferMinutes: bufferOf(pool),
		providers,
		skillCounts,
		byProvider: new Map(),
		byProviderDay: new Map()
	};
	for (const b of pool.busy)
		if (providers.has(b.provider)) addIndexedBusy(index, indexBusy(b, clock));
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
	readonly weekDays: readonly { readonly day: string; readonly weekDay: string | undefined }[];
};

function parseNeed(need: Need, clock: ZoneClock): ParsedNeed {
	const startMs = epochMs(need.slot.start);
	const endMs = epochMs(need.slot.end);
	const parts = clock.parts(startMs);
	const day = formatPartsDate(parts);
	const monday = PlainDate.addDays(day, -((parts.weekDay + 6) % 7));
	const weekDays = Array.from({ length: 7 }, (_, i) => ({
		day: PlainDate.addDays(monday, i),
		weekDay: DAYS[(i + 1) % 7]
	}));
	return {
		need,
		wantSkill: normalizeSkill(need.skill),
		startMs,
		endMs,
		lengthMin: (endMs - startMs) / 60_000,
		day,
		weekDay: DAYS.at(parts.weekDay),
		startMin: parts.hour * 60 + parts.minute + parts.second / 60 + parts.millisecond / 60_000,
		weekDays
	};
}

function refusalIndexed<P extends string, A extends string>(
	ip: IndexedProvider<P>,
	parsed: ParsedNeed,
	index: PoolIndex<P, A>
): Refusal | null {
	const list = index.byProvider.get(ip.provider.id) ?? [];
	return evaluateProviderRefusal(
		{
			status: ip.provider.status,
			skills: ip.skills,
			workDays: ip.workDays,
			startMin: ip.startMin,
			endMin: ip.endMin,
			off: ip.off.map((o) => o.period)
		},
		{
			wantSkill: parsed.wantSkill,
			weekDay: parsed.weekDay,
			day: parsed.day,
			startMin: parsed.startMin,
			lengthMin: parsed.lengthMin,
			startMs: parsed.startMs,
			endMs: parsed.endMs,
			location: parsed.need.location,
			appointment: parsed.need.appointment
		},
		list.map((item) => ({
			id: item.busy.id,
			startMs: item.startMs,
			endMs: item.endMs,
			location: item.busy.location
		})),
		index.bufferMinutes,
		index.pool.drive
	);
}

function detourIndexed<P extends string, A extends string>(
	ip: IndexedProvider<P>,
	parsed: ParsedNeed,
	index: PoolIndex<P, A>
): number {
	const day = index.byProviderDay.get(`${ip.provider.id}|${parsed.day}`) ?? [];
	let before: IndexedBusy<P, A> | undefined;
	let after: IndexedBusy<P, A> | undefined;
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

function weeklyLoadIndexed<P extends string, A extends string>(
	ip: IndexedProvider<P>,
	parsed: ParsedNeed,
	index: PoolIndex<P, A>
) {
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

function rankIndexed<P extends string, A extends string>(
	parsed: ParsedNeed,
	index: PoolIndex<P, A>,
	keep: P | null = null,
	allowed?: ReadonlySet<P>
): Candidate<P>[] {
	const results: { readonly extra: number; readonly candidate: Candidate<P> }[] = [];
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
				cmpText(a.candidate.name, b.candidate.name) ||
				cmpText(a.candidate.provider, b.candidate.provider)
		)
		.map(({ candidate }) => candidate);
}

/** First hard requirement `provider` fails for `need`, or `null` when eligible. */
export function refusal<P extends string, A extends string>(
	provider: Provider<P>,
	need: Need,
	pool: Pool<P, A>,
	clock: ZoneClock
): Refusal | null {
	const startMs = epochMs(need.slot.start);
	const endMs = epochMs(need.slot.end);
	const parts = clock.parts(startMs);
	return evaluateProviderRefusal(
		{
			status: provider.status,
			skills: new Set(provider.skills.map(normalizeSkill)),
			workDays: new Set(provider.work_days),
			startMin: wallMinutes(provider.day_start),
			endMin: wallMinutes(provider.day_end),
			off: pool.off.filter((o) => o.provider === provider.id).map((o) => o.period)
		},
		{
			wantSkill: normalizeSkill(need.skill),
			weekDay: DAYS.at(parts.weekDay),
			day: formatPartsDate(parts),
			startMin: parts.hour * 60 + parts.minute + parts.second / 60 + parts.millisecond / 60_000,
			lengthMin: (endMs - startMs) / 60_000,
			startMs,
			endMs,
			location: need.location,
			appointment: need.appointment
		},
		pool.busy
			.filter((b) => b.provider === provider.id)
			.map((b) => ({
				id: b.id,
				startMs: epochMs(b.slot.start),
				endMs: epochMs(b.slot.end),
				location: b.location
			})),
		bufferOf(pool),
		pool.drive
	);
}

/** Feasible providers ranked by route insertion cost and marginal utilization. */
export function rank<P extends string, A extends string>(
	need: Need,
	pool: Pool<P, A>,
	clock: ZoneClock,
	keep: P | null = null
): Candidate<P>[] {
	return rankIndexed(parseNeed(need, clock), buildIndex(pool, clock), keep);
}

/** Closed slot of `minutes` starting at `start`. */
export const slotOf = (start: string, minutes: number): Slot => {
	const startMs = epochMs(start);
	return {
		start: Instant.fromEpochMillis(startMs),
		end: Instant.fromEpochMillis(startMs + minutes * 60_000)
	};
};

const daysInMonth = (year: number, month: number): number =>
	new Date(Date.UTC(year, month, 0)).getUTCDate();

const addCalendarMonths = (
	year: number,
	month: number,
	day: number,
	months: number
): { readonly year: number; readonly month: number; readonly day: number } => {
	const total = year * 12 + (month - 1) + months;
	const nextYear = Math.floor(total / 12);
	const nextMonth = (total % 12) + 1;
	const clampedDay = Math.min(day, daysInMonth(nextYear, nextMonth));
	return { year: nextYear, month: nextMonth, day: clampedDay };
};

/** Start instants of each occurrence at the same local wall time each week, fortnight or month. */
export function occurrences(
	start: string,
	repeat: (typeof REPEATS)[number],
	count: number,
	clock: ZoneClock
): Instant[] {
	const first = clock.parts(epochMs(start));
	const baseDay = formatPartsDate(first);
	const n = repeat === 'once' ? 1 : count;
	return Array.from({ length: n }, (_, i) => {
		const dateParts =
			repeat === 'monthly'
				? addCalendarMonths(first.year, first.month, first.day, i)
				: parsePlainDateParts(PlainDate.addDays(baseDay, i * (repeat === 'fortnightly' ? 14 : 7)));
		return Instant.fromEpochMillis(
			clock.toEpochMs({
				year: dateParts.year,
				month: dateParts.month,
				day: dateParts.day,
				hour: first.hour,
				minute: first.minute,
				second: first.second,
				millisecond: first.millisecond
			})
		);
	});
}

/** Shared planner for availability and confirmation. Writes nothing. */
export function planBooking<P extends string, A extends string>(
	need: Omit<Need, 'slot'> & { readonly minutes: number },
	starts: readonly Instant[],
	pool: Pool<P, A>,
	clock: ZoneClock,
	preferred: readonly P[] = []
) {
	const providers =
		preferred.length === 0
			? pool.providers
			: preferred.flatMap((id) => pool.providers.filter((p) => p.id === id));
	const index = buildIndex({ ...pool, providers }, clock);
	const appointments: { slot: Slot; provider: P }[] = [];
	let keep: P | null = null;
	for (const [i, start] of starts.entries()) {
		const slot = slotOf(start, need.minutes);
		const found: readonly Candidate<P>[] = rankIndexed(
			parseNeed({ ...need, slot }, clock),
			index,
			keep
		);
		const best: Candidate<P> | undefined =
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
				clock
			)
		);
		keep = best.provider;
	}
	return { appointments, missing: null };
}

/**
 * Feasible start times for `provider` on each day in `days`, strictly after `now`: regular grid
 * intervals inside working hours plus exact gap edges derived from adjacent appointments and travel.
 */
export function openSlots<P extends string, A extends string>(
	provider: Provider<P>,
	need: Omit<Need, 'slot'> & { readonly minutes: number },
	days: readonly PlainDate[],
	pool: Pool<P, A>,
	clock: ZoneClock,
	now: string
): { day: PlainDate; starts: Instant[] }[] {
	const QUARTER = 15;
	const step = intervalOf(pool);
	const settle = bufferOf(pool);
	const from = wallMinutes(provider.day_start);
	const to = wallMinutes(provider.day_end) - need.minutes;
	const nowMs = epochMs(now);
	const index = buildIndex({ ...pool, providers: [provider] }, clock);
	const ip = index.providers.get(provider.id);
	const providerBusy = index.byProvider.get(provider.id) ?? [];

	return days.map((day) => {
		if (ip === undefined) return { day, starts: [] };
		const candidates = new Set<number>();
		for (let m = from; m <= to; m += step) candidates.add(m);
		for (const item of providerBusy) {
			if (item.busy.id === need.appointment) continue;
			const startParts = clock.parts(item.startMs);
			const endParts = clock.parts(item.endMs);
			if (formatPartsDate(endParts) === day) {
				const arrive =
					endParts.hour * 60 +
					endParts.minute +
					endParts.second / 60 +
					endParts.millisecond / 60_000 +
					driveMinutes(item.busy.location, need.location, pool.drive) +
					settle;
				candidates.add(Math.ceil(arrive / QUARTER) * QUARTER);
			}
			if (formatPartsDate(startParts) === day) {
				const leave =
					startParts.hour * 60 +
					startParts.minute +
					startParts.second / 60 +
					startParts.millisecond / 60_000 -
					driveMinutes(need.location, item.busy.location, pool.drive) -
					settle -
					need.minutes;
				candidates.add(Math.floor(leave / QUARTER) * QUARTER);
			}
		}
		const dayParts = parsePlainDateParts(day);
		const starts: Instant[] = [];
		for (const m of [...candidates].sort((a, b) => a - b)) {
			if (m < from || m > to) continue;
			const wholeMin = Math.floor(m);
			const hour = Math.floor(wholeMin / 60);
			const minute = wholeMin % 60;
			const startInstant = Instant.fromEpochMillis(
				clock.toEpochMs({
					year: dayParts.year,
					month: dayParts.month,
					day: dayParts.day,
					hour,
					minute
				})
			);
			const slot = slotOf(startInstant, need.minutes);
			if (
				epochMs(slot.start) > nowMs &&
				refusalIndexed(ip, parseNeed({ ...need, slot }, clock), index) === null
			)
				starts.push(slot.start);
		}
		return { day, starts };
	});
}

/** Union of feasible starts across `days`; recurring starts must satisfy the full horizon. */
export function availableSlots<P extends string, A extends string>(
	need: Omit<Need, 'slot'> & { readonly minutes: number },
	days: readonly PlainDate[],
	pool: Pool<P, A>,
	clock: ZoneClock,
	now: string,
	repeat: (typeof REPEATS)[number] = 'once',
	count = BOOKING_AHEAD,
	preferred: readonly P[] = []
) {
	const providers = pool.providers.filter(
		(p) => preferred.length === 0 || preferred.includes(p.id)
	);
	const scoped = { ...pool, providers };
	return days.map((day) => {
		const possible = [
			...new Set(
				providers.flatMap((p) =>
					openSlots(p, need, [day], scoped, clock, now).flatMap((open) => open.starts)
				)
			)
		].sort((a, b) => epochMs(a) - epochMs(b));
		if (repeat === 'once') return { day, starts: possible };
		return {
			day,
			starts: possible.filter(
				(start) =>
					planBooking(need, occurrences(start, repeat, count, clock), scoped, clock, preferred)
						.missing === null
			)
		};
	});
}

/** Each provider's appointments grouped by local day, chronologically ordered. */
export function routes<P extends string, A extends string>(
	pool: Pool<P, A>,
	clock: ZoneClock
): [Busy<P, A>, ...Busy<P, A>[]][] {
	const by = new Map<string, [Busy<P, A>, ...Busy<P, A>[]]>();
	for (const b of pool.busy) {
		const key = `${b.provider}|${localDateOf(epochMs(b.slot.start), clock)}`;
		const held = by.get(key);
		if (held === undefined) by.set(key, [b]);
		else held.push(b);
	}
	return [...by.values()].map((day) =>
		day.sort((a, b) => epochMs(a.slot.start) - epochMs(b.slot.start))
	);
}

/** Directed legs driven on a day: home to first appointment, then appointment to appointment. */
export function legsOf<P extends string, A extends string>(
	day: readonly Busy<P, A>[],
	home: Point | null
): [Point | null, Point | null][] {
	let from = home;
	return day.map((b): [Point | null, Point | null] => {
		const leg: [Point | null, Point | null] = [from, b.location];
		from = b.location;
		return leg;
	});
}

/** Unique cache keys queried when matching over `spots`. */
export function lookups<P extends string, A extends string>(
	pool: Pool<P, A>,
	spots: readonly (Point | null)[],
	clock: ZoneClock
): string[] {
	const homes = new Map(pool.providers.map((p) => [p.id, p.home_location]));
	const legs = routes(pool, clock).flatMap((day) =>
		legsOf(day, homes.get(day[0].provider) ?? null)
	);
	for (const s of spots) {
		for (const b of pool.busy) legs.push([b.location, s], [s, b.location]);
		for (const p of pool.providers) legs.push([p.home_location, s]);
	}
	return [...new Set(legs.flatMap(([a, b]) => legOf(a, b) ?? []))];
}

function travelMinutes<P extends string, A extends string>(
	pool: Pool<P, A>,
	clock: ZoneClock
): number {
	const homes = new Map(pool.providers.map((p) => [p.id, p.home_location]));
	return routes(pool, clock).reduce(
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
export function improve<P extends string, A extends string, M extends string>(
	pool: Pool<P, A>,
	movable: readonly (Omit<Need, 'appointment'> & { readonly appointment: M })[],
	clock: ZoneClock,
	sweeps = 20
) {
	const index = buildIndex(pool, clock);
	const parsedMovable = movable.map((need) => ({ need, parsed: parseNeed(need, clock) }));
	const currentById = new Map<string, IndexedBusy<P, A>>();
	for (const list of index.byProvider.values())
		for (const item of list) currentById.set(item.busy.id, item);

	const moves = new Map<M, { from: P; to: P }>();
	for (let sweep = 0; sweep < sweeps; sweep++) {
		let moved = false;
		for (const { need, parsed } of parsedMovable) {
			const held = currentById.get(need.appointment);
			if (held === undefined) continue;
			const best = rankIndexed(parsed, index, held.busy.provider)[0];
			if (best === undefined || best.provider === held.busy.provider) continue;
			const nextBusy: Busy<P, A> = { ...held.busy, provider: best.provider };
			const nextIndexed: IndexedBusy<P, A> = { ...held, busy: nextBusy };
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
		before: travelMinutes(pool, clock),
		after: travelMinutes({ ...pool, busy }, clock),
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

export function proposal<P extends string, A extends string>(
	need: Need,
	departingSkills: readonly string[],
	pool: Pool<P, A>,
	clock: ZoneClock,
	minStart: Instant
): { provider: P; slot: Slot } | null {
	const startMs = epochMs(need.slot.start);
	const minutes = (epochMs(need.slot.end) - startMs) / 60_000;
	const minMs = epochMs(minStart);
	const index = buildIndex(pool, clock);
	for (const shift of [0, -60, 60, -120, 120, 1440, 2880, 4320, 5760, 7200, 8640, 10080]) {
		const shiftedStart = Instant.fromEpochMillis(startMs + shift * 60_000);
		const slot = slotOf(shiftedStart, minutes);
		if (epochMs(slot.start) < minMs) continue;
		const found = rankIndexed(parseNeed({ ...need, slot }, clock), index);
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

const midnightInstant = (date: PlainDate, clock: ZoneClock): Instant => {
	const { year, month, day } = parsePlainDateParts(date);
	return Instant.fromEpochMillis(clock.toEpochMs({ year, month, day }));
};

export function bookingWindow(
	input: {
		readonly from: PlainDate;
		readonly days: number;
		readonly repeat: (typeof REPEATS)[number];
		readonly appointments?: number;
	},
	clock: ZoneClock
) {
	const days = Array.from({ length: input.days }, (_, i) => PlainDate.addDays(input.from, i));
	const edge = {
		from: midnightInstant(input.from, clock),
		to: midnightInstant(PlainDate.addDays(input.from, input.days - 1), clock)
	};
	return {
		days,
		from: edge.from,
		to:
			occurrences(edge.to, input.repeat, input.appointments ?? BOOKING_AHEAD, clock).at(-1) ??
			edge.to
	};
}

export function bookingSlots<P extends string, A extends string>(
	targetCustomer: { readonly location: Point | null } | null,
	targetService: {
		readonly skill: string;
		readonly duration_minutes: number;
		readonly active: boolean;
	} | null,
	input: {
		readonly preference: ProviderPreference<P>;
		readonly repeat: (typeof REPEATS)[number];
		readonly appointments?: number;
	},
	days: readonly PlainDate[],
	currentPool: Pool<P, A>,
	clock: ZoneClock,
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
		clock,
		now,
		input.repeat,
		input.appointments ?? BOOKING_AHEAD,
		preferred
	);
}

export function rebookingWindow(base: PlainDate, count: number, clock: ZoneClock) {
	return {
		from: midnightInstant(base, clock),
		to: midnightInstant(PlainDate.addDays(base, count - 1), clock)
	};
}

export function rebookingSlots<P extends string, A extends string>(
	target: Rematch<P, A>,
	dates: readonly PlainDate[],
	pool: Pool<P, A>,
	clock: ZoneClock,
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
		minutes: (epochMs(target.slot.end) - epochMs(target.slot.start)) / 60_000
	};
	const starts = new Map(dates.map((d) => [d, new Set<Instant>()]));
	for (const p of freed.providers)
		for (const d of openSlots(p, need, dates, freed, clock, now))
			for (const s of d.starts) starts.get(d.day)?.add(s);
	return dates.map((day) => ({
		day,
		starts: [...(starts.get(day) ?? [])].sort((x, y) => epochMs(x) - epochMs(y))
	}));
}

export function candidatesFor<P extends string, A extends string>(
	target: Rematch<P, A>,
	slotStart: Instant | undefined,
	pool: Pool<P, A>,
	clock: ZoneClock
): Candidate<P>[] {
	const need = {
		skill: target.skill,
		slot: slotOf(
			slotStart ?? target.slot.start,
			(epochMs(target.slot.end) - epochMs(target.slot.start)) / 60_000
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
		clock
	);
}
