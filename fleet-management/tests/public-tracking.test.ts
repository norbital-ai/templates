// Public tracking once granted anonymous visitors every delivery's `tracking` output (and every route and vehicle):
// anyone could list all deliveries, their tokens, consignees, addresses and live vehicle positions, and the token
// filter lived only in the page. A visitor now holds no read at all: it asks `track_delivery` about one token.
import { Effect, Schema } from 'effect';
import { fileURLToPath } from 'node:url';
import { expect, it } from '@effect/vitest';
import { Instant } from '@norbital-ai/fuselage';
import { recordOf, workspace as acquireWorkspace } from './test-runtime.js';

const root = fileURLToPath(new URL('..', import.meta.url));

/** Whatever the call answers, nothing left out. */
const Answer = Schema.Struct({ delivery: Schema.Json });

it.effect(
	'an anonymous visitor reads and writes nothing; a token answers only the delivery it names, within a rate',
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

			// nor does it start anything but the one call, or write
			const refresh = yield* anonymous.run('refresh_route_eta', {}, Schema.Json).pipe(Effect.flip);
			expect(refresh._tag).toBe('ActRefused');
			const edit = yield* anonymous
				.act({
					'deliveries.update': [
						{ target: recordOf(deliveries.records, 'deliveries'), set: { notes: 'Seen' } }
					]
				})
				.pipe(Effect.flip);
			expect(edit._tag).toBe('ActRefused');

			// The token's own delivery, as its page shows it and no more: no phone, position, driver or other stop.
			const alpha = yield* anonymous.run('track_delivery', { token: ' TRK-SYN-ALPHA ' }, Answer);
			expect(alpha).toEqual({
				delivery: {
					delivery_number: expect.stringMatching(/^DEL-/),
					consignee_name: 'Alpha Stop Co',
					address: '1 Synthetic Quay',
					cargo_summary: null,
					ordered_qty: '1',
					delivered_qty: null,
					status: 'pending',
					eta_minutes: expect.any(Number),
					vehicle: 'SYN-TRK-01',
					pod: null
				}
			});

			// A wrong, partial or blank token all answer alike: not found.
			for (const token of ['TRK-SYN-NONE', 'TRK-SYN', 'trk-syn-alpha', '%', ' '])
				expect(yield* anonymous.run('track_delivery', { token }, Answer), token).toEqual({
					delivery: null
				});

			// Once delivered, the arrival estimate gives way to the proof.
			const proven = yield* dispatcher.act({
				'deliveries.update': [
					{
						target: recordOf(deliveries.records, 'deliveries'),
						set: {
							status: 'delivered',
							recipient_name: 'A. Receiver',
							pod_signed: true,
							pod_location: { lat: 1.2756, lng: 103.8618 }
						}
					}
				]
			});
			expect(proven.kind).toBe('committed');
			const delivered = yield* anonymous.run('track_delivery', { token: 'TRK-SYN-ALPHA' }, Answer);
			expect(delivered).toMatchObject({
				delivery: {
					status: 'delivered',
					eta_minutes: null,
					pod: {
						captured_at: '2026-06-15T09:00:00.000Z',
						recipient_name: 'A. Receiver',
						verification: 'verified'
					}
				}
			});

			// Guessing tokens runs out: 120 an hour from one address, whatever it opens as.
			const guess = (n: number) =>
				Effect.forEach(Array.from({ length: n }), () =>
					t.visitor('tracking', { ip: '203.0.113.9' }).pipe(
						Effect.flatMap((guesser) =>
							guesser.run('track_delivery', { token: 'TRK-SYN-NONE' }, Answer)
						),
						Effect.match({ onSuccess: () => 'answered', onFailure: (error) => error._tag })
					)
				);
			const guesses: string[] = [];
			for (let minute = 0; minute < 4; minute++) {
				guesses.push(...(yield* guess(30)));
				t.clock.advance('1min');
			}
			expect(guesses.filter((outcome) => outcome === 'answered')).toHaveLength(120);
			expect(yield* guess(1)).toEqual(['ActRefused']);
			const elsewhere = yield* t.visitor('tracking', { ip: '203.0.113.10' });
			expect(yield* elsewhere.run('track_delivery', { token: 'TRK-SYN-NONE' }, Answer)).toEqual({
				delivery: null
			});
		}).pipe(Effect.scoped)
);
