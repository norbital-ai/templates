// Public tracking used to grant anonymous visitors every delivery's `tracking` output (and every route and vehicle):
// anyone could list all deliveries, their tokens, consignees, addresses and live vehicle positions, and the token
// filter lived only in the page. A visitor now holds no read on those models; it files a token as its own lookup, whose
// create names the one delivery carrying that token, and reads back only its own lookups.
import { Effect } from 'effect';
import { fileURLToPath } from 'node:url';
import { expect, it } from '@effect/vitest';
import { Instant } from '@norbital-ai/fuselage';
import { recordOf, rowsOf, workspace as acquireWorkspace } from './test-runtime.js';

const root = fileURLToPath(new URL('..', import.meta.url));

it.effect(
	'an anonymous visitor lists no delivery, route or vehicle; a token lookup projects only its own delivery to its own filer',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({ root, now: '2026-06-15T09:00:00.000Z' });
			const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));

			const vehicle = yield* dispatcher.act({
				'vehicles.create': [
					{
						registration_no: 'SYN-TRK-01',
						vehicle_name: 'Tracking Van',
						vehicle_type: 'van',
						transponder_id: 'XP-TRK-1'
					}
				]
			});
			if (vehicle.kind !== 'committed') throw new Error('Vehicle failed');
			const route = yield* dispatcher.act({
				'routes.create': [
					{
						title: 'Tracking Run',
						vehicle_id: recordOf(vehicle.records, 'vehicles').id,
						origin_name: 'Depot',
						origin_location: { lat: 1.32, lng: 103.64 },
						destination_name: 'Harbourfront',
						destination_location: { lat: 1.2756, lng: 103.8618 },
						planned_departure: Instant.make('2026-06-15T08:00:00.000Z'),
						planned_arrival: Instant.make('2026-06-15T10:00:00.000Z')
					}
				]
			});
			if (route.kind !== 'committed') throw new Error('Route failed');
			const routeId = recordOf(route.records, 'routes').id;
			const deliveries = yield* dispatcher.act({
				'deliveries.create': [
					{
						route_id: routeId,
						stop_sequence: 1,
						consignee_name: 'Alpha Stop Co',
						consignee_phone: '+65 9999 0101',
						address: '1 Synthetic Quay',
						location: { lat: 1.2756, lng: 103.8618 },
						tracking_token: 'TRK-SYN-ALPHA'
					},
					{
						route_id: routeId,
						stop_sequence: 2,
						consignee_name: 'Bravo Stop Co',
						address: '2 Synthetic Quay',
						location: { lat: 1.2757, lng: 103.8619 },
						tracking_token: 'TRK-SYN-BRAVO'
					}
				]
			});
			if (deliveries.kind !== 'committed') throw new Error('Deliveries failed');

			// The public app's anonymous visitor reads none of the fleet's tables.
			const anonymous = yield* t.visitor('tracking');
			const listDeliveries = yield* anonymous
				.query({ deliveries: { fields: ['tracking_token', 'consignee_name', 'address'] } })
				.pipe(Effect.flip);
			expect(listDeliveries._tag).toBe('ReadFailed');
			const listRoutes = yield* anonymous
				.query({ routes: { fields: ['route_number'] } })
				.pipe(Effect.flip);
			expect(listRoutes._tag).toBe('ReadFailed');
			const listVehicles = yield* anonymous
				.query({ vehicles: { fields: ['registration_no', 'last_location'] } })
				.pipe(Effect.flip);
			expect(listVehicles._tag).toBe('ReadFailed');

			// Two holders of the public policy: each owns only the lookups it filed.
			const holder = yield* t.as(t.member(['fleet_tracking']));
			const stranger = yield* t.as(t.member(['fleet_tracking']));
			const filed = yield* holder.act({
				'tracking_lookups.create': [{ token: ' TRK-SYN-ALPHA ' }, { token: 'TRK-SYN-NONE' }]
			});
			expect(filed.kind).toBe('committed');

			const mine = rowsOf(
				yield* holder.query({
					tracking_lookups: {
						output: 'tracking',
						fields: ['token', 'delivery'],
						delivery: {
							fields: ['delivery_number', 'consignee_name', 'address', 'status', 'route_id'],
							route_id: {
								fields: ['eta_minutes', 'vehicle_id'],
								vehicle_id: { fields: ['registration_no'] }
							}
						},
						order_by: { token: 'asc' }
					}
				}),
				'tracking_lookups'
			);
			expect(mine).toHaveLength(2);
			expect(mine[0]).toMatchObject({
				token: 'TRK-SYN-ALPHA',
				delivery: {
					consignee_name: 'Alpha Stop Co',
					address: '1 Synthetic Quay',
					status: 'pending',
					route_id: { vehicle_id: { registration_no: 'SYN-TRK-01' } }
				}
			});
			expect(mine[1]).toMatchObject({ token: 'TRK-SYN-NONE', delivery: null });
			// Only the token's own delivery is projected; the other stop and the consignee's phone never appear.
			expect(JSON.stringify(mine)).not.toContain('Bravo Stop Co');
			expect(JSON.stringify(mine)).not.toContain('+65 9999 0101');

			const theirs = rowsOf(
				yield* stranger.query({ tracking_lookups: { output: 'tracking', fields: ['token'] } }),
				'tracking_lookups'
			);
			expect(theirs).toHaveLength(0);
		}).pipe(Effect.scoped)
);
