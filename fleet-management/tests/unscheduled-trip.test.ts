// A vehicle that drives off with no active route opens an unscheduled trip. The trip was created `en_route`, which the
// store refuses of any new route (it starts `planned`), and one act carried the whole batch: the trip never opened, and
// the batch's other vehicles lost their tracks and every vehicle its alerts.
import { Effect, Option, Schema } from 'effect';
import { fileURLToPath } from 'node:url';
import { expect, it } from '@effect/vitest';
import { Instant, type Id } from '@norbital-ai/fuselage';
import type { TestOptions } from '@norbital-ai/fuselage-cli/test';
import { recordOf, rowsOf, workspace as acquireWorkspace, type T } from './test-runtime.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const YARD = { lat: 1.3, lng: 103.8 };
/** About 2.5 km from the yard: far enough to be a trip. */
const AWAY = { lat: 1.32, lng: 103.81 };
const PARKED_AT = '2026-06-15T08:50:00.000Z';
const DRIVEN_AT = '2026-06-15T08:55:00.000Z';

const fakeHttpProvider: NonNullable<TestOptions['providers']>[number] = {
	driver: 'http',
	id: 'fake-http',
	label: 'Fake HTTP',
	setup: { kind: 'form', steps: [], fields: [] },
	async open(ctx) {
		return {
			async pair() {
				await ctx.credentials.write(new Map([['credential', { api_key: 'syn' }]]));
				await ctx.status({ state: 'connected' });
			},
			async close() {}
		};
	}
};

const dispatcherOf = (t: T) => t.as(t.member(['fleet_read', 'fleet_operations']));
/** A vehicle parked at the yard, where its last ping was. */
const parked = Effect.fnUntraced(function* (t: T, n: number) {
	const dispatcher = yield* dispatcherOf(t);
	const made = yield* dispatcher.act({
		'vehicles.create': [
			{
				registration_no: `SYN-TRIP-${n}`,
				vehicle_name: `Trip Van ${n}`,
				vehicle_type: 'van',
				transponder_id: `XP-TRIP-${n}`,
				speed_limit_kmh: '70.0',
				odometer_km: '1000.0'
			}
		]
	});
	if (made.kind !== 'committed') throw new Error('Vehicle failed');
	const fixed = yield* dispatcher.act({
		'vehicles.update': [
			{
				target: recordOf(made.records, 'vehicles'),
				set: {
					last_ping_at: Instant.make(PARKED_AT),
					last_location: YARD,
					current_speed_kmh: '0.0',
					ignition_on: false
				}
			}
		]
	});
	if (fixed.kind !== 'committed') throw new Error('First fix failed');
	expect((yield* t.run_due()).failed).toEqual([]);
	return recordOf(fixed.records, 'vehicles');
});
/** The ping of a vehicle found driving away from the yard. */
const driving = (speed: string) => ({
	last_ping_at: Instant.make(DRIVEN_AT),
	last_location: AWAY,
	current_speed_kmh: speed,
	ignition_on: true,
	odometer_km: '1003.0'
});
const routesOf = Effect.fnUntraced(function* (t: T, vehicle: Id<'vehicles'>) {
	const dispatcher = yield* dispatcherOf(t);
	return rowsOf(
		yield* dispatcher.query({
			routes: {
				where: { vehicle_id: { eq: vehicle } },
				fields: ['kind', 'status', 'track', 'actual_departure', 'start_odometer_km', 'revision']
			}
		}),
		'routes'
	);
});

