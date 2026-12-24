// Two telemetry defects: a waypoint's arrival time was the ping's UTC clock (`pingAt.slice(11, 16)`), so a 09:05
// arrival in Singapore read 01:05; and geofence enter/exit alerts were deduplicated per vehicle, so one open "entered
// zone A" alert silently suppressed "entered zone B".
import { Effect, Schema } from 'effect';
import { fileURLToPath } from 'node:url';
import { expect, it } from '@effect/vitest';
import { Instant } from '@norbital-ai/fuselage';
import { committed } from '@norbital-ai/fuselage-cli/test';
import { PlainTimeSchema } from '../src/lib/geo.js';
import { recordOf, workspace as acquireWorkspace } from './test-runtime.js';

const root = fileURLToPath(new URL('..', import.meta.url));

it.effect('records a waypoint arrival as the wall-clock time in the workspace zone', () =>
	Effect.gen(function* () {
		const t = yield* acquireWorkspace({ root, now: '2026-06-15T00:30:00.000Z' });
		const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));

		const vehicle = yield* dispatcher.act({
			'vehicles.create': [
				{
					registration_no: 'SYN-WP-01',
					vehicle_name: 'Waypoint Van',
					vehicle_type: 'van',
					transponder_id: 'XP-WP-1'
				}
			]
		});
		const vehicleId = committed(vehicle).of('vehicles').id;

		const route = yield* dispatcher.act({
			'routes.create': [
				{
					title: 'Early Run',
					vehicle_id: vehicleId,
					origin_name: 'Depot',
					origin_location: { lat: 1.32, lng: 103.7 },
					destination_name: 'Harbour',
					destination_location: { lat: 1.27, lng: 103.86 },
					waypoints: [
						{
							name: 'Gate',
							lat: 1.3,
							lng: 103.8,
							eta: Schema.decodeUnknownSync(PlainTimeSchema)('09:00'),
							status: 'pending'
						}
					],
					// 08:30–10:00 in Singapore
					planned_departure: Instant.make('2026-06-15T00:30:00.000Z'),
					planned_arrival: Instant.make('2026-06-15T02:00:00.000Z')
				}
			]
		});
		const started = yield* dispatcher.act({
			'routes.update': [{ target: committed(route).of('routes'), set: { status: 'en_route' } }]
		});
		const routeId = committed(started).of('routes').id;

		const fresh = (yield* dispatcher.query({
			vehicles: { where: { id: { eq: vehicleId } }, fields: ['revision'] }
		})).vehicles.rows[0];
		// 01:05 UTC is 09:05 in Asia/Singapore, the workspace zone
		const ping = yield* dispatcher.act({
			'vehicles.update': [
				{
					target: { id: vehicleId, revision: Number(fresh?.['revision']) },
					set: {
						last_ping_at: Instant.make('2026-06-15T01:05:00.000Z'),
						last_location: { lat: 1.3001, lng: 103.8001 },
						current_speed_kmh: '20.0',
						ignition_on: true
					}
				}
			]
		});
		if (ping.kind !== 'committed') throw new Error('Ping failed');
		yield* t.run_due();

		const waypoints = (yield* dispatcher.query({
			routes: { where: { id: { eq: routeId } }, fields: ['waypoints'] }
		})).routes.rows[0]?.['waypoints'];
		expect(waypoints).toEqual([
			{
				name: 'Gate',
				lat: 1.3,
				lng: 103.8,
				eta: '09:00',
				status: 'arrived',
				arrived_at: '09:05'
			}
		]);
	}).pipe(Effect.scoped)
);

it.effect(
	'an open "entered" alert for one zone does not suppress entering another; re-entering the same zone still dedupes',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({ root, now: '2026-06-15T09:00:00.000Z' });
			const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));
			const configAdmin = yield* t.as(
				t.member(['fleet_read', 'fleet_operations', 'fleet_configuration'])
			);

			const zones = yield* configAdmin.act({
				'geofences.create': [
					{
						code: 'SYN-ZONE-A',
						name: 'Zone A',
						zone_type: 'customer',
						shape: 'circle',
						center: { lat: 1.3, lng: 103.8 },
						radius_m: 200,
						alert_on_enter: true,
						active: true
					},
					{
						code: 'SYN-ZONE-B',
						name: 'Zone B',
						zone_type: 'customer',
						shape: 'circle',
						center: { lat: 1.31, lng: 103.81 },
						radius_m: 200,
						alert_on_enter: true,
						active: true
					}
				]
			});
			if (zones.kind !== 'committed') throw new Error('Zones failed');
			const zoneA = recordOf(zones.records, 'geofences', 0).id;
			const zoneB = recordOf(zones.records, 'geofences', 1).id;

			const vehicle = yield* dispatcher.act({
				'vehicles.create': [
					{
						registration_no: 'SYN-GZ-01',
						vehicle_name: 'Zone Hopper',
						vehicle_type: 'van',
						transponder_id: 'XP-GZ-1'
					}
				]
			});
			let vehicleRef = committed(vehicle).of('vehicles');

			// slow pings (no overspeed, no unscheduled trip): A, then B, then back into A
			const fixes = [
				{ at: '2026-06-15T09:01:00.000Z', lat: 1.3, lng: 103.8 },
				{ at: '2026-06-15T09:06:00.000Z', lat: 1.31, lng: 103.81 },
				{ at: '2026-06-15T09:11:00.000Z', lat: 1.3, lng: 103.8 }
			] as const;
			for (const fix of fixes) {
				const ping = yield* dispatcher.act({
					'vehicles.update': [
						{
							target: vehicleRef,
							set: {
								last_ping_at: Instant.make(fix.at),
								last_location: { lat: fix.lat, lng: fix.lng },
								current_speed_kmh: '5.0',
								ignition_on: true
							}
						}
					]
				});
				vehicleRef = committed(ping).of('vehicles');
				yield* t.run_due();
			}

			const entered = (yield* dispatcher.query({
				fleet_alerts: {
					where: { vehicle_id: { eq: vehicleRef.id }, alert_type: { eq: 'geofence_enter' } },
					fields: ['geofence_id', 'status'],
					order_by: { recorded_at: 'asc' }
				}
			})).fleet_alerts.rows;
			expect(entered.map((a) => a['geofence_id'])).toEqual([zoneA, zoneB]);
		}).pipe(Effect.scoped)
);
