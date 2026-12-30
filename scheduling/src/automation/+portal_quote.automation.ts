import { DateTime, Effect } from 'effect';
import { automation, new_id, PlainDate } from '@norbital-ai/fuselage';
import { learnLegs, loadPool, settingsOf } from '../service/dispatch/io.ts';
import { epochMs } from '../service/pool/+service.ts';
import { zoneClock } from '../service/pool/io.ts';
import {
	availableSlots,
	BOOKING_AHEAD,
	cellOf,
	legOf,
	lookups,
	normalizeSkill,
	occurrences,
	REPEATS,
	type Point
} from '../service/matching/+service.ts';

const MAX_SYNC_TIMED_ORIGIN_CELLS = 10;

/**
 * A portal customer's open start times for a service at their address, timed against real travel and the whole
 * recurrence. The quote is kept under their verified number: `booking_requests` accepts only a start it offered.
 */
export default automation({
	mode: 'call',
	agent: 'never',
	description: 'automations.portal_quote.description',
	input: {
		service: { kind: 'ref', to: 'services' },
		address: { kind: 'text', max: 500 },
		location: { kind: 'point', optional: true },
		provider: { kind: 'ref', to: 'providers', optional: true },
		repeat: { kind: 'enum', values: REPEATS }
	},
	output: {
		kind: 'object',
		fields: {
			quote: { kind: 'ref', to: 'availability_requests' },
			starts: { kind: 'instant', many: true },
			/** Some travel is estimated: no driving time is known for it yet. */
			estimated: { kind: 'bool' }
		}
	},
	policies: ['dispatch_automation'],
	starters: ['customer'],
	run: function* (input, ctx) {
		const { actor } = ctx.trigger;
		const phone = actor.kind === 'member' ? actor.phone : null;
		if (phone === null) return yield* ctx.refuse('errors.other_number');
		const { booking_horizon_days } = yield* settingsOf(ctx);
		const { services, customers } = yield* Effect.all(
			{
				services: ctx.query.services({
					name: 'matching',
					where: { id: { eq: input.service }, active: { eq: true } },
					limit: 1
				}),
				customers: ctx.query.customers({
					name: 'matching',
					where: { phone: { eq: phone } },
					limit: 1
				})
			},
			{ concurrency: 'unbounded' }
		);
		const service = services.rows[0];
		if (service === undefined)
			return yield* ctx.refuse('errors.customer_service_required', { field: 'service' });
		const known = customers.rows[0];
		const saved =
			input.location ?? (known?.address === input.address ? (known.location ?? null) : null);
		const location =
			saved ??
			(yield* ctx.geo.search(input.address).pipe(
				Effect.catch((failure) => Effect.logWarning(failure).pipe(Effect.as([]))),
				Effect.map((hits) => hits[0]?.point ?? null)
			));
		const days = Array.from({ length: booking_horizon_days }, (_, i) =>
			PlainDate.addDays(ctx.today, i)
		);
		const midnight = (day: PlainDate) =>
			DateTime.formatIso(
				DateTime.makeZonedUnsafe(day, { timeZone: ctx.tz, adjustForTimeZone: true })
			);
		const from = midnight(ctx.today);
		const last = midnight(PlainDate.addDays(ctx.today, booking_horizon_days - 1));
		const until = occurrences(last, input.repeat, BOOKING_AHEAD, zoneClock(ctx.tz)).at(-1) ?? last;
		const pool = yield* loadPool(ctx, from, until, [location]);
		const wantSkill = normalizeSkill(service.skill);
		const preferred = input.provider == null ? [] : [input.provider];
		for (const id of preferred) {
			const provider = pool.providers.find((p) => p.id === id);
			if (provider === undefined)
				return yield* ctx.refuse('errors.provider_unavailable', { field: 'provider' });
			if (!provider.skills.some((s) => normalizeSkill(s) === wantSkill))
				return yield* ctx.refuse('errors.provider_lacks_skill', {
					field: 'provider',
					values: { name: provider.name }
				});
		}
		const qualified = pool.providers.filter(
			(p) =>
				(preferred.length === 0 || preferred.includes(p.id)) &&
				p.skills.some((s) => normalizeSkill(s) === wantSkill)
		);
		const qualifiedIds = new Set(qualified.map((p) => p.id));
		const horizonEndMs = epochMs(
			DateTime.formatIso(
				DateTime.add(
					DateTime.makeZonedUnsafe(PlainDate.addDays(ctx.today, booking_horizon_days), {
						timeZone: ctx.tz,
						adjustForTimeZone: true
					}),
					{ minutes: 0 }
				)
			)
		);
		const relevantBusy = pool.busy.filter(
			(a) =>
				qualifiedIds.has(a.provider) &&
				(input.repeat !== 'once' || epochMs(a.slot.start) < horizonEndMs)
		);
		const drive = new Map(pool.drive);
		const places = [
			...new Map(
				[...qualified.map((p) => p.home_location), ...relevantBusy.map((a) => a.location)].flatMap(
					(p): [string, Point][] => (p === null ? [] : [[cellOf(p), p]])
				)
			).values()
		];
		const uncached =
			location === null
				? []
				: places.filter((place) =>
						[legOf(location, place), legOf(place, location)].some(
							(leg) => leg !== null && !drive.has(leg)
						)
					);
		const timed = uncached.slice(0, MAX_SYNC_TIMED_ORIGIN_CELLS);
		const groups =
			location === null || timed.length === 0
				? []
				: [
						...(() => {
							const outbound = timed.filter((p) => {
								const key = legOf(location, p);
								return key !== null && !drive.has(key);
							});
							return outbound.length === 0 ? [] : [{ from: location, to: outbound }];
						})(),
						...timed.flatMap((origin) => {
							const key = legOf(origin, location);
							return key !== null && !drive.has(key) ? [{ from: origin, to: [location] }] : [];
						})
					];
		const learned = yield* learnLegs(ctx, groups, drive);
		for (const { leg, minutes } of learned) drive.set(leg, minutes);
		const scopedPool = { ...pool, providers: qualified, busy: relevantBusy, drive };
		const estimated =
			location === null ||
			uncached.length > timed.length ||
			lookups(scopedPool, [location], zoneClock(ctx.tz)).some((leg) => !drive.has(leg)) ||
			timed.some((place) =>
				[legOf(location, place), legOf(place, location)].some(
					(leg) => leg !== null && !drive.has(leg)
				)
			);
		const starts = availableSlots(
			{ skill: service.skill, minutes: service.duration_minutes, location },
			days,
			scopedPool,
			zoneClock(ctx.tz),
			ctx.now,
			input.repeat,
			BOOKING_AHEAD,
			preferred
		).flatMap((day) => day.starts);
		if (learned.length > 0)
			yield* ctx.create
				.drive_times(learned, {
					key: `drives:${learned
						.map((row) => row.leg)
						.sort()
						.join('|')}`
				})
				.pipe(
					// Concurrent quotes may cache one of the same directed legs; log conflicts/refusals rather than hiding them.
					Effect.catchTags({
						ActConflict: (error) => Effect.logWarning(error),
						ActRefused: (error) => Effect.logWarning(error)
					})
				);
		const quote = new_id('availability_requests');
		yield* ctx.create.availability_requests([
			{
				id: quote,
				phone,
				address: input.address,
				location,
				service: input.service,
				provider: input.provider ?? null,
				repeat: input.repeat,
				starts
			}
		]);
		return { quote, starts, estimated };
	}
});