it.effect(
	'a vehicle that drives off opens a trip under way, and its batch keeps its tracks and alerts',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({ root, now: '2026-06-15T09:00:00.000Z' });
			const dispatcher = yield* dispatcherOf(t);
			const stray = yield* parked(t, 1);
			const routed = yield* parked(t, 2);
			// the second vehicle drives a dispatched route
			const planned = yield* dispatcher.act({
				'routes.create': [
					{
						title: 'Harbour run',
						vehicle_id: routed.id,
						origin_name: 'Yard',
						origin_location: YARD,
						destination_name: 'Harbour',
						destination_location: { lat: 1.36, lng: 103.9 },
						planned_departure: Instant.make(PARKED_AT),
						planned_arrival: Instant.make('2026-06-15T10:00:00.000Z')
					}
				]
			});
			if (planned.kind !== 'committed') throw new Error('Route failed');
			yield* dispatcher.act({
				'routes.update': [
					{ target: recordOf(planned.records, 'routes'), set: { status: 'en_route' } }
				]
			});
			expect((yield* t.run_due()).failed).toEqual([]);
			const revision = Number(
				rowsOf(
					yield* dispatcher.query({
						vehicles: { where: { id: { eq: routed.id } }, fields: ['revision'] }
					}),
					'vehicles'
				)[0]?.['revision']
			);

			// one batch of pings: the stray one drives off past its speed limit, the routed one along its route
			const pinged = yield* dispatcher.act({
				'vehicles.update': [
					{ target: stray, set: driving('90.0') },
					{ target: { id: routed.id, revision }, set: driving('50.0') }
				]
			});
			expect(pinged.kind).toBe('committed');
			expect((yield* t.run_due()).failed).toEqual([]);

			const trips = yield* routesOf(t, stray.id);
			expect(trips).toHaveLength(1);
			expect(trips[0]).toMatchObject({
				kind: 'unscheduled_trip',
				status: 'en_route',
				// it set off where and when it was last seen parked
				actual_departure: PARKED_AT,
				start_odometer_km: '1000.0',
				track: [
					{ ...YARD, at: PARKED_AT },
					{ ...AWAY, at: DRIVEN_AT }
				]
			});
			const [moving] = rowsOf(
				yield* dispatcher.query({
					vehicles: { where: { id: { eq: stray.id } }, fields: ['status'] }
				}),
				'vehicles'
			);
			expect(moving?.['status']).toBe('en_route');
			const alerts = rowsOf(
				yield* dispatcher.query({
					fleet_alerts: { fields: ['vehicle_id', 'alert_type', 'status'] }
				}),
				'fleet_alerts'
			);
			expect(alerts).toHaveLength(1);
			expect(alerts[0]).toMatchObject({
				vehicle_id: stray.id,
				alert_type: 'overspeed',
				status: 'open'
			});
			expect(yield* routesOf(t, routed.id)).toMatchObject([
				{ kind: 'dispatched', status: 'en_route', track: [{ ...AWAY, at: DRIVEN_AT }] }
			]);
		}).pipe(Effect.scoped)
);

it.effect('the transponder sync opens a trip under its own authority', () =>
	Effect.gen(function* () {
		const t = yield* acquireWorkspace({
			root,
			now: '2026-06-15T09:00:00.000Z',
			providers: [fakeHttpProvider]
		});
		const vehicle = yield* parked(t, 1);
		const connected = yield* (yield* t.as(t.admin)).act({
			'sys_integration.create': [{ integration: 'gps_transponder', name: 'Gateway', owner: null }]
		});
		if (connected.kind !== 'committed') throw new Error('Gateway failed');
		const gateway = recordOf(connected.records, 'sys_integration').id;
		t.fakes.links.answer = () =>
			Effect.succeed({
				status: 200,
				body: [
					{
						protocol: 'teltonika',
						uniqueId: 'XP-TRIP-1',
						fixTime: DRIVEN_AT,
						latitude: AWAY.lat,
						longitude: AWAY.lng,
						speed: 27, // knots, about 50 km/h
						attributes: { ignition: true, totalDistance: 1_003_000 }
					}
				]
			});
		yield* t.integrations.pair(gateway, { api_key: 'syn-key', webhook_secret: 'syn-secret' });
		yield* t.syncs.read('vehicles.sync.transponder', { instance: gateway });
		expect((yield* t.run_due()).failed).toEqual([]);
		expect(yield* routesOf(t, vehicle.id)).toMatchObject([
			{ kind: 'unscheduled_trip', status: 'en_route' }
		]);
	}).pipe(Effect.scoped)
);

it.effect('a ping handled again opens no second trip, even once the first was closed', () =>
	Effect.gen(function* () {
		const t = yield* acquireWorkspace({ root, now: '2026-06-15T09:00:00.000Z' });
		const dispatcher = yield* dispatcherOf(t);
		const vehicle = yield* parked(t, 1);
		// past its speed limit: handled again, the ping finds its alert open, so its writes differ from the first time's
		const pinged = yield* dispatcher.act({
			'vehicles.update': [{ target: vehicle, set: driving('90.0') }]
		});
		expect(pinged.kind).toBe('committed');
		const [queued] = yield* t.db.rows(Schema.Struct({ id: Schema.String }), {
			text: `SELECT id::text AS id FROM sys_run WHERE state = 'queued' AND automation = 'vehicles.effect.update'`,
			params: []
		});
		// the host dies as the effect ends, its trip already stored; past its lease the effect runs again from the start
		yield* t.crash(Option.getOrThrow(Option.fromNullishOr(queued)).id);
		yield* t.run_due();
		const [trip] = yield* routesOf(t, vehicle.id);
		if (trip === undefined) throw new Error('The trip was not opened');
		// meanwhile a dispatcher calls the trip off
		const closed = yield* dispatcher.act({
			'routes.update': [
				{
					target: recordOf(
						[{ model: 'routes', id: String(trip['id']), revision: Number(trip['revision']) }],
						'routes'
					),
					set: { status: 'cancelled' }
				}
			]
		});
		expect(closed.kind).toBe('committed');
		t.clock.advance('31min');
		expect((yield* t.run_due()).failed).toEqual([]);
		expect(yield* routesOf(t, vehicle.id)).toMatchObject([
			{ kind: 'unscheduled_trip', status: 'cancelled' }
		]);
	}).pipe(Effect.scoped)
);
