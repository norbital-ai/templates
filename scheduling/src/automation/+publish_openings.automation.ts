import { DateTime, Effect } from 'effect';
import {
	automation,
	Instant,
	PlainDate,
	type WriteInput,
	type AutomationCtx,
	type CreateInput
} from '@norbital-ai/fuselage';
import { targetOf } from '../service/dispatch/+service.ts';
import { loadPool, settingsOf } from '../service/dispatch/io.ts';
import { epochMs } from '../service/pool/+service.ts';
import { zoneClock } from '../service/pool/io.ts';
import { normalizeSkill, openSlots } from '../service/matching/+service.ts';

const nextRefresh = (
	ctx: Pick<AutomationCtx, 'now' | 'schedule' | 'today' | 'tz'>,
	next: number
) => {
	const tomorrow = DateTime.add(DateTime.makeUnsafe(ctx.today), { days: 1 });
	const midnight = DateTime.makeZonedUnsafe(tomorrow, {
		timeZone: ctx.tz,
		adjustForTimeZone: true
	});
	// Coalesce nearby expiries so each self-continuation stays outside the run-depth window.
	const at = Math.max(
		epochMs(ctx.now) + 5 * 60_000,
		Math.min(next, DateTime.toEpochMillis(midnight))
	);
	return ctx.schedule(
		'publish_openings',
		{},
		{ at: Instant.fromEpochMillis(at), key: 'publish_openings:deadline' }
	);
};

/**
 * Publishes anonymous portal openings for every active service across `booking_horizon_days`.
 * Destination is unknown here, so travel uses the fallback allowance; exact travel is rechecked
 * per customer in `portal_quote` and `portal_intake`.
 */
export default automation({
	description: 'automations.publish_openings.description',
	on: [
		{
			model: 'scheduling_settings',
			verbs: ['create', 'update'],
			changed: ['slot_interval_minutes', 'buffer_minutes', 'booking_horizon_days']
		},
		{
			model: 'services',
			changed: ['active', 'skill', 'duration_minutes']
		},
		{
			model: 'providers',
			verbs: ['create', 'update'],
			changed: ['status', 'skills', 'work_days', 'day_start', 'day_end']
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
			changed: ['provider', 'slot', 'status', 'proposed_provider', 'proposed_slot', 'attention']
		}
	],
	batch: '0s',
	policies: ['dispatch_automation'],
	concurrency: { max: 1 },
	// a write beside this run's reads refuses its next refresh: read again, or the openings are never refreshed
	retry: { attempts: 5, backoff: '1s' },
	run: function* (_, ctx) {
		let next = Infinity;
		const remember = (starts: readonly string[]) => {
			const first = starts[0];
			if (first !== undefined) next = Math.min(next, epochMs(first));
		};
		if (
			ctx.trigger.kind === 'system' &&
			ctx.trigger.cause === 'schedule' &&
			ctx.trigger.by !== undefined &&
			'automation' in ctx.trigger.by &&
			ctx.trigger.by.automation === 'publish_openings'
		) {
			const openings = yield* ctx.query.openings({
				name: 'row',
				where: { day: { lte: ctx.today } },
				order_by: { day: 'asc' },
				limit: 5000
			});
			// An older row signals the horizon has moved. Within a day only elapsed starts change.
			if (openings.rows.length > 0 && openings.rows.every((row) => row.day === ctx.today)) {
				const now = epochMs(ctx.now);
				const updates = openings.rows.flatMap((row) => {
					const starts = row.starts.filter((start) => epochMs(start) > now);
					remember(starts);
					return starts.length === row.starts.length
						? []
						: [{ target: targetOf(row), set: { starts } }];
				});
				const pruned =
					updates.length === 0
						? true
						: yield* ctx.update.openings(updates).pipe(
								Effect.as(true),
								// Fall through to full recomputation on optimistic-concurrency conflict so openings never stay stale.
								Effect.catchTag('ActConflict', (error) =>
									Effect.logWarning(error).pipe(Effect.as(false))
								)
							);
				if (pruned) {
					yield* nextRefresh(ctx, next);
					return;
				}
				next = Infinity;
			}
		}

		const { booking_horizon_days } = yield* settingsOf(ctx);
		const day = (i: number) => PlainDate.addDays(ctx.today, i);
		const days = Array.from({ length: booking_horizon_days }, (_, i) => day(i));
		const [{ services, openings: stored }, pool] = yield* Effect.all(
			[
				Effect.all(
					{
						services: ctx.query.services({
							name: 'default',
							where: { active: { eq: true } },
							limit: 200
						}),
						openings: ctx.query.openings({ name: 'row', limit: 5000 })
					},
					{ concurrency: 'unbounded' }
				),
				loadPool(
					ctx,
					DateTime.formatIso(
						DateTime.makeZonedUnsafe(ctx.today, { timeZone: ctx.tz, adjustForTimeZone: true })
					),
					DateTime.formatIso(
						DateTime.makeZonedUnsafe(day(booking_horizon_days - 1), {
							timeZone: ctx.tz,
							adjustForTimeZone: true
						})
					)
				)
			],
			{ concurrency: 'unbounded' }
		);
		const have = new Map(stored.rows.map((o) => [`${o.service}|${o.day}`, o]));
		const creates: CreateInput<'openings'>[] = [];
		const updates: Extract<WriteInput<'openings.update'>, readonly unknown[]>[number][] = [];
		for (const s of services.rows) {
			const wantSkill = normalizeSkill(s.skill);
			const able = pool.providers.filter((p) =>
				p.skills.some((ps) => normalizeSkill(ps) === wantSkill)
			);
			for (const d of days) {
				const starts = [
					...new Set(
						able.flatMap((p) =>
							openSlots(
								p,
								{ skill: s.skill, location: null, minutes: s.duration_minutes },
								[d],
								pool,
								zoneClock(ctx.tz),
								ctx.now
							).flatMap((slot) => slot.starts)
						)
					)
				].sort((a, b) => epochMs(a) - epochMs(b));
				remember(starts);
				const row = have.get(`${s.id}|${d}`);
				have.delete(`${s.id}|${d}`);
				if (row === undefined) creates.push({ service: s.id, day: d, starts });
				else if (row.starts.join() !== starts.join())
					updates.push({ target: targetOf(row), set: { starts } });
			}
		}
		const gone = [...have.values()].map(targetOf);
		let conflicted = false;
		if (creates.length + updates.length + gone.length > 0)
			yield* ctx
				.transaction([
					...(creates.length > 0 ? [ctx.create.openings(creates)] : []),
					...(updates.length > 0 ? [ctx.update.openings(updates)] : []),
					...(gone.length > 0 ? [ctx.delete.openings(gone.map((target) => ({ target })))] : [])
				])
				.pipe(
					Effect.catchTag('ActConflict', (error) =>
						Effect.logWarning(error).pipe(
							Effect.andThen(
								Effect.sync(() => {
									conflicted = true;
								})
							)
						)
					)
				);
		if (conflicted) yield* nextRefresh(ctx, epochMs(ctx.now));
		else if (services.rows.length > 0) yield* nextRefresh(ctx, next);
	}
});
