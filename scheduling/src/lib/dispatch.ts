import { DateTime, Effect } from 'effect';
import {
	msg,
	type WriteInput,
	type AutomationCtx,
	type CreateInput,
	type EffectCtx,
	type Id,
	type Instant,
	type InstanceId,
	type Where
} from '@norbital-ai/fuselage';
import { epochMs, formatInstant, toInstant, toPlainDate } from './format.js';
import { formatCustomerNotice, formatUnlinkedProviderMessage } from './notices.js';
import {
	closedSlot,
	DEFAULTS,
	improve,
	legOf,
	lookups,
	rank,
	type Point,
	type Pool,
	type Provider,
	type Slot
} from './matching.js';

type Reads = Pick<AutomationCtx, 'query' | 'tz' | 'now' | 'refuse'>;
type Writes = Reads & Pick<AutomationCtx, 'create' | 'update' | 'transaction' | 'notify'>;

const ACCOUNT = { active: { eq: true }, owner: { is_null: true } } as const;
/** An account's id is all that is asked of it; a second account says that none stands out. */
const ACCOUNTS = {
	name: 'default',
	limit: 2,
	omit: ['name', 'configuration', 'import_start', 'listen', 'classifier', 'status']
} as const;
/** The id of the one account there is, else `null`. */
const onlyAccount = Effect.fnUntraced(function* <A>(
	rows: readonly { readonly id: A }[],
	integration: string
) {
	const [only] = rows;
	if (rows.length === 1 && only !== undefined) return only.id;
	yield* Effect.logWarning(`No single active ${integration} account: skipping outbound call.`);
	return null;
});

/** Workspace WhatsApp account used for customer notices and provider alerts. */
export const whatsappAccount = Effect.fnUntraced(function* (ctx: Pick<AutomationCtx, 'query'>) {
	const { rows } = yield* ctx.query.sys_integration({
		...ACCOUNTS,
		where: { ...ACCOUNT, integration: { eq: 'whatsapp' } }
	});
	return yield* onlyAccount(rows, 'whatsapp');
});

/** Workspace Google Routes account used to time driving legs and live ETAs. */
export const routesAccount = Effect.fnUntraced(function* (ctx: Pick<AutomationCtx, 'query'>) {
	const { rows } = yield* ctx.query.sys_integration({
		...ACCOUNTS,
		where: { ...ACCOUNT, integration: { eq: 'google_routes' } }
	});
	return yield* onlyAccount(rows, 'google_routes');
});

/** Workspace scheduling thresholds, falling back to `DEFAULTS`. */
export const settingsOf = Effect.fnUntraced(function* (ctx: Pick<AutomationCtx, 'query'>) {
	const { rows } = yield* ctx.query.scheduling_settings({ name: 'default', limit: 1 });
	return rows[0] ?? DEFAULTS;
});

/** Local calendar day of `instant` expressed as a UTC half-open span. */
export function dayOf(instant: string, zone: string): Slot {
	const day = DateTime.startOf(DateTime.makeZonedUnsafe(instant, { timeZone: zone }), 'day');
	return {
		start: toInstant(day),
		end: toInstant(DateTime.add(day, { days: 1 }))
	};
}

/** Complete Monday-to-Sunday weeks covering `from` through `to`, with a one-day safety margin. */
function windowOf(from: string, to: string, zone: string) {
	const first = DateTime.subtract(
		DateTime.startOf(DateTime.makeZonedUnsafe(from, { timeZone: zone }), 'week', {
			weekStartsOn: 1
		}),
		{ days: 1 }
	);
	const last = DateTime.add(
		DateTime.startOf(DateTime.makeZonedUnsafe(to, { timeZone: zone }), 'week', { weekStartsOn: 1 }),
		{ days: 8 }
	);
	return {
		start: toInstant(first),
		end: toInstant(last),
		firstDay: toPlainDate(first),
		lastDay: toPlainDate(last)
	};
}

/**
 * Shared read shape for matching: active providers, occupied appointments plus pending replacement
 * proposals (so one provider is never double-proposed), time off, and scheduling settings.
 */
