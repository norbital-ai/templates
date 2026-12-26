import { Effect, Schema } from 'effect';
import { fileURLToPath } from 'node:url';
import { expect, it } from '@effect/vitest';
import { Instant } from '@norbital-ai/fuselage';
import { committed } from '@norbital-ai/fuselage-cli/test';
import { recordOf, workspace as acquireWorkspace } from './test-runtime.js';

const root = fileURLToPath(new URL('..', import.meta.url));

const Answer = Schema.Struct({ delivery: Schema.Json });

it.effect(
	'enforces anonymous read/write isolation, serves per-stop ETAs via track_delivery, clears ETA on delivery, and enforces per-IP rate limits',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({ root, now: '2026-06-15T09:00:00.000Z' });
			const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));

			const vehicle = yield* dispatcher.create.vehicles([
				{
					registration_no: 'SYN-TRK-01',
					vehicle_name: 'Tracking Van',
					vehicle_type: 'van',
					transponder_id: 'XP-TRK-1',
					last_location: { lat: 1.32, lng: 103.64 }
				}
			]);
			const route = yield* dispatcher.create.routes([
				{
					title: 'Tracking Run',
					vehicle_id: committed(vehicle).of('vehicles').id,
					origin_name: 'Depot',
					origin_location: { lat: 1.32, lng: 103.64 },
					destination_name: 'Harbourfront',
					destination_location: { lat: 1.36, lng: 103.98 },
					planned_departure: Instant.make('2026-06-15T08:00:00.000Z'),
					planned_arrival: Instant.make('2026-06-15T10:30:00.000Z')
				}
			]);
			const routeRef = committed(route).of('routes');
			const deliveries = yield* dispatcher.create.deliveries([
				{
					route_id: routeRef.id,
					stop_sequence: 1,
					consignee_name: 'Alpha Stop Co',
					consignee_phone: '+65 9999 0101',
					address: '1 Synthetic Quay',
					location: { lat: 1.33, lng: 103.72 },
					tracking_token: 'TRK-SYN-ALPHA'
				},
				{
					route_id: routeRef.id,
					stop_sequence: 2,
					consignee_name: 'Bravo Stop Co',
					address: '2 Synthetic Quay',
					location: { lat: 1.36, lng: 103.98 },
					tracking_token: 'TRK-SYN-BRAVO'
				}
			]);
			if (deliveries.kind !== 'committed') throw new Error('Deliveries failed');
			const alphaStop = recordOf(deliveries.records, 'deliveries', 0);

			const started = yield* dispatcher.update.routes([
				{ target: routeRef, set: { status: 'en_route' } }
			]);
			expect(started.kind).toBe('committed');
			yield* t.run_due();

			const anonymous = yield* t.visitor('tracking');
			const listDeliveries = yield* anonymous.query.deliveries({ name: 'row' }).pipe(Effect.flip);
			expect(listDeliveries._tag).toBe('ReadFailed');
			const listRoutes = yield* anonymous.query.routes({ name: 'row' }).pipe(Effect.flip);
			expect(listRoutes._tag).toBe('ReadFailed');
			const listVehicles = yield* anonymous.query.vehicles({ name: 'row' }).pipe(Effect.flip);
			expect(listVehicles._tag).toBe('ReadFailed');

			const refresh = yield* anonymous.run('refresh_route_eta', {}, Schema.Json).pipe(Effect.flip);
			expect(refresh._tag).toBe('ActRefused');
			const edit = yield* anonymous.update
				.deliveries([{ target: alphaStop, set: { notes: 'Seen' } }])
				.pipe(Effect.flip);
			expect(edit._tag).toBe('ActRefused');

			const TrackedDelivery = Schema.Struct({
				delivery: Schema.NullOr(
					Schema.Struct({
						delivery_number: Schema.String,
						consignee_name: Schema.String,
						address: Schema.String,
						cargo_summary: Schema.NullOr(Schema.String),
						ordered_qty: Schema.String,
						delivered_qty: Schema.NullOr(Schema.String),
						status: Schema.String,
						eta_minutes: Schema.NullOr(Schema.Number),
						vehicle: Schema.NullOr(Schema.String),
						pod: Schema.NullOr(Schema.Json)
					})
				)
			});

			const alpha = yield* anonymous.run(
				'track_delivery',
				{ token: ' TRK-SYN-ALPHA ' },
				TrackedDelivery
			);
			const bravo = yield* anonymous.run(
				'track_delivery',
				{ token: 'TRK-SYN-BRAVO' },
				TrackedDelivery
			);
			expect(alpha.delivery).toMatchObject({
				delivery_number: expect.stringMatching(/^DEL-/),
				consignee_name: 'Alpha Stop Co',
				address: '1 Synthetic Quay',
				cargo_summary: null,
				ordered_qty: '1',
				delivered_qty: null,
				status: 'en_route',
				vehicle: 'SYN-TRK-01',
				pod: null
			});
			const alphaEta = alpha.delivery?.eta_minutes;
			const bravoEta = bravo.delivery?.eta_minutes;
			expect(alphaEta).toBeTypeOf('number');
			expect(bravoEta).toBeTypeOf('number');
			if (typeof alphaEta !== 'number' || typeof bravoEta !== 'number') {
				throw new Error('Expected numeric per-stop ETAs');
			}
			expect(alphaEta).toBeLessThan(bravoEta);

			for (const token of ['TRK-SYN-NONE', 'TRK-SYN', 'trk-syn-alpha', '%', ' ']) {
				expect(yield* anonymous.run('track_delivery', { token }, Answer), token).toEqual({
					delivery: null
				});
			}

			const freshAlpha = (yield* dispatcher.query.deliveries({
				name: 'row',
				where: { id: { eq: alphaStop.id } }
			})).rows[0];
			const proven = yield* dispatcher.update.deliveries([
				{
					target: { id: alphaStop.id, revision: Number(freshAlpha?.['revision']) },
					set: {
						status: 'delivered',
						recipient_name: 'A. Receiver',
						pod_signed: true,
						pod_location: { lat: 1.33, lng: 103.72 }
					}
				}
			]);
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
