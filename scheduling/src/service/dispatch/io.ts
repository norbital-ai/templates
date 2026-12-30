// Thin ctx/Effect dispatch I/O adapter: integration lookup, pool loading, Google Routes calls, and transactional dispatch writes.
import { DateTime, Effect } from 'effect';
import {
	msg,
	type AutomationCtx,
	type CreateInput,
	type Id,
	type InstanceId
} from '@norbital-ai/fuselage';
import {
	DEFAULTS,
	improve,
	lookups,
	type Point,
	type Pool,
	type Slot
} from '../matching/+service.ts';
import {
	dayOf as pureDayOf,
	driveRequest,
	epochMs,
	poolOf,
	poolRequest,
	withDrive
} from '../pool/+service.ts';
import {
	formatCustomerNotice,
	formatInstant,
	formatUnlinkedProviderMessage,
	toInstant,
	zoneClock
} from '../pool/io.ts';
import {
	HELD_SHIFT,
	collectLearnedLegs,
	parseRouteMatrixMinutes,
	partitionAlertTargets,
	planReassignmentsInPool,
	planRecommendationsInPool,
	selectMovableAppointments,
	targetOf,
	whatsapp,
	type AppointmentMoveLike
} from './+service.ts';

type Reads = Pick<AutomationCtx, 'query' | 'tz' | 'now' | 'refuse'>;
type Writes = Reads & Pick<AutomationCtx, 'create' | 'update' | 'transaction' | 'notify'>;
type AppointmentMove = AppointmentMoveLike<
	Id<'appointments'>,
	Id<'providers'>,
	Id<'bookings'>,
	Id<'customers'>
>;

const ACCOUNT = { active: { eq: true }, owner: { is_null: true } } as const;
/** An account's id is all that is asked of it; a second account says that none stands out. */
const ACCOUNTS = {
	name: 'default',
	limit: 2,
	omit: ['name', 'configuration', 'import_start', 'listen', 'classifier', 'status']
} as const;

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
export const dayOf = (instant: string, zone: string): Slot => pureDayOf(instant, zoneClock(zone));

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
	const clock = zoneClock(ctx.tz);
	const request = poolRequest(from, to, clock);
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
	const pool = poolOf(answer, from, to, clock);
	const legs = lookups(pool, spots, clock);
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
	return answer === null ? null : parseRouteMatrixMinutes(answer, destinations.length);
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
	return collectLearnedLegs(groups, answers, known);
});

/** Reassign every appointment away from its current provider in one transaction. */
export const reassign = Effect.fnUntraced(function* (
	ctx: Writes,
	appointments: readonly AppointmentMove[]
) {
	if (appointments.length === 0) return { assigned: 0, unassigned: 0 };
	const starts = appointments.map((a) => a.slot.start).sort((a, b) => epochMs(a) - epochMs(b));
	const first = starts.at(0);
	const last = starts.at(-1);
	if (first === undefined || last === undefined) return { assigned: 0, unassigned: 0 };
	const pool = yield* loadPool(
		ctx,
		first,
		last,
		appointments.map((a) => a.location)
	);
	const planned = planReassignmentsInPool(appointments, pool, zoneClock(ctx.tz));
	const notices: CreateInput<'customer_notices'>[] = planned.notices.map((n) => ({
		customer: n.customer,
		appointment: n.appointment,
		...formatCustomerNotice(
			{
				kind: 'provider_updated',
				number: n.number,
				start: n.start,
				provider: n.providerName
			},
			ctx.tz
		)
	}));
	yield* ctx.transaction([
		ctx.update.appointments(planned.updates),
		...(notices.length > 0 ? [ctx.create.customer_notices(notices)] : [])
	]);
	if (planned.unassigned > 0)
		yield* ctx.notify({
			title:
				planned.unassigned === 1
					? 'notifications.unassigned.title_one'
					: msg('notifications.unassigned.title_other', { count: planned.unassigned }),
			description: msg('notifications.unassigned.description', {
				appointments: appointments.map((a) => a.number).join(', ')
			}),
			to: [{ policy: 'operations' }],
			once: `unassigned-${appointments
				.map((a) => `${a.id}:${a.revision}`)
				.sort()
				.join(',')}`
		});
	return { assigned: planned.assigned, unassigned: planned.unassigned };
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
	const updates = planRecommendationsInPool(ordered, pool, zoneClock(ctx.tz));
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
	const movable = selectMovableAppointments(rows, epochMs(from));
	if (movable.length === 0) return;
	const pool =
		loaded ??
		(yield* loadPool(
			ctx,
			from,
			to,
			movable.map((m) => m.location)
		));
	const result = improve(pool, movable, zoneClock(ctx.tz));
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
	ctx: Pick<AutomationCtx, 'query' | 'now' | 'tz' | 'notify' | 'send'>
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
	const { linked, unlinked } = partitionAlertTargets(rows);
	yield* ctx.notify(
		linked.map((a) => ({
			title: 'notifications.assigned.title' as const,
			description: msg('notifications.assigned.description', {
				number: a.number,
				start: formatInstant(a.start, ctx.tz),
				address: a.address
			}),
			to: [{ user: a.user }],
			...(via === undefined ? {} : { via }),
			link: { model: 'appointments', id: a.id },
			once: `assigned-${a.id}-${a.providerId}-${a.start}`
		}))
	);
	if (account === null) return;
	for (const { phone, items } of unlinked)
		yield* ctx.send(account, {
			to: whatsapp(phone),
			text: formatUnlinkedProviderMessage({ kind: 'assigned', items }, ctx.tz)
		});
});