export const poolRequest = (from: string, to: string, zone: string) => {
	const { start, end, firstDay, lastDay } = windowOf(from, to, zone);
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

type Period = { readonly start: Instant; readonly end: Instant | null };

type PoolAnswer = {
	readonly scheduling_settings?: {
		readonly rows: readonly {
			readonly buffer_minutes: number;
			readonly slot_interval_minutes: number;
		}[];
	};
	readonly providers: { readonly rows: readonly Provider[] };
	readonly appointments: {
		readonly rows: readonly {
			readonly id: Id<'appointments'>;
			readonly provider: Id<'providers'> | null;
			readonly slot: Period;
			readonly location: Point | null;
			readonly status: string;
			readonly attention: string;
			readonly proposed_provider: Id<'providers'> | null;
			readonly proposed_slot: Period | null;
		}[];
	};
	readonly provider_time_off: { readonly rows: Pool['off'] };
};

const overlaps = (slot: Period, w: { readonly start: string; readonly end: string }): boolean =>
	epochMs(slot.start) < epochMs(w.end) &&
	(slot.end === null || epochMs(slot.end) > epochMs(w.start));

/** Convert a `poolRequest` answer into a pure matching `Pool` (before cached drive times). */
export function poolOf(answer: PoolAnswer, from: string, to: string, zone: string): Pool {
	const w = windowOf(from, to, zone);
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
export const withDrive = (
	pool: Pool,
	known: readonly { readonly leg: string; readonly minutes: number }[]
): Pool => ({ ...pool, drive: new Map(known.map((d) => [d.leg, d.minutes])) });

/**
 * Load providers, appointments, time off, settings, and cached drive times across `from`..`to`. A pool
 * past its read caps refuses rather than matching against missing holds; an uncached leg falls back to
 * an estimate.
 */
export const loadPool = Effect.fnUntraced(function* (
	ctx: Reads,
	from: string,
	to: string,
	spots: readonly (Point | null)[] = []
) {
	const request = poolRequest(from, to, ctx.tz);
	const answer = yield* Effect.all(
		{
			scheduling_settings: ctx.query.scheduling_settings(request.scheduling_settings),
			providers: ctx.query.providers(request.providers),
			appointments: ctx.query.appointments(request.appointments),
			provider_time_off: ctx.query.provider_time_off(request.provider_time_off)
		},
		{ concurrency: 'unbounded' }
	);
	if (
		answer.providers.next !== null ||
		answer.appointments.next !== null ||
		answer.provider_time_off.next !== null
	)
		return yield* ctx.refuse('errors.schedule_too_large');
	const pool = poolOf(answer, from, to, ctx.tz);
	const legs = lookups(pool, spots, ctx.tz);
	return withDrive(
		pool,
		legs.length === 0 ? [] : (yield* ctx.query.drive_times(driveRequest(legs))).rows
	);
});

/**
 * Google Routes drive minutes from `origin` to `destinations` (max 625). Returns `null` when no
 * account is connected or the API call fails so callers fall back cleanly to estimates.
 */
export const googleMinutes = Effect.fnUntraced(function* (
	ctx: Pick<AutomationCtx, 'request'>,
	account: InstanceId<'google_routes'> | null,
	origin: Point,
	destinations: readonly Point[],
	traffic: boolean
) {
	const at = (p: Point) => ({
		waypoint: { location: { latLng: { latitude: p.lat, longitude: p.lng } } }
	});
	if (account === null) return null;
	const answer = yield* ctx
		.request(account, {
			method: 'POST',
			path: 'distanceMatrix/v2:computeRouteMatrix',
			query: { fields: 'originIndex,destinationIndex,duration,condition' },
			body: {
				origins: [at(origin)],
				destinations: destinations.map(at),
				travelMode: 'DRIVE',
				routingPreference: traffic ? 'TRAFFIC_AWARE' : 'TRAFFIC_UNAWARE'
			},
			output: {
				kind: 'object',
				many: true,
				fields: {
					originIndex: { kind: 'int', optional: true },
					destinationIndex: { kind: 'int', optional: true },
					duration: { kind: 'text', optional: true },
					condition: { kind: 'text', optional: true }
				}
			}
		})
		.pipe(Effect.catch((failure) => Effect.logWarning(failure).pipe(Effect.as(null))));
	if (answer === null) return null;
	const out: (number | null)[] = destinations.map(() => null);
	for (const e of answer)
		if (e.condition === 'ROUTE_EXISTS' && e.duration != null) {
			const seconds = parseFloat(e.duration);
			if (Number.isFinite(seconds)) out[e.destinationIndex ?? 0] = Math.ceil(seconds / 60);
		}
	return out;
});

/** Batch uncached route matrix requests and return newly timed legs. */
export const learnLegs = Effect.fnUntraced(function* (
	ctx: Pick<AutomationCtx, 'request' | 'query'>,
	groups: readonly { readonly from: Point; readonly to: readonly Point[] }[],
	known: ReadonlyMap<string, number>
) {
	if (groups.length === 0) return [];
	const account = yield* routesAccount(ctx);
	const answers = yield* Effect.forEach(
		groups,
		(group) => googleMinutes(ctx, account, group.from, group.to, false),
		{ concurrency: 'unbounded' }
	);
	const learned = new Map<string, number>();
	for (const [index, group] of groups.entries())
		for (const [destination, point] of group.to.entries()) {
			const key = legOf(group.from, point);
			const minutes = answers[index]?.[destination];
			if (key !== null && minutes != null && !known.has(key)) learned.set(key, minutes);
		}
	return [...learned].map(([leg, minutes]) => ({ leg, minutes }));
});

/** The read of the appointments to reassign or propose coverage for. */
export const appointmentsToMove = (where: Where<'appointments', 'dispatch'>) =>
	({ name: 'dispatch', where, limit: 500 }) as const;

type AppointmentMove = {
	readonly id: Id<'appointments'>;
	readonly provider: Id<'providers'> | null;
	readonly revision: number;
	readonly number: string;
	readonly slot: {
		readonly start: Instant;
		readonly end: Instant | null;
	};
	readonly location: Point | null;
	readonly skill: string;
	readonly booking: {
		readonly id: Id<'bookings'>;
		readonly preference: string;
		readonly customer: Id<'customers'>;
	} | null;
};

/** Shift states still actively held by the provider (declined/lapsed days belong to recovery). */
export const HELD_SHIFT = { in: ['not_due', 'asked', 'confirmed'] } as const;

/** Optimistic concurrency target for updates and deletes. */
export const targetOf = <C extends string>(row: {
	readonly id: Id<C>;
	readonly revision: number;
}) => ({ id: row.id, revision: row.revision });

/** WhatsApp JID derived from a phone number. */
export const whatsapp = (phone: string): string => `${phone.replace(/\D/g, '')}@s.whatsapp.net`;

/**
 * Plan automatic reassignment of appointments away from their current providers in one pool, so two
 * appointments never take the same provider at the same time.
 */
const planReassignment = Effect.fnUntraced(function* (
	ctx: Reads,
	appointments: readonly AppointmentMove[]
) {
	const starts = appointments.map((a) => a.slot.start).sort((a, b) => epochMs(a) - epochMs(b));
	const first = starts.at(0);
	const last = starts.at(-1);
	if (first === undefined || last === undefined)
		return { updates: [], notices: [], assigned: 0, unassigned: 0 };
	const pool = yield* loadPool(
		ctx,
		first,
		last,
		appointments.map((a) => a.location)
	);
	const moving = new Set<string>(appointments.map((a) => a.id));
	const busy = pool.busy.filter((b) => !moving.has(b.id));
	const names = new Map(pool.providers.map((p) => [p.id, p.name]));
	const updates: Extract<WriteInput<'appointments.update'>, readonly unknown[]>[number][] = [];
	const notices: CreateInput<'customer_notices'>[] = [];
	let unassigned = 0;
	for (const a of appointments) {
		const slot = closedSlot(a.slot);
		if (slot === null) continue;
		const need = { skill: a.skill, slot, location: a.location, appointment: a.id };
		const providers = pool.providers.filter((p) => p.id !== a.provider);
		const best = rank(need, { ...pool, providers, busy }, ctx.tz)[0];
		if (best === undefined) unassigned += 1;
		else
			busy.push({
				kind: 'assigned',
				id: a.id,
				provider: best.provider,
				slot,
				location: a.location
			});
		updates.push({
			target: targetOf(a),
			set: {
				provider: best?.provider ?? null,
				shift_check: 'not_due' as const,
				shift_asked_at: null,
				eta_minutes: null,
				eta_checked_at: null,
				attention: best === undefined ? ('unassigned' as const) : ('none' as const)
			}
		});
		if (best !== undefined && a.booking !== null && a.booking.preference === 'preferred') {
			notices.push({
				customer: a.booking.customer,
				appointment: a.id,
				...formatCustomerNotice(
					{
						kind: 'provider_updated',
						number: a.number,
						start: a.slot.start,
						provider: names.get(best.provider) ?? null
					},
					ctx.tz
				)
			});
		}
	}
	return { updates, notices, assigned: appointments.length - unassigned, unassigned };
});

/** Reassign every appointment away from its current provider in one transaction. */
export const reassign = Effect.fnUntraced(function* (
	ctx: Writes,
	appointments: readonly AppointmentMove[]
) {
	if (appointments.length === 0) return { assigned: 0, unassigned: 0 };
	const { updates, notices, assigned, unassigned } = yield* planReassignment(ctx, appointments);
	yield* ctx.transaction([
		ctx.update.appointments(updates),
		...(notices.length > 0 ? [ctx.create.customer_notices(notices)] : [])
	]);
	if (unassigned > 0)
		yield* ctx.notify({
			title:
				unassigned === 1
					? 'notifications.unassigned.title_one'
					: msg('notifications.unassigned.title_other', { count: unassigned }),
			description: msg('notifications.unassigned.description', {
				appointments: appointments.map((a) => a.number).join(', ')
			}),
			to: [{ policy: 'operations' }],
			once: `unassigned-${appointments
				.map((a) => `${a.id}:${a.revision}`)
				.sort()
				.join(',')}`
		});
	return { assigned, unassigned };
});

/**
 * Prepare replacement proposals, in chronological order and in one pool, for appointments their
 * providers declined (`lapsed`: did not answer), for dispatcher approval.
 */
export const recommend = Effect.fnUntraced(function* (
	ctx: Writes,
	appointments: readonly (AppointmentMove & { readonly lapsed: boolean })[]
) {
	const ordered = [...appointments].sort((a, b) => epochMs(a.slot.start) - epochMs(b.slot.start));
	const first = ordered.at(0);
	const last = ordered.at(-1);
	if (first === undefined || last === undefined) return;
	const pool = yield* loadPool(
		ctx,
		first.slot.start,
		last.slot.start,
		ordered.map((a) => a.location)
	);
	const moving = new Set<string>(ordered.map((a) => a.id));
	const busy = pool.busy.filter((b) => !moving.has(b.id));
	const updates = ordered.flatMap((a) => {
		const slot = closedSlot(a.slot);
		if (slot === null) return [];
		const best = rank(
			{ skill: a.skill, slot, location: a.location, appointment: a.id },
			{ ...pool, providers: pool.providers.filter((p) => p.id !== a.provider), busy },
			ctx.tz
		)[0];
		if (best !== undefined)
			busy.push({
				kind: 'proposal',
				id: a.id,
				provider: best.provider,
				slot,
				location: a.location
			});
		return [
			{
				target: targetOf(a),
				set: {
					...(a.lapsed ? { shift_check: 'no_response' as const } : {}),
					provider: null,
					unavailable_provider: a.provider,
					proposed_provider: best?.provider ?? null,
					proposed_slot: best === undefined ? null : slot,
					attention: best === undefined ? ('unassigned' as const) : ('awaiting_approval' as const),
					eta_minutes: null,
					eta_checked_at: null
				}
			}
		];
	});
	yield* ctx.update.appointments(updates);
	yield* ctx.notify({
		title: 'notifications.recommend.title',
		description:
			ordered.length === 1
				? 'notifications.recommend.description_one'
				: msg('notifications.recommend.description_other', { count: ordered.length }),
		to: [{ policy: 'operations' }],
		link: { model: 'appointments', id: first.id },
		once: `recommend-${ordered.map((a) => `${a.id}:${a.revision}`).join(',')}`
	});
});

/** Rebalance movable upcoming appointments to reduce driving and balance weekly utilization. */
export const optimise = Effect.fnUntraced(function* (
	ctx: Writes,
	{
		free_change_hours,
		booking_horizon_days
	}: Pick<typeof DEFAULTS, 'free_change_hours' | 'booking_horizon_days'>,
	loaded?: Pool
) {
	const fromInstant = DateTime.add(DateTime.makeUnsafe(ctx.now), { hours: free_change_hours });
	const from = toInstant(fromInstant);
	const to = toInstant(DateTime.add(DateTime.makeUnsafe(ctx.now), { days: booking_horizon_days }));
	const { rows } = yield* ctx.query.appointments({
		name: 'dispatch',
		where: {
			status: { eq: 'scheduled' },
			provider: { is_null: false },
			attention: { eq: 'none' },
			shift_check: HELD_SHIFT,
			slot: { overlaps: { start: from, end: to } }
		},
		limit: 500
	});
	const movable = rows
		.filter(
			(a) =>
				a.booking?.preference === 'any' &&
				DateTime.isGreaterThanOrEqualTo(DateTime.makeUnsafe(a.slot.start), fromInstant)
		)
		.flatMap((a) => {
			const slot = closedSlot(a.slot);
			return slot === null
				? []
				: [{ appointment: a.id, skill: a.skill, slot, location: a.location }];
		});
	if (movable.length === 0) return;
	const pool =
		loaded ??
		(yield* loadPool(
			ctx,
			from,
			to,
			movable.map((m) => m.location)
		));
	const result = improve(pool, movable, ctx.tz);
	if (result.moves.length === 0) return;
	const read = new Map(rows.map((a) => [a.id, a]));
	yield* ctx.update.appointments(
		result.moves.flatMap((m) => {
			const row = read.get(m.appointment);
			return row === undefined ? [] : [{ target: targetOf(row), set: { provider: m.to } }];
		})
	);
	yield* ctx.notify({
		title:
			result.moves.length === 1
				? 'notifications.optimise.title_one'
				: msg('notifications.optimise.title_other', { count: result.moves.length }),
		to: [{ policy: 'operations' }],
		description: msg('notifications.optimise.description', {
			days: booking_horizon_days,
			after: result.after,
			before: result.before
		}),
		once: `optimise-${result.moves
			.map((m) => `${m.appointment}:${m.to}`)
			.sort()
			.join(',')}`
	});
});

export const alertProviders = Effect.fnUntraced(function* (
	ids: readonly Id<'appointments'>[],
	ctx: EffectCtx
) {
	if (ids.length === 0) return;
	const { rows } = yield* ctx.query.appointments({
		name: 'default',
		where: {
			id: { in: ids },
			status: { eq: 'scheduled' },
			provider: { is_null: false },
			slot: { overlaps: { start: ctx.now, end: null } }
		},
		limit: 200,
		omit: ['unavailable_provider', 'booking', 'proposed_provider']
	});
	if (rows.length === 0) return;
	const account = yield* whatsappAccount(ctx);
	const via = account === null ? undefined : ([account] as const);
	yield* ctx.notify(
		rows.flatMap((a) =>
			a.provider === null || a.provider.user === null
				? []
				: [
						{
							title: 'notifications.assigned.title' as const,
							description: msg('notifications.assigned.description', {
								number: a.number,
								start: formatInstant(a.slot.start, ctx.tz),
								address: a.address
							}),
							to: [{ user: a.provider.user }],
							...(via === undefined ? {} : { via }),
							link: { model: 'appointments', id: a.id },
							once: `assigned-${a.id}-${a.provider.id}-${a.slot.start}`
						}
					]
		)
	);
	if (account === null) return;
	const unlinked = new Map<
		Id<'providers'>,
		{ phone: string; items: { number: string; start: string; address: string }[] }
	>();
	for (const a of [...rows].sort((x, y) => epochMs(x.slot.start) - epochMs(y.slot.start))) {
		const p = a.provider;
		if (p === null || p.user !== null) continue;
		const entry = unlinked.get(p.id) ?? { phone: p.phone, items: [] };
		entry.items.push({ number: a.number, start: a.slot.start, address: a.address });
		unlinked.set(p.id, entry);
	}
	for (const [, { phone, items }] of unlinked)
		yield* ctx.send(account, {
			to: whatsapp(phone),
			text: formatUnlinkedProviderMessage({ kind: 'assigned', items }, ctx.tz)
		});
});
