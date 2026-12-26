import { Effect, Option, Schema } from 'effect';
import { fileURLToPath } from 'node:url';
import { expect, it } from '@effect/vitest';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { committed, JobResult, type TestOptions } from '@norbital-ai/fuselage-cli/test';
import { recordOf, workspace as acquireWorkspace } from './test-runtime.js';
import { teams } from './teams.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

const LinkRequestShape = Schema.Struct({
	path: Schema.optional(Schema.String),
	query: Schema.optional(Schema.Record(Schema.String, Schema.String))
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

const EtaCallOutput = Schema.Struct({
	updated_routes: Schema.Number,
	delay_alerts_created: Schema.Number,
	used_google_routes: Schema.Boolean
});

const FileImportOutput = Schema.Struct({
	applied: Schema.Boolean,
	findings: Schema.Array(
		Schema.Struct({
			field: Schema.optional(Schema.String),
			severity: Schema.String,
			message: Schema.String
		})
	)
});

const FuelDetailsShape = Schema.Struct({
	kind: Schema.Literal('fuel'),
	fuel_liters: Schema.optional(Schema.Number),
	km_per_liter: Schema.optional(Schema.NullOr(Schema.Number))
});

const SAMPLE_JPEG_A = new Uint8Array([
	0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
	0x00, 0x01, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43, 0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08,
	0xff, 0xd9
]);

it.effect(
	'enforces telemetry snapshots, geofence IDs, dispatch compliance, real SHA-256 POD dedupe, convergent vehicle_logs grounding/fuel math, Traccar/CSV syncs, and full RBAC boundaries',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({
				root,
				now: '2026-06-15T09:00:00.000Z',
				providers: [fakeHttpProvider],
				seed: { sys_team: teams }
			});
			const viewer = yield* t.as(t.member(['fleet_read']));
			const dispatcher = yield* t.as(
				t.member(['fleet_read', 'fleet_operations'], { teams: ['dispatch_test'] })
			);
			const configOnly = yield* t.as(t.member(['fleet_read', 'fleet_configuration']));
			const configAdmin = yield* t.as(
				t.member(['fleet_read', 'fleet_operations', 'fleet_configuration'])
			);

			expect(
				(yield* viewer.create
					.vehicles([
						{ registration_no: 'NOPE', vehicle_name: 'Denied', transponder_id: 'XP-NOPE' }
					])
					.pipe(Effect.flip))._tag
			).toBe('ActRefused');
			expect(
				(yield* viewer.run('refresh_route_eta', {}, EtaCallOutput).pipe(Effect.flip))._tag
			).toBe('ActRefused');
			expect((yield* viewer.run('check_fleet_health', {}, JobResult).pipe(Effect.flip))._tag).toBe(
				'ActRefused'
			);
			expect(
				(yield* dispatcher.create
					.drivers([{ employee_code: 'D-NO', full_name: 'Denied' }])
					.pipe(Effect.flip))._tag
			).toBe('ActRefused');
			expect(
				(yield* dispatcher.create
					.geofences([
						{
							code: 'DENIED-Z',
							name: 'Denied Zone',
							zone_type: 'depot',
							shape: 'circle',
							center: { lat: 1.3, lng: 103.8 }
						}
					])
					.pipe(Effect.flip))._tag
			).toBe('ActRefused');
			expect(
				(yield* dispatcher.create
					.sys_integration([{ integration: 'gps_transponder', name: 'Denied', owner: null }])
					.pipe(Effect.flip))._tag
			).toBe('ActRefused');
			expect(
				(yield* configOnly.create
					.deliveries([
						{
							consignee_name: 'Denied Stop',
							address: '1 No Access Rd',
							location: { lat: 1.3, lng: 103.8 }
						}
					])
					.pipe(Effect.flip))._tag
			).toBe('ActRefused');

			expect(
				(yield* configAdmin.create
					.geofences([
						{
							code: 'SYN-BAD-POLY',
							name: 'Invalid Polygon',
							zone_type: 'job_site',
							shape: 'polygon',
							center: { lat: 1.3, lng: 103.8 },
							boundary: [
								{ lat: 1.3, lng: 103.8 },
								{ lat: 1.31, lng: 103.81 }
							]
						}
					])
					.pipe(Effect.flip))._tag
			).toBe('ActRefused');

			const setup = yield* configAdmin.transaction([
				configAdmin.create.drivers([
					{
						employee_code: 'SYN-DRV-01',
						full_name: 'Jordan Tan',
						license_class: 'class_4',
						license_expiry: PlainDate.make('2028-01-01'),
						phone: '+65 8000 1001'
					}
				]),
				configAdmin.create.geofences([
					{
						code: 'SYN-POLY-SLOW',
						name: 'Synthetic Slow Polygon Yard',
						zone_type: 'job_site',
						shape: 'polygon',
						radius_m: 100,
						boundary: [
							{ lat: 1.305, lng: 103.795 },
							{ lat: 1.305, lng: 103.805 },
							{ lat: 1.295, lng: 103.805 },
							{ lat: 1.295, lng: 103.795 }
						],
						speed_limit_kmh: '20.3',
						max_idle_minutes: 10,
						alert_on_enter: true,
						alert_on_exit: true,
						active: true
					}
				])
			]);
			const driverId = committed(setup).of('drivers').id;
			const slowZoneId = committed(setup).of('geofences').id;

			const vehCreate = yield* dispatcher.create.vehicles([
				{
					registration_no: 'SYN9001X',
					vehicle_name: 'Synthetic Lorry Alpha',
					vehicle_type: 'lorry',
					transponder_id: 'SYN-XPDR-001',
					driver_id: driverId,
					required_license_class: 'class_4',
					speed_limit_kmh: '70.0',
					odometer_km: '10000.0',
					fuel_pct: '80.0'
				}
			]);
			let vehRef = committed(vehCreate).of('vehicles');

			expect(
				(yield* configOnly.create
					.routes([
						{
							title: 'Denied Route',
							vehicle_id: vehRef.id,
							origin_name: 'A',
							origin_location: { lat: 1.32, lng: 103.7 },
							destination_name: 'B',
							destination_location: { lat: 1.32, lng: 103.9 },
							planned_departure: Instant.make('2026-06-15T08:50:00.000Z'),
							planned_arrival: Instant.make('2026-06-15T09:30:00.000Z')
						}
					])
					.pipe(Effect.flip))._tag
			).toBe('ActRefused');

			const rCreate = yield* dispatcher.create.routes([
				{
					title: 'Yard Run',
					vehicle_id: vehRef.id,
					origin_name: 'West Depot',
					origin_location: { lat: 1.32, lng: 103.7 },
					destination_name: 'East Hub',
					destination_location: { lat: 1.32, lng: 103.9 },
					planned_departure: Instant.make('2026-06-15T08:50:00.000Z'),
					planned_arrival: Instant.make('2026-06-15T09:30:00.000Z')
				}
			]);
			const routeStart = yield* dispatcher.update.routes([
				{ target: committed(rCreate).of('routes'), set: { status: 'en_route' } }
			]);
			const routeId = committed(routeStart).of('routes').id;

			const vFresh = (yield* dispatcher.query.vehicles({
				name: 'row',
				where: { id: { eq: vehRef.id } }
			})).rows[0];
			vehRef = { id: vehRef.id, revision: Number(vFresh?.['revision']) };

			vehRef = committed(
				yield* dispatcher.update.vehicles([
					{
						target: vehRef,
						set: {
							last_ping_at: Instant.make('2026-06-15T08:55:00.000Z'),
							last_location: { lat: 1.32, lng: 103.7 },
							current_speed_kmh: '58.0',
							heading_deg: '95.0',
							ignition_on: true,
							odometer_km: '10050.0',
							fuel_pct: '76.0'
						}
					}
				])
			).of('vehicles');
			yield* t.run_due();

			vehRef = committed(
				yield* dispatcher.update.vehicles([
					{
						target: vehRef,
						set: {
							last_ping_at: Instant.make('2026-06-15T08:59:00.000Z'),
							last_location: { lat: 1.3002, lng: 103.8001 },
							current_speed_kmh: '35.3',
							heading_deg: null,
							ignition_on: true,
							odometer_km: '10020.0',
							fuel_pct: null
						}
					}
				])
			).of('vehicles');
			yield* t.run_due();

			vehRef = committed(
				yield* dispatcher.update.vehicles([
					{
						target: vehRef,
						set: {
							last_ping_at: Instant.make('2026-06-15T09:00:00.000Z'),
							last_location: { lat: 1.32, lng: 103.85 },
							current_speed_kmh: '75.0',
							ignition_on: true,
							odometer_km: '10062.0'
						}
					}
				])
			).of('vehicles');
			yield* t.run_due();

			const fStale = yield* dispatcher.update.vehicles([
				{
					target: vehRef,
					set: {
						last_ping_at: Instant.make('2026-06-15T08:50:00.000Z'),
						last_location: { lat: 1.3001, lng: 103.8001 },
						current_speed_kmh: '18.0',
						ignition_on: true
					}
				}
			]);
			if (fStale.kind !== 'committed') throw new Error('Stale fix failed');
			const staleHit = fStale.records.find((r) => r.model === 'vehicles');
			if (staleHit) vehRef = { id: vehRef.id, revision: staleHit.revision };
			yield* t.run_due();

			vehRef = committed(
				yield* dispatcher.update.vehicles([
					{
						target: vehRef,
						set: {
							last_ping_at: Instant.make('2026-06-15T09:05:00.000Z'),
							last_location: { lat: 1.3, lng: 103.8 },
							current_speed_kmh: '0.0',
							ignition_on: true,
							odometer_km: '10063.0',
							fuel_pct: '76.0'
						}
					}
				])
			).of('vehicles');
			yield* t.run_due();

			yield* dispatcher.update.vehicles([
				{
					target: vehRef,
					set: {
						last_ping_at: Instant.make('2026-06-15T09:20:00.000Z'),
						last_location: { lat: 1.3, lng: 103.8 },
						current_speed_kmh: '0.0',
						ignition_on: true,
						odometer_km: '10063.0',
						fuel_pct: '56.0'
					}
				}
			]);
			yield* t.run_due();

			const telState = yield* Effect.all(
				{
					vehicles: dispatcher.query.vehicles({ name: 'row', where: { id: { eq: vehRef.id } } }),
					routes: dispatcher.query.routes({ name: 'row', where: { id: { eq: routeId } } }),
					fleet_alerts: dispatcher.query.fleet_alerts({
						name: 'row',
						where: { vehicle_id: { eq: vehRef.id } }
					})
				},
				{ concurrency: 'unbounded' }
			);

			const vehRow = telState.vehicles.rows[0];
			expect(vehRow?.['last_ping_at']).toBe('2026-06-15T09:20:00.000Z');
			expect(vehRow?.['heading_deg']).toBe('95.0');
			expect(vehRow?.['odometer_km']).toBe('10063.0');
			expect(vehRow?.['status']).toBe('idle');
			expect(vehRow?.['idle_since']).toBe('2026-06-15T09:05:00.000Z');
			expect(vehRow?.['active_geofences']).toEqual([slowZoneId]);

			const routeRow = telState.routes.rows[0];
			expect(
				Array.isArray(routeRow?.['track']) ? routeRow['track'].length : 0
			).toBeGreaterThanOrEqual(3);
			expect(routeRow?.['actual_distance_km']).toBe('63.00');
			expect(routeRow?.['max_speed_recorded_kmh']).toBe('75.0');
			expect(routeRow?.['idle_minutes']).toBe(15);

			const overspeedAlerts = telState.fleet_alerts.rows.filter(
				(a) => a['alert_type'] === 'overspeed'
			);
			expect(overspeedAlerts).toHaveLength(1);
			expect(overspeedAlerts[0]?.['occurrence_count']).toBe(2);
			expect(overspeedAlerts[0]?.['measured_speed_kmh']).toBe('75.0');
			expect(overspeedAlerts[0]?.['severity']).toBe('critical');
			expect(telState.fleet_alerts.rows.some((a) => a['alert_type'] === 'excessive_idle')).toBe(
				true
			);
			expect(telState.fleet_alerts.rows.some((a) => a['alert_type'] === 'fuel_anomaly')).toBe(true);
			expect(
				telState.fleet_alerts.rows.filter((a) => a['alert_type'] === 'geofence_exit')
			).toHaveLength(1);

			const targetAlert = overspeedAlerts[0];
			if (targetAlert === undefined) throw new Error('Expected overspeed alert');
			const resolvedRef = committed(
				yield* dispatcher.update.fleet_alerts([
					{
						target: { id: targetAlert.id, revision: targetAlert.revision },
						set: { status: 'resolved' }
					}
				])
			).of('fleet_alerts');
			expect(
				(yield* dispatcher.update
					.fleet_alerts([{ target: resolvedRef, set: { severity: 'info' } }])
					.pipe(Effect.flip))._tag
			).toBe('ActRefused');
			expect(
				(yield* dispatcher.update.fleet_alerts([
					{ target: resolvedRef, set: { resolution_notes: 'Coached driver.' } }
				])).kind
			).toBe('committed');

			const compSetup = yield* configAdmin.transaction([
				configAdmin.create.drivers([
					{
						employee_code: 'DRV-OK',
						full_name: 'Valid Crane Driver',
						license_class: 'crane',
						license_expiry: PlainDate.make('2028-01-01'),
						status: 'active'
					},
					{
						employee_code: 'DRV-LOW',
						full_name: 'Class 3 Only Driver',
						license_class: 'class_3',
						license_expiry: PlainDate.make('2028-01-01'),
						status: 'active'
					},
					{
						employee_code: 'DRV-EXP',
						full_name: 'Expired License Driver',
						license_class: 'crane',
						license_expiry: PlainDate.make('2026-01-01'),
						status: 'active'
					}
				]),
				configAdmin.create.vehicles([
					{
						registration_no: 'SYN-CRANE-1',
						vehicle_name: 'Compliant Crane',
						vehicle_type: 'crane_truck',
						transponder_id: 'XP-C1',
						required_license_class: 'crane',
						insurance_expiry: PlainDate.make('2027-01-01'),
						road_tax_expiry: PlainDate.make('2027-01-01'),
						inspection_expiry: PlainDate.make('2027-01-01'),
						odometer_km: '5000.0'
					},
					{
						registration_no: 'SYN-MAINT-1',
						vehicle_name: 'Grounded Truck',
						vehicle_type: 'lorry',
						transponder_id: 'XP-M1',
						status: 'maintenance',
						required_license_class: 'class_3'
					},
					{
						registration_no: 'SYN-EXP-1',
						vehicle_name: 'Expired Insurance Van',
						vehicle_type: 'van',
						transponder_id: 'XP-E1',
						required_license_class: 'class_3',
						insurance_expiry: PlainDate.make('2026-05-01')
					}
				])
			]);
			if (compSetup.kind !== 'committed') throw new Error('Compliance setup failed');
			const drvOk = recordOf(compSetup.records, 'drivers', 0).id;
			const drvLow = recordOf(compSetup.records, 'drivers', 1).id;
			const drvExp = recordOf(compSetup.records, 'drivers', 2).id;
			const vehOk = recordOf(compSetup.records, 'vehicles', 0);
			const vehMaint = recordOf(compSetup.records, 'vehicles', 1);
			const vehExp = recordOf(compSetup.records, 'vehicles', 2);

			const rPlanned = yield* configAdmin.create.routes([
				{
					title: 'Crane Dispatch',
					vehicle_id: vehOk.id,
					driver_id: drvLow,
					origin_name: 'Yard',
					origin_location: { lat: 1.32, lng: 103.64 },
					destination_name: 'Site',
					destination_location: { lat: 1.28, lng: 103.86 },
					planned_departure: Instant.make('2026-06-15T09:00:00.000Z'),
					planned_arrival: Instant.make('2026-06-15T10:00:00.000Z')
				},
				{
					title: 'Maint Vehicle Dispatch',
					vehicle_id: vehMaint.id,
					driver_id: drvLow,
					origin_name: 'Yard',
					origin_location: { lat: 1.32, lng: 103.64 },
					destination_name: 'Site',
					destination_location: { lat: 1.28, lng: 103.86 },
					planned_departure: Instant.make('2026-06-15T09:00:00.000Z'),
					planned_arrival: Instant.make('2026-06-15T10:00:00.000Z')
				},
				{
					title: 'Expired Ins Dispatch',
					vehicle_id: vehExp.id,
					driver_id: drvLow,
					origin_name: 'Yard',
					origin_location: { lat: 1.32, lng: 103.64 },
					destination_name: 'Site',
					destination_location: { lat: 1.28, lng: 103.86 },
					planned_departure: Instant.make('2026-06-15T09:00:00.000Z'),
					planned_arrival: Instant.make('2026-06-15T10:00:00.000Z')
				}
			]);
			if (rPlanned.kind !== 'committed') throw new Error('Planned routes failed');
			const rCrane = recordOf(rPlanned.records, 'routes', 0);
			const rMaint = recordOf(rPlanned.records, 'routes', 1);
			const rExp = recordOf(rPlanned.records, 'routes', 2);

			expect(
				(yield* configAdmin.update
					.routes([{ target: rCrane, set: { status: 'dispatched' } }])
					.pipe(Effect.flip))._tag
			).toBe('ActRefused');
			expect(
				(yield* configAdmin.update
					.routes([{ target: rMaint, set: { status: 'dispatched' } }])
					.pipe(Effect.flip))._tag
			).toBe('ActRefused');
			expect(
				(yield* configAdmin.update
					.routes([{ target: rExp, set: { status: 'dispatched' } }])
					.pipe(Effect.flip))._tag
			).toBe('ActRefused');
			expect(
				(yield* configAdmin.update
					.routes([{ target: rCrane, set: { driver_id: drvExp, status: 'dispatched' } }])
					.pipe(Effect.flip))._tag
			).toBe('ActRefused');

			const rEnRoute = committed(
				yield* configAdmin.update.routes([
					{ target: rCrane, set: { driver_id: drvOk, status: 'en_route' } }
				])
			).of('routes');
			const rDone = committed(
				yield* configAdmin.update.routes([
					{ target: rEnRoute, set: { status: 'completed', end_odometer_km: '5028.5' } }
				])
			).of('routes');

			const afterComp = yield* Effect.all(
				{
					routes: configAdmin.query.routes({ name: 'row', where: { id: { eq: rDone.id } } }),
					vehicles: configAdmin.query.vehicles({ name: 'row', where: { id: { eq: vehOk.id } } })
				},
				{ concurrency: 'unbounded' }
			);
			expect(afterComp.routes.rows[0]?.['actual_distance_km']).toBe('28.50');
			expect(afterComp.vehicles.rows[0]?.['status']).toBe('available');
			expect(
				(yield* configAdmin.update
					.routes([{ target: rDone, set: { title: 'Tampered' } }])
					.pipe(Effect.flip))._tag
			).toBe('ActRefused');

			const podVeh = committed(
				yield* dispatcher.create.vehicles([
					{
						registration_no: 'SYN-POD-01',
						vehicle_name: 'POD Delivery Van',
						vehicle_type: 'van',
						transponder_id: 'XP-POD-1'
					}
				])
			).of('vehicles');
			const podRoute = committed(
				yield* dispatcher.create.routes([
					{
						title: 'POD Multi-Stop Route',
						vehicle_id: podVeh.id,
						origin_name: 'Depot',
						origin_location: { lat: 1.32, lng: 103.64 },
						destination_name: 'Marina South',
						destination_location: { lat: 1.2756, lng: 103.8618 },
						planned_departure: Instant.make('2026-06-15T08:00:00.000Z'),
						planned_arrival: Instant.make('2026-06-15T10:00:00.000Z')
					}
				])
			).of('routes');

			const dels = yield* dispatcher.create.deliveries([
				{
					route_id: podRoute.id,
					stop_sequence: 1,
					consignee_name: 'Verified Stop Co',
					address: '10 Marina Rd',
					location: { lat: 1.2756, lng: 103.8618 },
					ordered_qty: '5.00',
					tracking_token: 'TRK-SYN-POD1'
				},
				{
					route_id: podRoute.id,
					stop_sequence: 2,
					consignee_name: 'Offsite Stop Co',
					address: '20 Marina Rd',
					location: { lat: 1.2756, lng: 103.8618 },
					ordered_qty: '3.00'
				},
				{
					route_id: podRoute.id,
					stop_sequence: 3,
					consignee_name: 'Dup Photo Stop Co',
					address: '30 Marina Rd',
					location: { lat: 1.2756, lng: 103.8618 },
					ordered_qty: '2.00'
				}
			]);
			if (dels.kind !== 'committed') throw new Error('Deliveries failed');
			const d1 = recordOf(dels.records, 'deliveries', 0);
			const d2 = recordOf(dels.records, 'deliveries', 1);
			const d3 = recordOf(dels.records, 'deliveries', 2);

			const photoUp1 = yield* dispatcher.upload('deliveries.pod_photos', {
				name: 'pod-real-1.jpg',
				mime: 'image/jpeg',
				bytes: SAMPLE_JPEG_A
			});
			if (photoUp1.kind !== 'committed') throw new Error('Photo 1 upload failed');

			const d1Done = committed(
				yield* dispatcher.update.deliveries([
					{
						target: d1,
						set: {
							status: 'delivered',
							delivered_qty: '5.00',
							recipient_name: 'Rina Tan',
							pod_signed: true,
							pod_location: { lat: 1.2757, lng: 103.8618 },
							pod_photos: [photoUp1.output]
						}
					}
				])
			).of('deliveries');
			yield* t.run_due();

			const d1AfterHash = (yield* dispatcher.query.deliveries({
				name: 'row',
				where: { id: { eq: d1Done.id } }
			})).rows[0];
			expect(String(d1AfterHash?.['pod_photo_sha256'])).toMatch(/^[0-9a-f]{64}$/);
			expect(d1AfterHash?.['pod_verification_status']).toBe('verified');
			const d1LatestRef = { id: d1Done.id, revision: Number(d1AfterHash?.['revision']) };

			expect(
				(yield* dispatcher.update
					.deliveries([{ target: d1LatestRef, set: { recipient_name: 'Forged' } }])
					.pipe(Effect.flip))._tag
			).toBe('ActRefused');
			expect(
				(yield* dispatcher.update
					.deliveries([{ target: d1LatestRef, set: { pod_photo_sha256: 'tampered-hash' } }])
					.pipe(Effect.flip))._tag
			).toBe('ActRefused');

			yield* dispatcher.update.deliveries([
				{
					target: d2,
					set: {
						status: 'delivered',
						delivered_qty: '3.00',
						recipient_name: 'Sam Koh',
						pod_signed: true,
						pod_location: { lat: 1.32, lng: 103.8618 }
					}
				}
			]);

			const photoUp2 = yield* dispatcher.upload('deliveries.pod_photos', {
				name: 'pod-reused.jpg',
				mime: 'image/jpeg',
				bytes: SAMPLE_JPEG_A
			});
			if (photoUp2.kind !== 'committed') throw new Error('Photo 2 upload failed');
			yield* dispatcher.update.deliveries([
				{
					target: d3,
					set: {
						status: 'delivered',
						delivered_qty: '2.00',
						recipient_name: 'Lee Wei',
						pod_signed: true,
						pod_location: { lat: 1.2756, lng: 103.8618 },
						pod_photos: [photoUp2.output]
					}
				}
			]);
			yield* t.run_due();

			const podCheck = yield* Effect.all(
				{
					deliveries: dispatcher.query.deliveries({
						name: 'row',
						where: { route_id: { eq: podRoute.id } },
						order_by: { stop_sequence: 'asc' }
					}),
					fleet_alerts: dispatcher.query.fleet_alerts({
						name: 'row',
						where: { alert_type: { eq: 'delivery_exception' } }
					})
				},
				{ concurrency: 'unbounded' }
			);
			expect(podCheck.deliveries.rows[0]?.['pod_verification_status']).toBe('verified');
			expect(podCheck.deliveries.rows[1]?.['pod_verification_status']).toBe('off_site');
			expect(podCheck.deliveries.rows[1]?.['tracking_token']).toMatch(/^TRK-/);
			expect(podCheck.deliveries.rows[2]?.['pod_verification_status']).toBe('duplicate_photo');
			expect(podCheck.deliveries.rows[2]?.['pod_photo_sha256']).toBe(
				podCheck.deliveries.rows[0]?.['pod_photo_sha256']
			);
			expect(podCheck.fleet_alerts.rows.filter((a) => a['delivery_id'] === d3.id)).toHaveLength(1);

			const infra = yield* configAdmin.transaction([
				configAdmin.create.sys_integration([
					{ integration: 'gps_transponder', name: 'Traccar Gateway', owner: null },
					{ integration: 'google_routes', name: 'Google Routes', owner: null }
				]),
				configAdmin.create.drivers([
					{
						employee_code: 'SYN-D10',
						full_name: 'Priya Menon',
						license_class: 'class_4',
						license_expiry: PlainDate.make('2026-06-25')
					}
				]),
				configAdmin.create.vehicles([
					{
						registration_no: 'SYN9020A',
						vehicle_name: 'Lorry 20A',
						transponder_id: 'SYN-XPDR-020',
						speed_limit_kmh: '70.0',
						tank_capacity_l: '100.0',
						odometer_km: '20000.0',
						service_interval_km: 15000,
						next_service_km: '20300.0',
						insurance_expiry: PlainDate.make('2026-06-20')
					}
				])
			]);
			if (infra.kind !== 'committed') throw new Error('Infra failed');
			const gpsConnId = recordOf(infra.records, 'sys_integration', 0).id;
			const googleConnId = recordOf(infra.records, 'sys_integration', 1).id;
			const drvId = committed(infra).of('drivers').id;
			const vehA = committed(infra).of('vehicles');

			const morningRoute = committed(
				yield* dispatcher.create.routes([
					{
						title: 'Morning Delivery',
						vehicle_id: vehA.id,
						driver_id: drvId,
						origin_name: 'West Yard',
						origin_location: { lat: 1.32, lng: 103.65 },
						destination_name: 'East Hub',
						destination_location: { lat: 1.37, lng: 103.99 },
						planned_departure: Instant.make('2026-06-15T08:00:00.000Z'),
						planned_arrival: Instant.make('2026-06-15T09:30:00.000Z')
					}
				])
			).of('routes');

			expect(
				(yield* dispatcher.create
					.vehicle_logs([
						{
							kind: 'fuel',
							vehicle_id: vehA.id,
							occurred_at: Instant.make('2026-06-14T10:00:00.000Z'),
							summary: 'Mismatched details',
							details: { kind: 'inspection', inspection_result: 'pass' }
						}
					])
					.pipe(Effect.flip))._tag
			).toBe('ActRefused');

			const fuelBase = committed(
				yield* dispatcher.create.vehicle_logs([
					{
						kind: 'fuel',
						vehicle_id: vehA.id,
						occurred_at: Instant.make('2026-06-14T10:00:00.000Z'),
						odometer_km: '20000.0',
						summary: 'Baseline fill',
						cost: '150.00',
						details: { kind: 'fuel', fuel_liters: 60 }
					}
				])
			).of('vehicle_logs');

			const batchCreate = yield* dispatcher.create.vehicle_logs([
				{
					kind: 'fuel',
					vehicle_id: vehA.id,
					occurred_at: Instant.make('2026-06-15T08:30:00.000Z'),
					odometer_km: '20600.0',
					summary: 'Suspicious overfill',
					cost: '280.00',
					details: { kind: 'fuel', fuel_liters: 120, station_name: 'Tuas Station' }
				},
				{
					kind: 'incident',
					vehicle_id: vehA.id,
					occurred_at: Instant.make('2026-06-15T08:45:00.000Z'),
					summary: 'Traffic camera summons',
					cost: '150.00',
					details: { kind: 'incident', incident_type: 'traffic_summons', reference_no: 'TP-9001' }
				},
				{
					kind: 'inspection',
					vehicle_id: vehA.id,
					driver_id: drvId,
					occurred_at: Instant.make('2026-06-15T08:50:00.000Z'),
					summary: 'Brake air leak',
					details: {
						kind: 'inspection',
						inspection_result: 'critical_defect',
						brakes_ok: false,
						defect_notes: 'Air line hiss'
					}
				}
			]);
			if (batchCreate.kind !== 'committed') throw new Error('Batch create failed');
			const fuelSecondRef = recordOf(batchCreate.records, 'vehicle_logs', 0);
			const dvirRef = recordOf(batchCreate.records, 'vehicle_logs', 2);
			yield* t.run_due();

			const afterBatch = (yield* dispatcher.query.vehicles({
				name: 'row',
				where: { id: { eq: vehA.id } }
			})).rows[0];
			expect(afterBatch?.['status']).toBe('maintenance');
			expect(afterBatch?.['odometer_km']).toBe('20600.0');

			yield* dispatcher.update.vehicle_logs([{ target: dvirRef, set: { status: 'waived' } }]);
			yield* t.run_due();
			expect(
				(yield* dispatcher.query.vehicles({
					name: 'row',
					where: { id: { eq: vehA.id } }
				})).rows[0]?.['status']
			).toBe('available');

			const woWaiveRef = committed(
				yield* dispatcher.create.vehicle_logs([
					{
						kind: 'maintenance',
						vehicle_id: vehA.id,
						occurred_at: Instant.make('2026-06-15T08:51:00.000Z'),
						summary: 'False alarm work order',
						details: { kind: 'maintenance', service_type: 'corrective' }
					}
				])
			).of('vehicle_logs');
			const woInProg = committed(
				yield* dispatcher.update.vehicle_logs([
					{ target: woWaiveRef, set: { status: 'in_progress' } }
				])
			).of('vehicle_logs');
			yield* t.run_due();
			expect(
				(yield* dispatcher.query.vehicles({
					name: 'row',
					where: { id: { eq: vehA.id } }
				})).rows[0]?.['status']
			).toBe('maintenance');

			yield* dispatcher.update.vehicle_logs([{ target: woInProg, set: { status: 'waived' } }]);
			yield* t.run_due();
			expect(
				(yield* dispatcher.query.vehicles({
					name: 'row',
					where: { id: { eq: vehA.id } }
				})).rows[0]?.['status']
			).toBe('available');

			const delBlocker = committed(
				yield* dispatcher.create.vehicle_logs([
					{
						kind: 'inspection',
						vehicle_id: vehA.id,
						occurred_at: Instant.make('2026-06-15T08:52:00.000Z'),
						summary: 'Duplicate entry defect',
						details: { kind: 'inspection', inspection_result: 'critical_defect' }
					}
				])
			).of('vehicle_logs');
			yield* t.run_due();
			expect(
				(yield* dispatcher.query.vehicles({
					name: 'row',
					where: { id: { eq: vehA.id } }
				})).rows[0]?.['status']
			).toBe('maintenance');

			yield* dispatcher.delete.vehicle_logs([{ target: delBlocker }]);
			yield* t.run_due();
			expect(
				(yield* dispatcher.query.vehicles({
					name: 'row',
					where: { id: { eq: vehA.id } }
				})).rows[0]?.['status']
			).toBe('available');

			const woReal = committed(
				yield* dispatcher.create.vehicle_logs([
					{
						kind: 'maintenance',
						vehicle_id: vehA.id,
						occurred_at: Instant.make('2026-06-15T08:55:00.000Z'),
						odometer_km: '20600.0',
						summary: '15k service',
						cost: '620.00',
						details: {
							kind: 'maintenance',
							service_type: 'preventive',
							vendor_name: 'Central Workshop'
						}
					}
				])
			).of('vehicle_logs');
			yield* dispatcher.update.vehicle_logs([{ target: woReal, set: { status: 'completed' } }]);
			yield* t.run_due();

			const backfillFuel = committed(
				yield* dispatcher.create.vehicle_logs([
					{
						kind: 'fuel',
						vehicle_id: vehA.id,
						occurred_at: Instant.make('2026-06-15T02:00:00.000Z'),
						odometer_km: '20300.0',
						summary: 'Backfilled mid fill',
						details: { kind: 'fuel', fuel_liters: 50 }
					}
				])
			).of('vehicle_logs');
			yield* t.run_due();

			const fuelAfterBackfill = (yield* dispatcher.query.vehicle_logs({
				name: 'row',
				where: { id: { in: [fuelBase.id, backfillFuel.id, fuelSecondRef.id] } },
				order_by: { occurred_at: 'asc' }
			})).rows.map((r) =>
				Option.getOrNull(Schema.decodeUnknownOption(FuelDetailsShape)(r['details']))
			);
			expect(fuelAfterBackfill.map((d) => d?.km_per_liter ?? null)).toEqual([null, 6, 2.5]);

			const freshBackfill = (yield* dispatcher.query.vehicle_logs({
				name: 'row',
				where: { id: { eq: backfillFuel.id } }
			})).rows[0];
			yield* dispatcher.delete.vehicle_logs([
				{ target: { id: backfillFuel.id, revision: Number(freshBackfill?.['revision']) } }
			]);
			yield* t.run_due();

			const fuelAfterDelete = (yield* dispatcher.query.vehicle_logs({
				name: 'row',
				where: { id: { eq: fuelSecondRef.id } }
			})).rows[0];
			expect(
				Option.getOrNull(Schema.decodeUnknownOption(FuelDetailsShape)(fuelAfterDelete?.['details']))
					?.km_per_liter
			).toBe(5);

			const logsAndVeh = yield* Effect.all(
				{
					vehicles: dispatcher.query.vehicles({ name: 'row', where: { id: { eq: vehA.id } } }),
					vehicle_logs: dispatcher.query.vehicle_logs({
						name: 'row',
						where: { vehicle_id: { eq: vehA.id }, kind: { eq: 'incident' } }
					}),
					fleet_alerts: dispatcher.query.fleet_alerts({
						name: 'row',
						where: { vehicle_id: { eq: vehA.id } }
					})
				},
				{ concurrency: 'unbounded' }
			);
			expect(logsAndVeh.vehicles.rows[0]?.['next_service_km']).toBe('35600.0');
			expect(logsAndVeh.vehicle_logs.rows[0]?.['driver_id']).toBe(drvId);
			expect(logsAndVeh.vehicle_logs.rows[0]?.['route_id']).toBe(morningRoute.id);
			expect(logsAndVeh.fleet_alerts.rows.map((a) => a['alert_type'])).toEqual(
				expect.arrayContaining(['fuel_anomaly', 'safety_defect'])
			);

			let pollPhase: 'test' | 'populated' | 'stationary' | 'quiet' = 'test';
			const observedSince: Array<string | undefined> = [];
			t.fakes.links.answer = (instance, rawReq) => {
				const parsed = Option.getOrNull(Schema.decodeUnknownOption(LinkRequestShape)(rawReq));
				if (instance === gpsConnId) {
					if (pollPhase !== 'test') observedSince.push(parsed?.query?.['since']);
					if (pollPhase === 'populated') {
						return Effect.succeed({
							status: 200,
							body: [
								{
									protocol: 'teltonika',
									uniqueId: 'SYN-XPDR-020',
									fixTime: '2026-06-15T08:56:00.000Z',
									latitude: 1.325,
									longitude: 103.66,
									speed: 27,
									attributes: { ignition: true, totalDistance: 20612000 }
								}
							]
						});
					}
					if (pollPhase === 'stationary') {
						return Effect.succeed({
							status: 200,
							body: [
								{
									protocol: 'teltonika',
									uniqueId: 'SYN-XPDR-020',
									fixTime: '2026-06-15T08:57:00.000Z',
									latitude: 1.32501,
									longitude: 103.66001,
									speed: 27,
									attributes: { ignition: true, totalDistance: 20612000 }
								}
							]
						});
					}
					return Effect.succeed({ status: 200, body: [] });
				}
				if (instance === googleConnId) {
					return Effect.succeed({
						status: 200,
						body: [
							{ originIndex: 0, destinationIndex: 0, condition: 'ROUTE_EXISTS', duration: '2520s' }
						]
					});
				}
				return Effect.die(new Error(`Unexpected link call: ${instance}`));
			};

			yield* t.integrations.pair(gpsConnId, { api_key: 'syn-key', webhook_secret: 'syn-secret' });
			yield* t.integrations.pair(googleConnId, { api_key: 'syn-gkey' });

			pollPhase = 'populated';
			const readRes = yield* t.syncs.read('vehicles.sync.transponder', { instance: gpsConnId });
			expect(readRes.pages).toBeGreaterThanOrEqual(1);
			yield* t.run_due();

			const afterPopulated = (yield* viewer.query.vehicles({
				name: 'row',
				where: { id: { eq: vehA.id } }
			})).rows[0];
			expect(afterPopulated?.['last_ping_at']).toBe('2026-06-15T08:56:00.000Z');
			expect(afterPopulated?.['odometer_km']).toBe('20612.0');

			pollPhase = 'stationary';
			yield* t.syncs.read('vehicles.sync.transponder', { instance: gpsConnId });
			yield* t.run_due();

			const afterStationary = (yield* viewer.query.vehicles({
				name: 'row',
				where: { id: { eq: vehA.id } }
			})).rows[0];
			expect(afterStationary?.['revision']).toBe(afterPopulated?.['revision']);
			expect(afterStationary?.['last_ping_at']).toBe('2026-06-15T08:56:00.000Z');

			pollPhase = 'quiet';
			yield* t.syncs.read('vehicles.sync.transponder', { instance: gpsConnId });
			expect(observedSince).toEqual([
				undefined,
				'2026-06-15T08:56:00.000Z',
				'2026-06-15T08:57:00.000Z'
			]);

			const badCsvUp = yield* dispatcher.upload('vehicles.$import.gps_csv', {
				name: 'bad-gps.csv',
				mime: 'text/csv',
				bytes: new TextEncoder().encode(
					'transponder_id,recorded_at,lat,lng,speed_kmh,fuel_pct\nSYN-XPDR-020,2026-06-15T08:58:00.000Z,1.33,103.67,55,150'
				)
			});
			if (badCsvUp.kind !== 'committed') throw new Error('Bad CSV upload failed');
			const badImp = yield* dispatcher.sync_control('vehicles', 'gps_csv', {
				mode: 'import',
				file: badCsvUp.output.id
			});
			if (badImp.kind !== 'committed') throw new Error('Bad CSV enqueue failed');
			yield* t.run_due();
			const badRun = yield* t.db.rows(Schema.Struct({ output: FileImportOutput }), {
				text: 'SELECT output FROM sys_run WHERE id = $1',
				params: [badImp.output.id]
			});
			expect(badRun[0]?.output.applied).toBe(false);
			expect(badRun[0]?.output.findings[0]?.field).toBe('fuel_pct');

			const goodCsvUp = yield* dispatcher.upload('vehicles.$import.gps_csv', {
				name: 'good-gps.csv',
				mime: 'text/csv',
				bytes: new TextEncoder().encode(
					'transponder_id,recorded_at,lat,lng,speed_kmh,fuel_pct\nSYN-XPDR-020,2026-06-15T08:58:00.000Z,1.33,103.67,55,70'
				)
			});
			if (goodCsvUp.kind !== 'committed') throw new Error('Good CSV upload failed');
			yield* dispatcher.sync_control('vehicles', 'gps_csv', {
				mode: 'import',
				file: goodCsvUp.output.id
			});
			yield* t.run_due();
			const afterCsv = (yield* viewer.query.vehicles({
				name: 'row',
				where: { id: { eq: vehA.id } }
			})).rows[0];
			expect(afterCsv?.['last_ping_at']).toBe('2026-06-15T08:58:00.000Z');
			expect(afterCsv?.['fuel_pct']).toBe('70.0');

			expect(
				(yield* viewer
					.sync_control('vehicles', 'gps_csv', { mode: 'import', file: goodCsvUp.output.id })
					.pipe(Effect.flip))._tag
			).toBe('ActRefused');

			const healthJob = yield* dispatcher.run('check_fleet_health', {}, JobResult);
			expect(healthJob.kind).toBe('committed');
			yield* t.run_due();
			const complianceAlerts = (yield* viewer.query.fleet_alerts({
				name: 'row',
				where: { alert_type: { eq: 'compliance_expiry' } }
			})).rows;
			expect(complianceAlerts.length).toBeGreaterThanOrEqual(2);
		}).pipe(Effect.scoped)
);
