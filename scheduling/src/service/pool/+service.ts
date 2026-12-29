// Pure zero-runtime-dep scheduling pool assembly, UTC epoch helpers, and local-zone clock contract.
import { Instant, PlainDate, type Id, type PlainTime } from '@norbital-ai/fuselage/pure';

export type LocalParts = {
	readonly year: number;
	readonly month: number;
	readonly day: number;
	readonly weekDay: number;
	readonly hour: number;
	readonly minute: number;
	readonly second: number;
	readonly millisecond: number;
};

export type ZoneClock = {
	readonly parts: (ms: number) => LocalParts;
	readonly toEpochMs: (local: {
		readonly year: number;
		readonly month: number;
		readonly day: number;
		readonly hour?: number;
		readonly minute?: number;
		readonly second?: number;
		readonly millisecond?: number;
	}) => number;
};

export const UTC_CLOCK: ZoneClock = {
	parts(ms: number): LocalParts {
		const d = new Date(ms);
		return {
			year: d.getUTCFullYear(),
			month: d.getUTCMonth() + 1,
			day: d.getUTCDate(),
			weekDay: d.getUTCDay(),
			hour: d.getUTCHours(),
			minute: d.getUTCMinutes(),
			second: d.getUTCSeconds(),
			millisecond: d.getUTCMilliseconds()
		};
	},
	toEpochMs(local): number {
		return Date.UTC(
			local.year,
			local.month - 1,
			local.day,
			local.hour ?? 0,
			local.minute ?? 0,
			local.second ?? 0,
			local.millisecond ?? 0
		);
	}
};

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

export type Point = {
	readonly lat: number;
	readonly lng: number;
};

export type Slot = {
	readonly start: Instant;
	readonly end: Instant;
};

export type Provider<P extends string = Id<'providers'>> = {
	readonly id: P;
	readonly name: string;
	readonly skills: readonly string[];
	readonly home_location: Point | null;
	readonly work_days: readonly string[];
	readonly day_start: PlainTime;
	readonly day_end: PlainTime;
	readonly status: string;
};

type BusyBase<P extends string> = {
	readonly provider: P;
	readonly slot: Slot;
	readonly location: Point | null;
};

export type Busy<P extends string = Id<'providers'>, A extends string = Id<'appointments'>> =
	| (BusyBase<P> & { readonly kind: 'assigned'; readonly id: A })
	| (BusyBase<P> & { readonly kind: 'proposal'; readonly id: A })
	| (BusyBase<P> & { readonly kind: 'planned'; readonly id: string });

export type Off<P extends string = Id<'providers'>> = {
	readonly provider: P;
	readonly period: {
		readonly from: string;
		readonly to: string | null;
	};
};

export type Pool<P extends string = Id<'providers'>, A extends string = Id<'appointments'>> = {
	readonly providers: readonly Provider<P>[];
	readonly busy: readonly Busy<P, A>[];
	readonly off: readonly Off<P>[];
	readonly drive?: ReadonlyMap<string, number>;
	readonly bufferMinutes?: number;
	readonly slotIntervalMinutes?: number;
};

export type Period = { readonly start: Instant; readonly end: Instant | null };

export type PoolAnswer<
	P extends string = Id<'providers'>,
	A extends string = Id<'appointments'>
> = {
	readonly scheduling_settings?: {
		readonly rows: readonly {
			readonly buffer_minutes: number;
			readonly slot_interval_minutes: number;
		}[];
	};
	readonly providers: { readonly rows: readonly Provider<P>[] };
	readonly appointments: {
		readonly rows: readonly {
			readonly id: A;
			readonly provider: P | null;
			readonly slot: Period;
			readonly location: Point | null;
			readonly status: string;
			readonly attention: string;
			readonly proposed_provider: P | null;
			readonly proposed_slot: Period | null;
		}[];
	};
	readonly provider_time_off: { readonly rows: readonly Off<P>[] };
};

/** Milliseconds since the Unix epoch for an ISO instant or calendar date (`YYYY-MM-DD`). */
export const epochMs = (value: string): number => {
	const ms = Date.parse(value);
	if (!Number.isFinite(ms)) throw new RangeError(`Invalid ISO timestamp or date: '${value}'`);
	return ms;
};

const pad2 = (n: number): string => String(n).padStart(2, '0');
const pad4 = (n: number): string => String(n).padStart(4, '0');

export const formatPartsDate = (p: Pick<LocalParts, 'year' | 'month' | 'day'>): PlainDate =>
	PlainDate.unsafe(`${pad4(p.year)}-${pad2(p.month)}-${pad2(p.day)}`);

export const parsePlainDateParts = (
	date: PlainDate
): { readonly year: number; readonly month: number; readonly day: number } => {
	const [y = '1970', m = '1', d = '1'] = date.split('-');
	return { year: Number(y), month: Number(m), day: Number(d) };
};

