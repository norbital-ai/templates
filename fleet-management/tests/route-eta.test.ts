// The routes page's Refresh ETAs button runs `refresh_route_eta`. It read at most 500 active routes and 500 open delay
// alerts and went on to write from what it had, so on a larger fleet a route's ETA went stale and a late one was
// alerted again at every press.
import { Effect, Schema } from 'effect';
import { fileURLToPath } from 'node:url';
import { expect, it } from '@effect/vitest';
import { Instant } from '@norbital-ai/fuselage';
import { recordOf, rowsOf, workspace as acquireWorkspace } from './test-runtime.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const ROUTES = 520;
const Refreshed = Schema.Struct({
	updated_routes: Schema.Number,
	delay_alerts_created: Schema.Number,
	used_google_routes: Schema.Boolean
});

it.effect('refreshes every active route, however many, and alerts each delay once', () =>
	Effect.gen(function* () {
		const t = yield* acquireWorkspace({ root, now: '2026-06-15T09:00:00.000Z' });
		const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));
		const vehicle = yield* dispatcher.act({
			'vehicles.create': [
				{
					registration_no: 'SYN-ETA-01',
					vehicle_name: 'Trip Van',
					vehicle_type: 'van',
					transponder_id: 'XP-ETA-1'
				}
			]
		});
		if (vehicle.kind !== 'committed') throw new Error('Vehicle failed');
		const vehicleId = recordOf(vehicle.records, 'vehicles').id;
		// trips under way across the island, an hour's drive each, at an ETA of nothing; the first is due in a minute
		const trips = yield* dispatcher.act({
			'routes.create': Array.from({ length: ROUTES }, (_, i) => ({
				title: `Trip ${i}`,
				kind: 'unscheduled_trip' as const,
				vehicle_id: vehicleId,
				origin_name: 'West Yard',
				origin_location: { lat: 1.32, lng: 103.65 },
				destination_name: 'East Hub',
				destination_location: { lat: 1.37, lng: 103.99 },
				planned_departure: Instant.make('2026-06-15T09:00:00.000Z'),
				planned_arrival: Instant.make(
					i === 0 ? '2026-06-15T09:01:00.000Z' : '2026-06-15T23:00:00.000Z'
				),
				eta_minutes: 0
			}))
		});
		if (trips.kind !== 'committed') throw new Error('Trips failed');
		// each departs by its own move, once opened
		expect((yield* t.run_due()).failed).toEqual([]);

		const pressed = yield* dispatcher.run('refresh_route_eta', {}, Refreshed);
		expect(pressed).toEqual({
			updated_routes: ROUTES,
			delay_alerts_created: 1,
			used_google_routes: false
		});
		const stale = rowsOf(
			yield* dispatcher.query({
				routes: { where: { eta_minutes: { eq: 0 } }, fields: [], limit: ROUTES }
			}),
			'routes'
		);
		expect(stale).toHaveLength(0);

		const again = yield* dispatcher.run('refresh_route_eta', {}, Refreshed);
		expect(again).toEqual({
			updated_routes: 0,
			delay_alerts_created: 0,
			used_google_routes: false
		});
	}).pipe(Effect.scoped)
);
