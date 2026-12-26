import { Effect, Schema } from 'effect';
import { fileURLToPath } from 'node:url';
import { expect, it } from '@effect/vitest';
import { Instant } from '@norbital-ai/fuselage';
import { committed, type TestOptions } from '@norbital-ai/fuselage-cli/test';
import { UNLOAD_MINUTES } from '../src/lib/geo.js';
import { recordOf, workspace as acquireWorkspace } from './test-runtime.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const BATCH_ROUTES = 120;

const Refreshed = Schema.Struct({
	updated_routes: Schema.Number,
	delay_alerts_created: Schema.Number,
	used_google_routes: Schema.Boolean
});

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

it.effect(
	'computes multi-stop per-delivery ETAs (distance estimate and Google computeRoutes) and paginates route batches with delay alert dedupe',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({
				root,
				now: '2026-06-15T09:00:00.000Z',
				providers: [fakeHttpProvider]
			});
			const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));
			const admin = yield* t.as(t.admin);

			const veh = yield* dispatcher.create.vehicles([
				{
					registration_no: 'SYN-ETA-01',
					vehicle_name: 'Multi-Stop Van',
					vehicle_type: 'van',
					transponder_id: 'XP-ETA-1',
					last_location: { lat: 1.32, lng: 103.65 },
					current_speed_kmh: '45.0'
				}
			]);
			const vehicleId = committed(veh).of('vehicles').id;

			const multiRoute = yield* dispatcher.create.routes([
				{
					title: 'Two-Stop West-East',
					vehicle_id: vehicleId,
					origin_name: 'West Yard',
					origin_location: { lat: 1.32, lng: 103.65 },
					destination_name: 'East Hub',
					destination_location: { lat: 1.37, lng: 103.99 },
					planned_departure: Instant.make('2026-06-15T08:50:00.000Z'),
					planned_arrival: Instant.make('2026-06-15T23:00:00.000Z')
				}
			]);
			const multiRouteRef = committed(multiRoute).of('routes');
			const stops = yield* dispatcher.create.deliveries([
				{
					route_id: multiRouteRef.id,
					stop_sequence: 1,
					consignee_name: 'Midway Depot',
					address: '10 Jurong Rd',
					location: { lat: 1.34, lng: 103.75 },
					tracking_token: 'TRK-MULTI-1'
				},
				{
					route_id: multiRouteRef.id,
					stop_sequence: 2,
					consignee_name: 'East Hub',
					address: '99 Changi Rd',
					location: { lat: 1.37, lng: 103.99 },
					tracking_token: 'TRK-MULTI-2'
				}
			]);
			if (stops.kind !== 'committed') throw new Error('Stops failed');
			const s1Id = recordOf(stops.records, 'deliveries', 0).id;
			const s2Id = recordOf(stops.records, 'deliveries', 1).id;

			yield* dispatcher.update.routes([{ target: multiRouteRef, set: { status: 'en_route' } }]);
			yield* t.run_due();

			const estRefresh = yield* dispatcher.run('refresh_route_eta', {}, Refreshed);
			expect(estRefresh.used_google_routes).toBe(false);

			const estState = yield* Effect.all(
				{
					routes: dispatcher.query.routes({ name: 'row', where: { id: { eq: multiRouteRef.id } } }),
					deliveries: dispatcher.query.deliveries({
						name: 'row',
						where: { id: { in: [s1Id, s2Id] } },
						order_by: { stop_sequence: 'asc' }
					})
				},
				{ concurrency: 'unbounded' }
			);
			const estS1 = Number(estState.deliveries.rows[0]?.['eta_minutes']);
			const estS2 = Number(estState.deliveries.rows[1]?.['eta_minutes']);
			expect(estS1).toBeGreaterThan(0);
			expect(estS2).toBeGreaterThan(estS1 + UNLOAD_MINUTES);
			expect(estState.routes.rows[0]?.['eta_minutes']).toBe(estS2);

			const conn = yield* admin.create.sys_integration([
				{ integration: 'google_routes', name: 'Google Routes', owner: null }
			]);
			const googleId = committed(conn).of('sys_integration').id;
			const pathsSeen: string[] = [];
			t.fakes.links.answer = (_instance, rawReq) => {
				const req = Schema.decodeUnknownSync(Schema.Struct({ path: Schema.String }))(rawReq);
				pathsSeen.push(req.path);
				if (req.path === '/directions/v2:computeRoutes') {
					return Effect.succeed({
						status: 200,
						body: {
							routes: [{ legs: [{ duration: '720s' }, { duration: '1200s' }] }]
						}
					});
				}
				return Effect.succeed({
					status: 200,
					body: [
						{ originIndex: 0, destinationIndex: 0, condition: 'ROUTE_EXISTS', duration: '900s' }
					]
				});
			};
			yield* t.integrations.pair(googleId, { api_key: 'syn-gkey' });

			const googleRefresh = yield* dispatcher.run('refresh_route_eta', {}, Refreshed);
			expect(googleRefresh.used_google_routes).toBe(true);
			expect(pathsSeen).toContain('/directions/v2:computeRoutes');

			const googleState = yield* Effect.all(
				{
					routes: dispatcher.query.routes({ name: 'row', where: { id: { eq: multiRouteRef.id } } }),
					deliveries: dispatcher.query.deliveries({
						name: 'row',
						where: { id: { in: [s1Id, s2Id] } },
						order_by: { stop_sequence: 'asc' }
					})
				},
				{ concurrency: 'unbounded' }
			);
			expect(googleState.deliveries.rows[0]?.['eta_minutes']).toBe(12);
			expect(googleState.deliveries.rows[1]?.['eta_minutes']).toBe(12 + UNLOAD_MINUTES + 20);
			expect(googleState.routes.rows[0]?.['eta_minutes']).toBe(12 + UNLOAD_MINUTES + 20);

			const connFresh = (yield* admin.query.sys_integration({
				name: 'default',
				where: { id: { eq: googleId } }
			})).rows[0];
			if (connFresh === undefined) throw new Error('Expected google_routes integration row');
			yield* admin.update.sys_integration([
				{
					target: { id: googleId, revision: Number(connFresh['revision']) },
					set: { active: false }
				}
			]);
			const multiFresh = (yield* dispatcher.query.routes({
				name: 'row',
				where: { id: { eq: multiRouteRef.id } }
			})).rows[0];
			yield* dispatcher.update.routes([
				{
					target: { id: multiRouteRef.id, revision: Number(multiFresh?.['revision']) },
					set: { status: 'completed' }
				}
			]);

			const trips = yield* dispatcher.create.routes(
				Array.from({ length: BATCH_ROUTES }, (_, i) => ({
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
			);
			if (trips.kind !== 'committed') throw new Error('Trips failed');
			yield* t.run_due();

			const activeTrips = (yield* dispatcher.query.routes({
				name: 'row',
				where: { status: { eq: 'en_route' } },
				limit: BATCH_ROUTES
			})).rows;
			yield* dispatcher.update.routes(
				activeTrips.map((r) => ({
					target: { id: r.id, revision: Number(r['revision']) },
					set: { eta_minutes: 0 }
				}))
			);

			const pressed = yield* dispatcher.run('refresh_route_eta', {}, Refreshed);
			expect(pressed).toEqual({
				updated_routes: BATCH_ROUTES,
				delay_alerts_created: 1,
				used_google_routes: false
			});
			const stale = (yield* dispatcher.query.routes({
				name: 'row',
				where: { status: { eq: 'en_route' }, eta_minutes: { eq: 0 } },
				limit: BATCH_ROUTES
			})).rows;
			expect(stale).toHaveLength(0);

			const again = yield* dispatcher.run('refresh_route_eta', {}, Refreshed);
			expect(again).toEqual({
				updated_routes: 0,
				delay_alerts_created: 0,
				used_google_routes: false
			});
		}).pipe(Effect.scoped)
);
