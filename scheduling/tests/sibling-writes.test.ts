/**
 * One booking wakes `publish_openings`, `check_drives`, `eta_watch` and `shift_watch` together, and each writes beside
 * what another has read. A run whose schedule rests on reads that have changed is refused when it settles, which is why
 * `publish_openings` reads again. The drive check and the ETA watch page through appointments before they settle, and a
 * page's end lets go of what the run read before it: the same drain settles both, with what they scheduled.
 */
import { expect, it } from '@effect/vitest';
import { Instant, sha256_hex } from '@norbital-ai/fuselage';
import { committed, TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Context, Deferred, Effect, Fiber, Layer, Schema } from 'effect';
import { fixtureId } from './test-runtime.js';

const address = '100 Market Street';
const workspace = Layer.build(
	TestWorkspace.layer({ root: `${process.cwd()}/`, now: '2026-09-30T08:00:00.000Z' })
).pipe(Effect.map((services) => Context.get(services, TestWorkspace)));
type Kit = Effect.Success<typeof workspace>;

/** A booking of one visit for the fixture provider on `day`, at `location` when it has one. */
const visit = (
	day: string,
	hour: number,
	location?: { readonly lat: number; readonly lng: number }
) => ({
	customer: fixtureId('customers', '019ad736-f330-7000-a470-f87a20a7b895'),
	service: fixtureId('services', '019ad736-e778-7000-b1fe-861d5e541192'),
	address,
	...(location === undefined ? {} : { location }),
	preference: 'any' as const,
	repeat: 'once' as const,
	appointments: [
		{
			slot: {
				start: Instant.unsafe(`${day}T${String(hour).padStart(2, '0')}:00:00.000Z`),
				end: Instant.unsafe(`${day}T${String(hour + 1).padStart(2, '0')}:00:00.000Z`)
			},
			address,
			...(location === undefined ? {} : { location }),
			skill: 'hvac_service',
			provider: fixtureId('providers', '019b76dc-1f00-7000-a3bb-dd6cc8f5ac58'),
			attention: 'none' as const
		}
	]
});
/** The states of every run of `automation` a write started. */
const states = (t: Kit, automation: string) =>
	t.db
		.rows(Schema.Struct({ state: Schema.String }), {
			text: `SELECT state FROM sys_run WHERE automation = $1 AND cause = 'write'`,
			params: [automation]
		})
		.pipe(Effect.map((rows) => [...new Set(rows.map((row) => row.state))]));
/** Whether the run `automation` scheduled under `key` is waiting. */
const waiting = (t: Kit, automation: string, key: string) =>
	t.db.value(Schema.Boolean, {
		text: `SELECT EXISTS (SELECT 1 FROM sys_run WHERE automation = $1 AND key = $2 AND state = 'queued')`,
		params: [automation, `fuselage.schedule:${automation}:${sha256_hex(key)}`]
	});

it.effect(
	'a booking’s drain settles the drive check and the ETA watch, each with what it scheduled',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace;
			const booked = yield* (yield* t.as(t.member(['operations']))).act({
				'bookings.create': [visit('2026-10-20', 10)]
			});
			yield* t.run_due();
			expect(yield* states(t, 'check_drives')).toEqual(['succeeded']);
			expect(yield* waiting(t, 'check_drives', 'check_drives:deadline')).toBe(true);
			expect(yield* states(t, 'eta_watch')).toEqual(['succeeded']);
			expect(yield* waiting(t, 'eta_check', `eta-${committed(booked).of('appointments').id}`)).toBe(
				true
			);
		}).pipe(Effect.scoped)
);

it.effect(
	'a setting edited while the drive check waits on Google Routes does not end its run',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace;
			const admin = yield* t.as(t.admin);
			const routes = committed(
				yield* admin.act({
					'sys_integration.create': [
						{ integration: 'google_routes', name: 'Google Routes', owner: null }
					]
				})
			).of('sys_integration').id;
			// the drive check has read the settings and the pool by the time it asks Google Routes: hold it there
			const asked = yield* Deferred.make<void>(),
				answer = yield* Deferred.make<void>();
			t.fakes.links.answer = (instance) =>
				instance !== routes
					? Effect.succeed({ status: 404, body: {} })
					: Deferred.succeed(asked, undefined).pipe(
							Effect.andThen(Deferred.await(answer)),
							Effect.as({
								status: 200,
								body: [
									{
										originIndex: 0,
										destinationIndex: 0,
										duration: '600s',
										condition: 'ROUTE_EXISTS'
									}
								]
							})
						);
			yield* (yield* t.as(t.member(['operations']))).act({
				'bookings.create': [
					visit('2026-10-03', 8, { lat: 40.7128, lng: -74.006 }),
					visit('2026-10-03', 12, { lat: 40.7306, lng: -73.9866 })
				]
			});
			const drained = yield* t.run_due().pipe(Effect.forkScoped);
			yield* Deferred.await(asked);
			// a setting the drive check reads but does not listen to: nothing else would start it again
			yield* admin.act({
				'scheduling_settings.update': [
					{
						target: yield* t.target(
							'scheduling_settings',
							fixtureId('scheduling_settings', '019b76dc-1b18-7000-9fb2-8d92cb205fc3')
						),
						set: { eta_limit_minutes: 45 }
					}
				]
			});
			yield* Deferred.succeed(answer, undefined);
			yield* Fiber.join(drained);
			yield* t.run_due();
			expect(yield* states(t, 'check_drives')).toEqual(['succeeded']);
			expect(yield* waiting(t, 'check_drives', 'check_drives:deadline')).toBe(true);
		}).pipe(Effect.scoped)
);
