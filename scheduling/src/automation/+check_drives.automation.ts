import { automation, Instant, type Id } from '@norbital-ai/fuselage';
import * as DateTime from 'effect/DateTime';
import * as Effect from 'effect/Effect';
import {
	appointmentsToMove,
	HELD_SHIFT,
	learnLegs,
	loadPool,
	optimise,
	reassign,
	settingsOf
} from '../lib/dispatch.js';
import { epochMs, toInstant } from '../lib/format.js';
import {
	cellOf,
	driveMinutes,
	legOf,
	legsOf,
	routes,
	type Busy,
	type Point
} from '../lib/matching.js';

/** Maximum uncached Google Routes calls per run (one per origin grid square). */
const MAX_CALLS = 25;

/**
 * Caches Google Routes drive times for upcoming provider routes, reassigns any appointment that
 * became unreachable under real travel times, and runs relocate local search to keep the schedule
 * balanced.
 */
export default automation({
	description: 'automations.check_drives.description',
	on: [
		{
			model: 'sys_integration',
			verbs: ['create', 'update']
		},
		{
			model: 'scheduling_settings',
			verbs: ['create', 'update'],
			changed: ['buffer_minutes', 'booking_horizon_days', 'free_change_hours']
		},
		{
			model: 'providers',
			verbs: ['create', 'update'],
			changed: ['status', 'skills', 'work_days', 'day_start', 'day_end', 'home_location']
		},
		{
			model: 'provider_time_off',
			changed: ['period']
		},
		{
			model: 'bookings',
			verbs: ['create']
		},
		{
			model: 'appointments',
			verbs: ['create'],
			where: { provider: { is_null: false } }
		},
		{
			model: 'appointments',
			verbs: ['update'],
			changed: [
				'provider',
				'slot',
				'status',
				'proposed_provider',
				'proposed_slot',
				'attention',
				'shift_check'
			]
		}
	],
	batch: '0s',
	policies: ['dispatch_automation'],
	concurrency: { max: 1 },
	run: function* (_, ctx) {
		if (
			ctx.trigger.kind === 'system' &&
			ctx.trigger.cause === 'write' &&
			ctx.trigger.overflow !== true
		) {
			const { changes } = ctx.trigger;
			const connections = changes.flatMap((change) =>
				change.model === 'sys_integration' ? [change.id] : []
			);
			// connections alone changed: only the workspace's Google Routes connection moves a drive time
			if (connections.length === changes.length) {
				const { rows } = (yield* ctx.query({
					sys_integration: {
						where: {
							id: { in: connections },
							integration: { eq: 'google_routes' },
							active: { eq: true },
							owner: { is_null: true }
						},
						fields: ['id'],
						limit: 1
					}
				})).sys_integration;
				if (rows.length === 0) return;
			}
		}
		const now = DateTime.makeUnsafe(ctx.now);
		const settings = yield* settingsOf(ctx);
		const { booking_horizon_days, buffer_minutes } = settings;
		const horizon = DateTime.add(now, { days: booking_horizon_days });
		const until = toInstant(horizon);
		const pool = yield* loadPool(ctx, ctx.now, until);
		const homes = new Map(pool.providers.map((p) => [p.id, p.home_location]));
		const days = routes(
			{
				...pool,
				busy: pool.busy.filter((b) => DateTime.isGreaterThan(DateTime.makeUnsafe(b.slot.end), now))
			},
			ctx.tz
		);
		const drive = new Map(pool.drive);
		const todo = new Map<string, { from: Point; to: Map<string, Point> }>();
		for (const day of days)
			for (const [a, b] of legsOf(day, homes.get(day[0].provider) ?? null)) {
				if (a === null || b === null) continue;
				const leg = legOf(a, b);
				if (leg === null || drive.has(leg)) continue;
				const o = todo.get(cellOf(a)) ?? { from: a, to: new Map<string, Point>() };
				o.to.set(cellOf(b), b);
				todo.set(cellOf(a), o);
			}
		const learned = yield* learnLegs(
			ctx,
			[...todo.values()]
				.slice(0, MAX_CALLS)
				.map(({ from, to }) => ({ from, to: [...to.values()] })),
			drive
		);
		for (const row of learned) drive.set(row.leg, row.minutes);
		if (learned.length > 0)
			yield* ctx
				.act(
					{ 'drive_times.create': learned },
					{
						key: `drives:${learned
							.map((row) => row.leg)
							.sort()
							.join('|')}`
					}
				)
				.pipe(
					// Concurrent runs may cache one of the same directed legs; log conflicts/refusals rather than hiding them.
					Effect.catchTags({
						ActConflict: (error) => Effect.logWarning(error),
						ActRefused: (error) => Effect.logWarning(error)
					})
				);
		const late = new Set<Id<'appointments'>>();
		for (const day of days) {
			const [first, ...rest] = day;
			let last: Busy = first;
			for (const b of rest) {
				const start = DateTime.makeUnsafe(b.slot.start);
				const reachable = DateTime.isGreaterThanOrEqualTo(
					start,
					DateTime.add(DateTime.makeUnsafe(last.slot.end), {
						minutes: driveMinutes(last.location, b.location, drive) + buffer_minutes
					})
				);
				if (b.planned === true) {
					last = b;
					continue;
				}
				if (reachable || DateTime.isLessThanOrEqualTo(start, now)) last = b;
				else late.add(b.id);
			}
		}
		let retryConflict = false;
		if (late.size > 0) {
			const { rows } = (yield* ctx.query(
				appointmentsToMove({
					id: { in: [...late] },
					status: { eq: 'scheduled' },
					shift_check: HELD_SHIFT
				})
			)).appointments;
			yield* reassign(ctx, rows).pipe(
				Effect.catchTag('ActConflict', (error) =>
					Effect.logWarning(error).pipe(
						Effect.andThen(
							Effect.sync(() => {
								retryConflict = true;
							})
						)
					)
				)
			);
		} else {
			yield* optimise(ctx, settings, { ...pool, drive }).pipe(
				Effect.catchTag('ActConflict', (error) => Effect.logWarning(error))
			);
		}

		const continuation = DateTime.toEpochMillis(DateTime.add(now, { minutes: 5 }));
		let next =
			retryConflict || (todo.size > MAX_CALLS && learned.length > 0) ? continuation : Infinity;
		// Once the first occupied stop ends, the next stop becomes the route's first leg from home.
		for (const [first, second] of days) {
			if (second !== undefined) next = Math.min(next, epochMs(first.slot.end));
		}
		// A later booking becomes eligible when the moving horizon reaches its slot. A period neither sorts nor
		// aggregates, so the scan stops one week past the horizon; anything later wakes the run at that week's end.
		const lead = DateTime.toEpochMillis(horizon) - DateTime.toEpochMillis(now);
		const edge = toInstant(DateTime.add(horizon, { days: 7 }));
		const held = {
			status: { eq: 'scheduled' },
			provider: { is_null: false },
			shift_check: HELD_SHIFT
		} as const;
		yield* ctx.query(
			{
				appointments: {
					where: { ...held, slot: { starts_within: { start: until, end: edge } } },
					fields: ['slot'],
					limit: 1000
				}
			},
			function* (rows) {
				for (const { slot } of rows) {
					const entry = epochMs(slot.start) - lead + 1;
					next = Math.min(next, entry);
				}
			}
		);
		const { rows: beyond } = (yield* ctx.query({
			appointments: {
				where: { ...held, slot: { starts_within: { start: edge, end: null } } },
				fields: ['id'],
				limit: 1
			}
		})).appointments;
		if (beyond.length > 0) next = Math.min(next, epochMs(edge) - lead + 1);
		if (Number.isFinite(next))
			yield* ctx.schedule(
				'check_drives',
				{},
				{
					// Keep recurring self-continuations outside the run queue's depth-limited window.
					at: Instant.fromEpochMillis(Math.max(next, continuation)),
					key: 'check_drives:deadline',
					grain: '5min'
				}
			);
	}
});
