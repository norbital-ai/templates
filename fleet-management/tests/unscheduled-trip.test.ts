import { Effect, Option, Schema } from 'effect';
import { fileURLToPath } from 'node:url';
import { expect, it } from '@effect/vitest';
import { Instant, type Id } from '@norbital-ai/fuselage';
import { committed, type TestOptions } from '@norbital-ai/fuselage-cli/test';
import { workspace as acquireWorkspace, type T } from './test-runtime.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const YARD = { lat: 1.3, lng: 103.8 };
const AWAY = { lat: 1.32, lng: 103.81 };
const PARKED_AT = '2026-06-15T08:50:00.000Z';
const DRIVEN_AT = '2026-06-15T08:55:00.000Z';
const STOPPED_AT = '2026-06-15T08:57:00.000Z';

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

const parked = Effect.fnUntraced(function* (t: T, n: number) {
	const dispatcher = yield* dispatcherOf(t);
	const made = yield* dispatcher.create.vehicles([
		{
			registration_no: `SYN-TRIP-${n}`,
			vehicle_name: `Trip Van ${n}`,
			vehicle_type: 'van',
			transponder_id: `XP-TRIP-${n}`,
			speed_limit_kmh: '70.0',
			odometer_km: '1000.0'
		}
	]);
	const fixed = yield* dispatcher.update.vehicles([
		{
			target: committed(made).of('vehicles'),
			set: {
				last_ping_at: Instant.make(PARKED_AT),
				last_location: YARD,
				current_speed_kmh: '0.0',
				ignition_on: false
			}
		}
	]);
	yield* t.run_due();
	return committed(fixed).of('vehicles');
});

const driving = (speed: string) => ({
	last_ping_at: Instant.make(DRIVEN_AT),
	last_location: AWAY,
	current_speed_kmh: speed,
	ignition_on: true,
	odometer_km: '1003.0'
});

const routesOf = Effect.fnUntraced(function* (t: T, vehicle: Id<'vehicles'>) {
	const dispatcher = yield* dispatcherOf(t);
	return (yield* dispatcher.query.routes({
		name: 'row',
		where: { vehicle_id: { eq: vehicle } }
	})).rows;
});

