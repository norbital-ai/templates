import { DateTime, Effect } from 'effect';
import { automation, new_id, PlainDate } from '@norbital-ai/fuselage';
import { learnLegs, loadPool, settingsOf } from '../lib/dispatch.js';
import {
	availableSlots,
	BOOKING_AHEAD,
	legOf,
	lookups,
	normalizeSkill,
	occurrences,
	REPEATS,
	type Point
} from '../lib/matching.js';

/**
 * A portal customer's open start times for a service at their address, timed against real travel and the whole
 * recurrence. The quote is kept under their verified number: `booking_requests` accepts only a start it offered.
 */
export default automation({
	mode: 'call',
	agent: 'never',
	description:
		'Answers a portal customer’s open start times from service skill, provider preference, address travel, and recurrence.',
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
	run: function* (input, ctx) {
		const { actor } = ctx.trigger;
		const phone = actor.kind === 'member' ? actor.phone : null;
		if (phone === null) return yield* ctx.refuse('errors.other_number');
		const { booking_horizon_days } = yield* settingsOf(ctx);
		const { services, customers } = yield* ctx.query({
			services: {
				where: { id: { eq: input.service }, active: { eq: true } },
				fields: ['skill', 'duration_minutes'],
				limit: 1
			},
			customers: {
				where: { phone: { eq: phone } },
				fields: ['address', 'location'],
				limit: 1
			}
		});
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
		const until = occurrences(last, input.repeat, BOOKING_AHEAD, ctx.tz).at(-1) ?? last;
		const pool = yield* loadPool(ctx, from, until, [location]);
		const preferred = input.provider == null ? [] : [input.provider];
		for (const id of preferred) {
			const provider = pool.providers.find((p) => p.id === id);
			if (provider === undefined)
				return yield* ctx.refuse('errors.provider_unavailable', { field: 'provider' });
			const skill = normalizeSkill(service.skill);
			if (!provider.skills.some((s) => normalizeSkill(s) === skill))
				return yield* ctx.refuse('errors.provider_lacks_skill', {
					field: 'provider',
					values: { name: provider.name }
				});
		}
		// driving times between the customer and up to 24 places providers leave from or stop at
		const places = [
			...new Map(
				[
					...pool.providers.map((p) => p.home_location),
					...pool.busy.map((a) => a.location)
				].flatMap((p): [string, Point][] => (p === null ? [] : [[`${p.lat},${p.lng}`, p]]))
			).values()
		];
		const timed = places.slice(0, 24);
		const drive = new Map(pool.drive);
		const learned =
			location === null
				? []
				: yield* learnLegs(
						ctx,
						[
							{ from: location, to: timed },
							...timed.map((origin) => ({ from: origin, to: [location] }))
						],
						drive
					);
		for (const { leg, minutes } of learned) drive.set(leg, minutes);
		const estimated =
			location === null ||
			places.length > timed.length ||
			lookups(pool, [location], ctx.tz).some((leg) => !drive.has(leg)) ||
			timed.some((place) =>
				[legOf(location, place), legOf(place, location)].some(
					(leg) => leg !== null && !drive.has(leg)
				)
			);
		const starts = availableSlots(
			{ skill: service.skill, minutes: service.duration_minutes, location },
			days,
			{ ...pool, drive },
			ctx.tz,
			ctx.now,
			input.repeat,
			BOOKING_AHEAD,
			preferred
		).flatMap((day) => day.starts);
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
					// Concurrent quotes may cache one of the same directed legs; log conflicts/refusals rather than hiding them.
					Effect.catchTags({
						ActConflict: (error) => Effect.logWarning(error),
						ActRefused: (error) => Effect.logWarning(error)
					})
				);
		const quote = new_id('availability_requests');
		yield* ctx.act({
			'availability_requests.create': [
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
			]
		});
		return { quote, starts, estimated };
	}
});