const midnightOf = (date: PlainDate, clock: ZoneClock): Instant => {
	const { year, month, day } = parsePlainDateParts(date);
	return Instant.fromEpochMillis(clock.toEpochMs({ year, month, day }));
};

/** Local calendar day of `instant` expressed as a UTC half-open span. */
export function dayOf(instant: string, clock: ZoneClock): Slot {
	const day = formatPartsDate(clock.parts(epochMs(instant)));
	return {
		start: midnightOf(day, clock),
		end: midnightOf(PlainDate.addDays(day, 1), clock)
	};
}

/** Complete Monday-to-Sunday weeks covering `from` through `to`, with a one-day safety margin. */
function windowOf(from: string, to: string, clock: ZoneClock) {
	const fromParts = clock.parts(epochMs(from));
	const fromDay = formatPartsDate(fromParts);
	const fromMonday = PlainDate.addDays(fromDay, -((fromParts.weekDay + 6) % 7));
	const firstDay = PlainDate.addDays(fromMonday, -1);

	const toParts = clock.parts(epochMs(to));
	const toDay = formatPartsDate(toParts);
	const toMonday = PlainDate.addDays(toDay, -((toParts.weekDay + 6) % 7));
	const lastDay = PlainDate.addDays(toMonday, 8);

	return {
		start: midnightOf(firstDay, clock),
		end: midnightOf(lastDay, clock),
		firstDay,
		lastDay
	};
}

/**
 * Shared read shape for matching: active providers, occupied appointments plus pending replacement
 * proposals (so one provider is never double-proposed), time off, and scheduling settings.
 */
export const poolRequest = (from: string, to: string, clock: ZoneClock) => {
	const { start, end, firstDay, lastDay } = windowOf(from, to, clock);
	return {
		scheduling_settings: { name: 'default', limit: 1 },
		providers: { name: 'matching', where: { status: { eq: 'active' } }, limit: 500 },
		appointments: {
			name: 'dispatch',
			where: {
				or: [
					{
						provider: { is_null: false },
						status: { ne: 'cancelled' },
						slot: { overlaps: { start, end } }
					},
					{
						status: { ne: 'cancelled' },
						proposed_provider: { is_null: false },
						proposed_slot: { overlaps: { start, end } }
					}
				]
			},
			limit: 2000,
			omit: ['booking', 'skill', 'shift_check']
		},
		provider_time_off: {
			name: 'matching',
			where: { period: { overlaps: { from: firstDay, to: lastDay } } },
			limit: 1000
		}
	} as const;
};

const overlaps = (slot: Period, w: { readonly start: string; readonly end: string }): boolean =>
	epochMs(slot.start) < epochMs(w.end) &&
	(slot.end === null || epochMs(slot.end) > epochMs(w.start));

/** Convert a `poolRequest` answer into a pure matching `Pool` (before cached drive times). */
export function poolOf<P extends string = Id<'providers'>, A extends string = Id<'appointments'>>(
	answer: PoolAnswer<P, A>,
	from: string,
	to: string,
	clock: ZoneClock
): Pool<P, A> {
	const w = windowOf(from, to, clock);
	const settings = answer.scheduling_settings?.rows[0];
	return {
		providers: answer.providers.rows,
		busy: answer.appointments.rows.flatMap((a) => [
			...(a.provider === null ||
			a.status === 'cancelled' ||
			a.slot.end === null ||
			!overlaps(a.slot, w)
				? []
				: [
						{
							kind: 'assigned' as const,
							id: a.id,
							provider: a.provider,
							slot: { start: a.slot.start, end: a.slot.end },
							location: a.location
						}
					]),
			...(a.status === 'cancelled' ||
			a.proposed_provider === null ||
			a.proposed_slot === null ||
			a.proposed_slot.end === null ||
			!overlaps(a.proposed_slot, w)
				? []
				: [
						{
							kind: 'proposal' as const,
							id: a.id,
							provider: a.proposed_provider,
							slot: { start: a.proposed_slot.start, end: a.proposed_slot.end },
							location: a.location
						}
					])
		]),
		off: answer.provider_time_off.rows,
		bufferMinutes: settings?.buffer_minutes ?? DEFAULTS.buffer_minutes,
		slotIntervalMinutes: settings?.slot_interval_minutes ?? DEFAULTS.slot_interval_minutes
	};
}

/** Query shape for cached Google Routes legs. */
export const driveRequest = (legs: readonly string[]) =>
	({ name: 'default', where: { leg: { in: legs } }, limit: 2000 }) as const;

/** Attach cached drive times to `pool`. */
export const withDrive = <
	P extends string = Id<'providers'>,
	A extends string = Id<'appointments'>
>(
	pool: Pool<P, A>,
	known: readonly { readonly leg: string; readonly minutes: number }[]
): Pool<P, A> => ({ ...pool, drive: new Map(known.map((d) => [d.leg, d.minutes])) });