it.effect(
	'opens unscheduled trips with batch isolation, advances dispatched routes on movement, closes short unscheduled trips cleanly, runs under transponder sync authority, and replays idempotently after crash',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({
				root,
				now: '2026-06-15T09:00:00.000Z',
				providers: [fakeHttpProvider]
			});
			const dispatcher = yield* dispatcherOf(t);
			const admin = yield* t.as(t.admin);

			const stray = yield* parked(t, 1);
			const dispatchedVeh = yield* parked(t, 2);

			const planned = yield* dispatcher.create.routes([
				{
					title: 'Harbour run',
					vehicle_id: dispatchedVeh.id,
					origin_name: 'Yard',
					origin_location: YARD,
					destination_name: 'Harbour',
					destination_location: { lat: 1.36, lng: 103.9 },
					planned_departure: Instant.make(PARKED_AT),
					planned_arrival: Instant.make('2026-06-15T10:00:00.000Z')
				}
			]);
			yield* dispatcher.update.routes([
				{ target: committed(planned).of('routes'), set: { status: 'dispatched' } }
			]);
			yield* t.run_due();

			const dispRev = Number(
				(yield* dispatcher.query.vehicles({
					name: 'row',
					where: { id: { eq: dispatchedVeh.id } }
				})).rows[0]?.['revision']
			);

			const pinged = yield* dispatcher.update.vehicles([
				{ target: stray, set: driving('90.0') },
				{ target: { id: dispatchedVeh.id, revision: dispRev }, set: driving('50.0') }
			]);
			expect(pinged.kind).toBe('committed');
			yield* t.run_due();

			expect(yield* routesOf(t, stray.id)).toMatchObject([
				{
					kind: 'unscheduled_trip',
					status: 'en_route',
					actual_departure: PARKED_AT,
					start_odometer_km: '1000.0',
					track: [
						{ ...YARD, at: PARKED_AT },
						{ ...AWAY, at: DRIVEN_AT }
					]
				}
			]);
			expect(
				(yield* dispatcher.query.fleet_alerts({
					name: 'row',
					where: { vehicle_id: { eq: stray.id } }
				})).rows
			).toMatchObject([{ alert_type: 'overspeed', status: 'open' }]);

			expect(yield* routesOf(t, dispatchedVeh.id)).toMatchObject([
				{ kind: 'dispatched', status: 'en_route', track: [{ ...AWAY, at: DRIVEN_AT }] }
			]);

			const shortVeh = yield* parked(t, 3);
			const shortTrip = committed(
				yield* dispatcher.create.routes([
					{
						title: 'Short hop',
						kind: 'unscheduled_trip',
						vehicle_id: shortVeh.id,
						origin_name: 'Yard',
						origin_location: YARD,
						destination_name: 'Away',
						destination_location: AWAY,
						planned_departure: Instant.make(PARKED_AT),
						planned_arrival: Instant.make(DRIVEN_AT),
						start_odometer_km: '1000.0'
					}
				])
			).of('routes');
			yield* dispatcher.update.vehicles([
				{
					target: shortVeh,
					set: {
						last_ping_at: Instant.make(STOPPED_AT),
						last_location: AWAY,
						current_speed_kmh: '0.0',
						ignition_on: false,
						odometer_km: '1003.0'
					}
				}
			]);
			yield* t.run_due();
			expect(
				(yield* dispatcher.query.routes({
					name: 'row',
					where: { id: { eq: shortTrip.id } }
				})).rows[0]
			).toMatchObject({ status: 'completed', actual_distance_km: '3.00' });

			const syncVeh = yield* parked(t, 4);
			const gateway = committed(
				yield* admin.create.sys_integration([
					{ integration: 'gps_transponder', name: 'Gateway', owner: null }
				])
			).of('sys_integration').id;
			t.fakes.links.answer = () =>
				Effect.succeed({
					status: 200,
					body: [
						{
							protocol: 'teltonika',
							uniqueId: 'XP-TRIP-4',
							fixTime: DRIVEN_AT,
							latitude: AWAY.lat,
							longitude: AWAY.lng,
							speed: 27,
							attributes: { ignition: true, totalDistance: 1_003_000 }
						}
					]
				});
			yield* t.integrations.pair(gateway, { api_key: 'syn-key', webhook_secret: 'syn-secret' });
			yield* t.syncs.read('vehicles.sync.transponder', { instance: gateway });
			yield* t.run_due();
			expect(yield* routesOf(t, syncVeh.id)).toMatchObject([
				{ kind: 'unscheduled_trip', status: 'en_route' }
			]);

			const replayVeh = yield* parked(t, 5);
			const replayPing = yield* dispatcher.update.vehicles([
				{ target: replayVeh, set: driving('90.0') }
			]);
			expect(replayPing.kind).toBe('committed');
			const [queued] = yield* t.db.rows(Schema.Struct({ id: Schema.String }), {
				text: `SELECT id::text AS id FROM sys_run WHERE state = 'queued' AND automation = 'vehicles.effect.update'`,
				params: []
			});
			yield* t.crash(Option.getOrThrow(Option.fromNullishOr(queued)).id);
			yield* t.run_due();
			const [trip] = yield* routesOf(t, replayVeh.id);
			if (trip === undefined) throw new Error('Expected trip to open');
			yield* dispatcher.update.routes([
				{ target: { id: trip.id, revision: trip.revision }, set: { status: 'cancelled' } }
			]);
			t.clock.advance('31min');
			yield* t.run_due();
			expect(yield* routesOf(t, replayVeh.id)).toMatchObject([
				{ kind: 'unscheduled_trip', status: 'cancelled' }
			]);
		}).pipe(Effect.scoped)
);
