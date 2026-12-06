import { Effect, Option, Schema } from 'effect';
import { fileURLToPath } from 'node:url';
import { expect, it } from '@effect/vitest';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { JobResult, type TestOptions } from '@norbital-ai/fuselage-cli/test';
import {
	appendCompressedTrackPoint,
	computeRouteDistanceKm,
	driverSatisfiesLicense,
	estimateEtaMinutes,
	haversineKm,
	isInsideZone,
	normalizeTransponderPayload,
	parseInstant,
	PlainTimeSchema,
	simplifyTrack,
	toDecimal
} from '../src/lib/geo.js';
import { computeDriverScorecard, computeTcoSummary } from '../src/lib/analytics.js';
import { buildPodReceiptHtml } from '../src/lib/pod-pdf.js';
import { recordOf, rowsOf, workspace as acquireWorkspace } from './test-runtime.js';
import sys_team from '../seed/public/sys_team.json' with { type: 'json' };

const LinkRequestShape = Schema.Struct({
	path: Schema.optional(Schema.String),
	query: Schema.optional(Schema.Record(Schema.String, Schema.String))
});

const root = fileURLToPath(new URL('..', import.meta.url));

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

it('computes geometry, polygon geofences, compressed tracks, Traccar normalization, license hierarchy, TCO/scorecards, and POD HTML', () => {
	const origin = { lat: 1.3206, lng: 103.6368 };
	const dest = { lat: 1.2756, lng: 103.8618 };
	const northDetour = { name: 'Midtown Stop', lat: 1.43, lng: 103.78 };

	const straight = haversineKm(origin, dest);
	expect(straight).toBeGreaterThan(24);
	expect(straight).toBeLessThan(27);

	// Circle & polygon geofence containment
	expect(
		isInsideZone({ lat: 1.321, lng: 103.637 }, { shape: 'circle', center: origin, radius_m: 200 })
	).toBe(true);
	const portPoly = [
		{ lat: 1.312, lng: 103.715 },
		{ lat: 1.312, lng: 103.725 },
		{ lat: 1.306, lng: 103.725 },
		{ lat: 1.306, lng: 103.715 }
	];
	expect(isInsideZone({ lat: 1.309, lng: 103.72 }, { shape: 'polygon', boundary: portPoly })).toBe(
		true
	);
	expect(isInsideZone({ lat: 1.32, lng: 103.72 }, { shape: 'polygon', boundary: portPoly })).toBe(
		false
	);
	expect(isInsideZone({ lat: 1.309, lng: 103.72 }, { shape: 'polygon', boundary: [] })).toBe(false);
	expect(() => toDecimal('not-a-number')).toThrow(RangeError);
	expect(() => toDecimal(Number.NaN)).toThrow(RangeError);

	// Compressed track thinning filters stationary noise and simplifies collinear points
	const t1 = appendCompressedTrackPoint([], {
		lat: 1.3206,
		lng: 103.6368,
		at: Instant.make('2026-06-15T08:00:00.000Z'),
		speed_kmh: 40
	});
	const t2 = appendCompressedTrackPoint(t1, {
		lat: 1.32065,
		lng: 103.63685,
		at: Instant.make('2026-06-15T08:00:30.000Z'),
		speed_kmh: 42
	});
	expect(t2).toHaveLength(1); // sub-80m jitter filtered
	const simplified = simplifyTrack(
		[
			{ lat: 1.3, lng: 103.7, at: Instant.make('2026-06-15T08:00:00.000Z'), speed_kmh: 50 },
			{ lat: 1.3, lng: 103.75, at: Instant.make('2026-06-15T08:05:00.000Z'), speed_kmh: 50 },
			{ lat: 1.3, lng: 103.8, at: Instant.make('2026-06-15T08:10:00.000Z'), speed_kmh: 50 }
		],
		35
	);
	expect(simplified).toHaveLength(2);

	const directRoadKm = Number(computeRouteDistanceKm(origin, dest));
	const detourRoadKm = Number(computeRouteDistanceKm(origin, dest, [northDetour]));
	expect(detourRoadKm).toBeGreaterThan(directRoadKm + 10);
	expect(estimateEtaMinutes(origin, dest, 60)).toBeGreaterThan(20);
	expect(estimateEtaMinutes(dest, dest, 0)).toBe(0);

	// License class hierarchy
	expect(driverSatisfiesLicense('class_5', 'class_4')).toBe(true);
	expect(driverSatisfiesLicense('class_3', 'class_4')).toBe(false);
	expect(driverSatisfiesLicense('class_5', 'crane')).toBe(false);
	expect(driverSatisfiesLicense('crane', 'crane')).toBe(true);
	expect(driverSatisfiesLicense('crane', 'class_4')).toBe(true);

	// Strict timestamp parser + Traccar knots/totalDistance & generic normalization
	expect(parseInstant('2026-06-15T08:05:00Z')).not.toBeNull();
	expect(parseInstant('2026-06-15 08:05:00')).toBeNull();
	expect(parseInstant('2026-02-30T00:00:00Z')).toBeNull();

	const traccarFixes = normalizeTransponderPayload(
		{
			position: {
				protocol: 'teltonika',
				latitude: 1.31,
				longitude: 103.75,
				speed: 30, // 30 knots = 55.6 km/h
				course: 120,
				fixTime: '2026-06-15T08:05:00Z',
				attributes: { ignition: true, totalDistance: 12345600, fuelLevel: 72 }
			},
			device: { uniqueId: 'SYN-TRACCAR-01' }
		},
		Instant.make('2026-06-15T08:00:00.000Z')
	);
	expect(traccarFixes).toHaveLength(1);
	expect(traccarFixes[0]).toMatchObject({
		transponder_id: 'SYN-TRACCAR-01',
		recorded_at: '2026-06-15T08:05:00.000Z',
		speed_kmh: '55.6',
		heading_deg: '120.0',
		ignition_on: true,
		odometer_km: '12345.6',
		fuel_pct: '72.0'
	});

	// TCO, scorecard, and POD receipt HTML helpers
	const tco = computeTcoSummary(
		[
			{ kind: 'fuel', cost: '200.00', details: { kind: 'fuel', km_per_liter: 6.5 } },
			{ kind: 'maintenance', cost: '800.00' },
			{ kind: 'incident', cost: '100.00' }
		],
		1100
	);
	expect(tco.totalAmount).toBe('1100.00');
	expect(tco.costPerKm).toBe('1.00');
	expect(tco.avgKmPerLiter).toBe('6.50');

	const score = computeDriverScorecard({
		routes: [{ status: 'completed', actual_distance_km: '120.00' }],
		alerts: [{ alert_type: 'overspeed', occurrence_count: 2 }],
		logs: [{ kind: 'incident', cost: '100.00' }]
	});
	expect(score.safetyScore).toBe(80);

	const html = buildPodReceiptHtml({
		delivery_number: 'DEL-2026-001',
		tracking_token: 'TRK-SYN-1',
		consignee_name: 'Test Consignee',
		address: '10 Yard Way',
		ordered_qty: '4.00',
		delivered_qty: '4.00',
		status: 'delivered',
		recipient_name: 'Alex Tan',
		pod_signed: true,
		pod_verification_status: 'verified'
	});
	expect(html).toContain('DEL-2026-001');
	expect(html).toContain('TRK-SYN-1');
});

it.effect(
	'updates live vehicle snapshots, compressed route tracks, polygon/circle geofences, deduplicated overspeed/idle/fuel-drop alerts, and unscheduled trips without raw ping tables',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({
				root,
				now: '2026-06-15T09:00:00.000Z'
			});
			const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));
			const configAdmin = yield* t.as(
				t.member(['fleet_read', 'fleet_operations', 'fleet_configuration'])
			);

			// Polygon with < 3 vertices is refused and persists 0 geofences
			const badPoly = yield* configAdmin
				.act({
					'geofences.create': [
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
					]
				})
				.pipe(Effect.flip);
			expect(badPoly._tag).toBe('ActRefused');

			const setup = yield* configAdmin.act({
				'drivers.create': [
					{
						employee_code: 'SYN-DRV-01',
						full_name: 'Jordan Tan',
						license_class: 'class_4',
						license_expiry: PlainDate.make('2028-01-01'),
						phone: '+65 8000 1001'
					}
				],
				'geofences.create': [
					{
						code: 'SYN-POLY-SLOW',
						name: 'Synthetic Slow Polygon Yard',
						zone_type: 'job_site',
						shape: 'polygon',
						center: { lat: 1.3, lng: 103.8 },
						radius_m: 100,
						boundary: [
							{ lat: 1.305, lng: 103.795 },
							{ lat: 1.305, lng: 103.805 },
							{ lat: 1.295, lng: 103.805 },
							{ lat: 1.295, lng: 103.795 }
						],
						// 35.3 - 20.3 === 15.0 exact BigDecimal -> 'critical'
						speed_limit_kmh: '20.3',
						max_idle_minutes: 10,
						alert_on_enter: true,
						alert_on_exit: true,
						active: true
					}
				]
			});
			if (setup.kind !== 'committed') throw new Error('Setup failed');
			const driverId = recordOf(setup.records, 'drivers').id;

			const vehCreate = yield* dispatcher.act({
				'vehicles.create': [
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
				]
			});
			if (vehCreate.kind !== 'committed') throw new Error('Vehicle create failed');
			let vehRef = recordOf(vehCreate.records, 'vehicles');

			// Start an active route so telemetry appends to compressed route.track
			const rCreate = yield* dispatcher.act({
				'routes.create': [
					{
						title: 'Yard Run',
						vehicle_id: vehRef.id,
						origin_name: 'West Depot',
						origin_location: { lat: 1.32, lng: 103.7 },
						destination_name: 'East Hub',
						destination_location: { lat: 1.32, lng: 103.9 },
						waypoints: [
							{
								name: 'Polygon Gate',
								lat: 1.3,
								lng: 103.8,
								eta: Schema.decodeUnknownSync(PlainTimeSchema)('08:58'),
								status: 'pending'
							}
						],
						planned_departure: Instant.make('2026-06-15T08:50:00.000Z'),
						planned_arrival: Instant.make('2026-06-15T09:30:00.000Z')
					}
				]
			});
			if (rCreate.kind !== 'committed') throw new Error('Route create failed');
			const routeStart = yield* dispatcher.act({
				'routes.update': [
					{ target: recordOf(rCreate.records, 'routes'), set: { status: 'en_route' } }
				]
			});
			if (routeStart.kind !== 'committed') throw new Error('Route start failed');
			const routeId = recordOf(routeStart.records, 'routes').id;

			// Refresh vehicle revision after route.update synced destination onto vehicle
			const vFresh = rowsOf(
				yield* dispatcher.query({
					vehicles: { where: { id: { eq: vehRef.id } }, fields: ['revision'] }
				}),
				'vehicles'
			)[0];
			vehRef = { id: vehRef.id, revision: Number(vFresh?.['revision']) };

			// Fix 1 (08:55): outside polygon, heading 95, fuel 76, odometer 10050
			const f1 = yield* dispatcher.act({
				'vehicles.update': [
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
				]
			});
			if (f1.kind !== 'committed') throw new Error('Fix 1 failed');
			vehRef = recordOf(f1.records, 'vehicles');
			yield* t.run_due();

			// Fix 2 (08:59): enters polygon at 35.3 km/h (limit 20.3 -> critical overspeed) with odometer dip 10020 (must stay 10050) & null heading/fuel (must preserve)
			const f2 = yield* dispatcher.act({
				'vehicles.update': [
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
				]
			});
			if (f2.kind !== 'committed') throw new Error('Fix 2 failed');
			vehRef = recordOf(f2.records, 'vehicles');
			yield* t.run_due();

			// Fix 3 (09:00): exits polygon at 75.0 km/h (limit 70.0) -> DEDUPLICATES onto existing open overspeed alert (occurrence_count=2, peak 75.0)
			const f3 = yield* dispatcher.act({
				'vehicles.update': [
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
				]
			});
			if (f3.kind !== 'committed') throw new Error('Fix 3 failed');
			vehRef = recordOf(f3.records, 'vehicles');
			yield* t.run_due();

			// Stale backfill fix (08:50 < 09:00): MUST NOT overwrite newer snapshot or raise geofence alerts (no-op)
			const fStale = yield* dispatcher.act({
				'vehicles.update': [
					{
						target: vehRef,
						set: {
							last_ping_at: Instant.make('2026-06-15T08:50:00.000Z'),
							last_location: { lat: 1.3001, lng: 103.8001 },
							current_speed_kmh: '18.0',
							ignition_on: true
						}
					}
				]
			});
			if (fStale.kind !== 'committed') throw new Error('Stale fix failed');
			// Elided no-op update leaves revision untouched (or advances if changed)
			const staleHit = fStale.records.find((r) => r.model === 'vehicles');
			if (staleHit) vehRef = { id: vehRef.id, revision: staleHit.revision };
			yield* t.run_due();

			// Fix 4 (09:05): idle inside polygon, then Fix 5 (09:20, 15 min idle > 10 min zone threshold) + sudden 20% parked fuel drop
			const f4 = yield* dispatcher.act({
				'vehicles.update': [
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
				]
			});
			if (f4.kind !== 'committed') throw new Error('Fix 4 failed');
			vehRef = recordOf(f4.records, 'vehicles');
			yield* t.run_due();

			const f5 = yield* dispatcher.act({
				'vehicles.update': [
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
				]
			});
			if (f5.kind !== 'committed') throw new Error('Fix 5 failed');
			yield* t.run_due();

			const state = yield* dispatcher.query({
				vehicles: {
					where: { id: { eq: vehRef.id } },
					fields: [
						'status',
						'heading_deg',
						'fuel_pct',
						'odometer_km',
						'last_ping_at',
						'idle_since',
						'active_geofences'
					]
				},
				routes: {
					where: { id: { eq: routeId } },
					fields: [
						'track',
						'actual_distance_km',
						'max_speed_recorded_kmh',
						'idle_minutes',
						'waypoints'
					]
				},
				fleet_alerts: {
					where: { vehicle_id: { eq: vehRef.id } },
					fields: [
						'revision',
						'alert_type',
						'severity',
						'occurrence_count',
						'measured_speed_kmh',
						'ended_at',
						'status',
						'resolved_at'
					]
				}
			});

			const vehRow = rowsOf(state, 'vehicles')[0];
			expect(vehRow?.['last_ping_at']).toBe('2026-06-15T09:20:00.000Z');
			expect(vehRow?.['heading_deg']).toBe('95.0');
			expect(vehRow?.['odometer_km']).toBe('10063.0');
			expect(vehRow?.['status']).toBe('idle');
			expect(vehRow?.['idle_since']).toBe('2026-06-15T09:05:00.000Z');
			expect(vehRow?.['active_geofences']).toEqual(['SYN-POLY-SLOW']);

			const routeRow = rowsOf(state, 'routes')[0];
			const trackVal = routeRow?.['track'];
			expect(Array.isArray(trackVal) ? trackVal.length : 0).toBeGreaterThanOrEqual(3);
			expect(routeRow?.['actual_distance_km']).toBe('63.00');
			expect(routeRow?.['max_speed_recorded_kmh']).toBe('75.0');
			expect(routeRow?.['idle_minutes']).toBe(15);

			const alerts = rowsOf(state, 'fleet_alerts');
			// Overspeed deduplicated into ONE alert with occurrence_count = 2 & peak 75.0 km/h
			const overspeedAlerts = alerts.filter((a) => a['alert_type'] === 'overspeed');
			expect(overspeedAlerts).toHaveLength(1);
			expect(overspeedAlerts[0]?.['occurrence_count']).toBe(2);
			expect(overspeedAlerts[0]?.['measured_speed_kmh']).toBe('75.0');
			expect(overspeedAlerts[0]?.['severity']).toBe('critical');

			// Excessive idle & parked fuel drop alerts fired
			expect(alerts.some((a) => a['alert_type'] === 'excessive_idle')).toBe(true);
			expect(alerts.some((a) => a['alert_type'] === 'fuel_anomaly')).toBe(true);
			expect(alerts.filter((a) => a['alert_type'] === 'geofence_exit')).toHaveLength(1);

			// Alert resolution lock check
			const targetAlert = overspeedAlerts[0];
			if (!targetAlert) throw new Error('Expected overspeed alert');
			const alertRef = recordOf(
				[
					{
						model: 'fleet_alerts',
						id: String(targetAlert['id']),
						revision: Number(targetAlert['revision'])
					}
				],
				'fleet_alerts'
			);
			const resolved = yield* dispatcher.act({
				'fleet_alerts.update': [{ target: alertRef, set: { status: 'resolved' } }]
			});
			if (resolved.kind !== 'committed') throw new Error('Resolve failed');
			const resolvedRef = recordOf(resolved.records, 'fleet_alerts');
			const lockedRefusal = yield* dispatcher
				.act({
					'fleet_alerts.update': [{ target: resolvedRef, set: { severity: 'info' } }]
				})
				.pipe(Effect.flip);
			expect(lockedRefusal._tag).toBe('ActRefused');
			const noteOk = yield* dispatcher.act({
				'fleet_alerts.update': [
					{ target: resolvedRef, set: { resolution_notes: 'Coached driver.' } }
				]
			});
			expect(noteOk.kind).toBe('committed');
		}).pipe(Effect.scoped)
);

it.effect(
	'enforces dispatch compliance guardrails (maintenance, expired vehicle docs, expired/mismatched driver license), vehicle destination sync, and closed route locks',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({
				root,
				now: '2026-06-15T09:00:00.000Z'
			});
			const configAdmin = yield* t.as(
				t.member(['fleet_read', 'fleet_operations', 'fleet_configuration'])
			);

			const setup = yield* configAdmin.act({
				'drivers.create': [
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
				],
				'vehicles.create': [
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
				]
			});
			if (setup.kind !== 'committed') throw new Error('Compliance setup failed');
			const drvOk = recordOf(setup.records, 'drivers', 0).id;
			const drvLow = recordOf(setup.records, 'drivers', 1).id;
			const drvExp = recordOf(setup.records, 'drivers', 2).id;
			const vehOk = recordOf(setup.records, 'vehicles', 0);
			const vehMaint = recordOf(setup.records, 'vehicles', 1);
			const vehExp = recordOf(setup.records, 'vehicles', 2);

			// Create planned routes for each case
			const rPlanned = yield* configAdmin.act({
				'routes.create': [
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
				]
			});
			if (rPlanned.kind !== 'committed') throw new Error('Planned routes failed');
			const rCrane = recordOf(rPlanned.records, 'routes', 0);
			const rMaint = recordOf(rPlanned.records, 'routes', 1);
			const rExp = recordOf(rPlanned.records, 'routes', 2);

			// 1. Wrong license class refused
			const mismatchRefused = yield* configAdmin
				.act({ 'routes.update': [{ target: rCrane, set: { status: 'dispatched' } }] })
				.pipe(Effect.flip);
			expect(mismatchRefused._tag).toBe('ActRefused');

			// 2. Maintenance vehicle refused
			const maintRefused = yield* configAdmin
				.act({ 'routes.update': [{ target: rMaint, set: { status: 'dispatched' } }] })
				.pipe(Effect.flip);
			expect(maintRefused._tag).toBe('ActRefused');

			// 3. Expired vehicle insurance refused
			const insRefused = yield* configAdmin
				.act({ 'routes.update': [{ target: rExp, set: { status: 'dispatched' } }] })
				.pipe(Effect.flip);
			expect(insRefused._tag).toBe('ActRefused');

			// 4. Expired driver license refused
			const drvExpRefused = yield* configAdmin
				.act({
					'routes.update': [{ target: rCrane, set: { driver_id: drvExp, status: 'dispatched' } }]
				})
				.pipe(Effect.flip);
			expect(drvExpRefused._tag).toBe('ActRefused');

			// 5. Valid crane driver succeeds, syncs destination, and completes with odometer delta
			const dispatched = yield* configAdmin.act({
				'routes.update': [{ target: rCrane, set: { driver_id: drvOk, status: 'en_route' } }]
			});
			if (dispatched.kind !== 'committed') throw new Error('Valid dispatch failed');
			const rEnRoute = recordOf(dispatched.records, 'routes');

			const completed = yield* configAdmin.act({
				'routes.update': [
					{
						target: rEnRoute,
						set: { status: 'completed', end_odometer_km: '5028.5' }
					}
				]
			});
			if (completed.kind !== 'committed') throw new Error('Complete failed');
			const rDone = recordOf(completed.records, 'routes');

			const after = yield* configAdmin.query({
				routes: {
					where: { id: { eq: rDone.id } },
					fields: ['actual_distance_km', 'start_odometer_km', 'end_odometer_km', 'eta_minutes']
				},
				vehicles: {
					where: { id: { eq: vehOk.id } },
					fields: ['status', 'destination_label']
				}
			});
			expect(rowsOf(after, 'routes')[0]?.['actual_distance_km']).toBe('28.50');
			expect(rowsOf(after, 'vehicles')[0]?.['status']).toBe('available');
			expect(rowsOf(after, 'vehicles')[0]?.['destination_label']).toBeNull();

			// Completed route lock refuses title edit
			const locked = yield* configAdmin
				.act({ 'routes.update': [{ target: rDone, set: { title: 'Tampered' } }] })
				.pipe(Effect.flip);
			expect(locked._tag).toBe('ActRefused');
		}).pipe(Effect.scoped)
);

it.effect(
	'verifies multi-stop deliveries & POD (on-site verified, off-site, unsigned, quantity mismatch, duplicate photo hash, delivered lock, alerts) and public tracking isolation',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({
				root,
				now: '2026-06-15T09:00:00.000Z'
			});
			const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));
			const publicVisitor = yield* t.as(t.member(['fleet_tracking']));

			const base = yield* dispatcher.act({
				'vehicles.create': [
					{
						registration_no: 'SYN-POD-01',
						vehicle_name: 'POD Delivery Van',
						vehicle_type: 'van',
						transponder_id: 'XP-POD-1'
					}
				]
			});
			if (base.kind !== 'committed') throw new Error('Base failed');
			const vehId = recordOf(base.records, 'vehicles').id;

			const routeRes = yield* dispatcher.act({
				'routes.create': [
					{
						title: 'POD Multi-Stop Route',
						vehicle_id: vehId,
						origin_name: 'Depot',
						origin_location: { lat: 1.32, lng: 103.64 },
						destination_name: 'Marina South',
						destination_location: { lat: 1.2756, lng: 103.8618 },
						planned_departure: Instant.make('2026-06-15T08:00:00.000Z'),
						planned_arrival: Instant.make('2026-06-15T10:00:00.000Z')
					}
				]
			});
			if (routeRes.kind !== 'committed') throw new Error('Route failed');
			const routeId = recordOf(routeRes.records, 'routes').id;

			const dels = yield* dispatcher.act({
				'deliveries.create': [
					{
						route_id: routeId,
						stop_sequence: 1,
						consignee_name: 'Verified Stop Co',
						consignee_phone: '+65 9999 0001',
						address: '10 Marina Rd',
						location: { lat: 1.2756, lng: 103.8618 },
						ordered_qty: '5.00',
						tracking_token: 'TRK-SYN-POD1'
					},
					{
						route_id: routeId,
						stop_sequence: 2,
						consignee_name: 'Offsite Stop Co',
						address: '20 Marina Rd',
						location: { lat: 1.2756, lng: 103.8618 },
						ordered_qty: '3.00'
					},
					{
						route_id: routeId,
						stop_sequence: 3,
						consignee_name: 'Dup Photo Stop Co',
						address: '30 Marina Rd',
						location: { lat: 1.2756, lng: 103.8618 },
						ordered_qty: '2.00'
					}
				]
			});
			if (dels.kind !== 'committed') throw new Error('Deliveries failed');
			const d1 = recordOf(dels.records, 'deliveries', 0);
			const d2 = recordOf(dels.records, 'deliveries', 1);
			const d3 = recordOf(dels.records, 'deliveries', 2);

			// 1. On-site signed POD -> verified + locked
			const pod1 = yield* dispatcher.act({
				'deliveries.update': [
					{
						target: d1,
						set: {
							status: 'delivered',
							delivered_qty: '5.00',
							recipient_name: 'Rina Tan',
							pod_signed: true,
							pod_location: { lat: 1.2757, lng: 103.8618 },
							pod_photo_sha256: 'hash-unique-001'
						}
					}
				]
			});
			if (pod1.kind !== 'committed') throw new Error('POD 1 failed');
			const d1Done = recordOf(pod1.records, 'deliveries');

			// Tampering with signed recipient after delivered is refused
			const tamperRefused = yield* dispatcher
				.act({ 'deliveries.update': [{ target: d1Done, set: { recipient_name: 'Forged' } }] })
				.pipe(Effect.flip);
			expect(tamperRefused._tag).toBe('ActRefused');

			// 2. Off-site POD (>300m away) -> flagged off_site + delivery_exception alert
			const pod2 = yield* dispatcher.act({
				'deliveries.update': [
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
				]
			});
			if (pod2.kind !== 'committed') throw new Error('POD 2 failed');

			// 3. Reusing same photo hash as d1 -> flagged duplicate_photo + delivery_exception alert
			const pod3 = yield* dispatcher.act({
				'deliveries.update': [
					{
						target: d3,
						set: {
							status: 'delivered',
							delivered_qty: '2.00',
							recipient_name: 'Lee Wei',
							pod_signed: true,
							pod_location: { lat: 1.2756, lng: 103.8618 },
							pod_photo_sha256: 'hash-unique-001'
						}
					}
				]
			});
			if (pod3.kind !== 'committed') throw new Error('POD 3 failed');
			yield* t.run_due();

			const podCheck = yield* dispatcher.query({
				deliveries: {
					order_by: { stop_sequence: 'asc' },
					fields: ['tracking_token', 'pod_verification_status', 'pod_distance_m']
				},
				fleet_alerts: {
					where: { alert_type: { eq: 'delivery_exception' } },
					fields: ['severity', 'delivery_id', 'summary']
				}
			});
			const dRows = rowsOf(podCheck, 'deliveries');
			expect(dRows[0]?.['pod_verification_status']).toBe('verified');
			expect(dRows[1]?.['pod_verification_status']).toBe('off_site');
			expect(dRows[1]?.['tracking_token']).toMatch(/^TRK-/);
			expect(dRows[2]?.['pod_verification_status']).toBe('duplicate_photo');
			expect(rowsOf(podCheck, 'fleet_alerts')).toHaveLength(2);

			// Public visitor (`fleet_tracking`) reads narrow `tracking` output cleanly, refused `default` output
			const pubRes = yield* publicVisitor.query({
				deliveries: {
					output: 'tracking',
					where: { tracking_token: { eq: 'TRK-SYN-POD1' } },
					fields: ['delivery_number', 'consignee_name', 'status', 'pod_verification_status']
				}
			});
			expect(rowsOf(pubRes, 'deliveries')).toHaveLength(1);
			expect(rowsOf(pubRes, 'deliveries')[0]?.['pod_verification_status']).toBe('verified');

			const pubDenied = yield* publicVisitor
				.query({
					deliveries: { fields: ['consignee_phone'] }
				})
				.pipe(Effect.flip);
			expect(pubDenied._tag).toBe('ReadFailed');
		}).pipe(Effect.scoped)
);

it.effect(
	'handles polymorphic vehicle_logs (DVIR grounding, maintenance completion, fuel km/L + anomalies, summons auto-attribution), Traccar sync, CSV import, compliance health check, ETA, and RBAC',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({
				root,
				now: '2026-06-15T09:00:00.000Z',
				providers: [fakeHttpProvider],
				seed: { sys_team }
			});
			const viewer = yield* t.as(t.member(['fleet_read']));
			const dispatcher = yield* t.as(
				t.member(['fleet_read', 'fleet_operations'], { teams: ['fleet_dispatchers'] })
			);
			const configAdmin = yield* t.as(
				t.member(['fleet_read', 'fleet_operations', 'fleet_configuration'])
			);

			// RBAC checks
			const viewerDenied = yield* viewer
				.act({
					'vehicles.create': [
						{ registration_no: 'NOPE', vehicle_name: 'Denied', transponder_id: 'XP-NOPE' }
					]
				})
				.pipe(Effect.flip);
			expect(viewerDenied._tag).toBe('ActRefused');
			const viewerEtaDenied = yield* viewer
				.run('refresh_route_eta', {}, EtaCallOutput)
				.pipe(Effect.flip);
			expect(viewerEtaDenied._tag).toBe('ActRefused');
			const dispatcherDriverDenied = yield* dispatcher
				.act({ 'drivers.create': [{ employee_code: 'D-NO', full_name: 'Denied' }] })
				.pipe(Effect.flip);
			expect(dispatcherDriverDenied._tag).toBe('ActRefused');

			// Setup drivers, vehicles, and integrations
			const infra = yield* configAdmin.act({
				'sys_integration.create': [
					{ integration: 'gps_transponder', name: 'Traccar Gateway', owner: null },
					{ integration: 'google_routes', name: 'Google Routes', owner: null }
				],
				'drivers.create': [
					{
						employee_code: 'SYN-D10',
						full_name: 'Priya Menon',
						license_class: 'class_4',
						license_expiry: PlainDate.make('2026-06-25') // within 30d -> compliance_expiry alert
					}
				],
				'vehicles.create': [
					{
						registration_no: 'SYN9020A',
						vehicle_name: 'Lorry 20A',
						transponder_id: 'SYN-XPDR-020',
						speed_limit_kmh: '70.0',
						tank_capacity_l: '100.0',
						odometer_km: '20000.0',
						service_interval_km: 15000,
						next_service_km: '20300.0', // within 500km -> maintenance_due alert
						insurance_expiry: PlainDate.make('2026-06-20') // within 30d -> compliance_expiry alert
					}
				]
			});
			if (infra.kind !== 'committed') throw new Error('Infra failed');
			const gpsConnId = recordOf(infra.records, 'sys_integration', 0).id;
			const googleConnId = recordOf(infra.records, 'sys_integration', 1).id;
			const drvId = recordOf(infra.records, 'drivers').id;
			const vehA = recordOf(infra.records, 'vehicles');

			// Route covering 08:00–09:30 for summons driver auto-attribution
			const rRes = yield* dispatcher.act({
				'routes.create': [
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
				]
			});
			if (rRes.kind !== 'committed') throw new Error('Route failed');
			const routeRef = recordOf(rRes.records, 'routes');

			// 1. Polymorphic vehicle_logs: mismatched details kind is refused
			const mismatchedLog = yield* dispatcher
				.act({
					'vehicle_logs.create': [
						{
							kind: 'fuel',
							vehicle_id: vehA.id,
							occurred_at: Instant.make('2026-06-14T10:00:00.000Z'),
							summary: 'Mismatched details',
							details: { kind: 'inspection', inspection_result: 'pass' }
						}
					]
				})
				.pipe(Effect.flip);
			expect(mismatchedLog._tag).toBe('ActRefused');

			// Polymorphic vehicle_logs: fuel baseline -> fuel fill (auto km/L + overfill anomaly) -> summons (auto driver attribution)
			const fuelBase = yield* dispatcher.act({
				'vehicle_logs.create': [
					{
						kind: 'fuel',
						vehicle_id: vehA.id,
						occurred_at: Instant.make('2026-06-14T10:00:00.000Z'),
						odometer_km: '20000.0',
						summary: 'Baseline fill',
						cost: '150.00',
						details: { kind: 'fuel', fuel_liters: 60 }
					}
				]
			});
			if (fuelBase.kind !== 'committed') throw new Error('Fuel base failed');

			const fuelAndIncident = yield* dispatcher.act({
				'vehicle_logs.create': [
					{
						kind: 'fuel',
						vehicle_id: vehA.id,
						occurred_at: Instant.make('2026-06-15T08:30:00.000Z'),
						odometer_km: '20600.0',
						summary: 'Suspicious overfill',
						cost: '280.00',
						// 600 km / 120 L = 5.00 km/L AND 120 L > 100 L * 1.05 -> fuel_anomaly alert
						details: { kind: 'fuel', fuel_liters: 120, station_name: 'Tuas Station' }
					},
					{
						kind: 'incident',
						vehicle_id: vehA.id,
						occurred_at: Instant.make('2026-06-15T08:45:00.000Z'),
						summary: 'Traffic camera summons',
						cost: '150.00',
						details: { kind: 'incident', incident_type: 'traffic_summons', reference_no: 'TP-9001' }
					}
				]
			});
			if (fuelAndIncident.kind !== 'committed') throw new Error('Fuel/incident failed');
			yield* t.run_due();

			// 2. DVIR critical defect grounds vehicle -> maintenance work order completes -> advances next_service_km & restores available
			const dvir = yield* dispatcher.act({
				'vehicle_logs.create': [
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
				]
			});
			if (dvir.kind !== 'committed') throw new Error('DVIR failed');
			const dvirRef = recordOf(dvir.records, 'vehicle_logs');
			yield* t.run_due();

			const grounded = rowsOf(
				yield* dispatcher.query({
					vehicles: { where: { id: { eq: vehA.id } }, fields: ['status'] }
				}),
				'vehicles'
			)[0];
			expect(grounded?.['status']).toBe('maintenance');

			// Close the DVIR and complete a maintenance work order -> vehicle returns to 'available' & next_service_km advances
			const woCreate = yield* dispatcher.act({
				'vehicle_logs.update': [{ target: dvirRef, set: { status: 'completed' } }],
				'vehicle_logs.create': [
					{
						kind: 'maintenance',
						vehicle_id: vehA.id,
						occurred_at: Instant.make('2026-06-15T08:55:00.000Z'),
						odometer_km: '20600.0',
						summary: 'Replace brake air line + 15k service',
						cost: '620.00',
						details: {
							kind: 'maintenance',
							service_type: 'corrective',
							vendor_name: 'Central Workshop'
						}
					}
				]
			});
			if (woCreate.kind !== 'committed') throw new Error('WO create failed');
			const woRef = recordOf(woCreate.records, 'vehicle_logs', 1);
			const woDone = yield* dispatcher.act({
				'vehicle_logs.update': [{ target: woRef, set: { status: 'completed' } }]
			});
			if (woDone.kind !== 'committed') throw new Error('WO done failed');
			yield* t.run_due();

			const logsAndVeh = yield* dispatcher.query({
				vehicles: {
					where: { id: { eq: vehA.id } },
					fields: ['status', 'odometer_km', 'next_service_km']
				},
				vehicle_logs: {
					where: { vehicle_id: { eq: vehA.id } },
					fields: ['kind', 'driver_id', 'route_id', 'details']
				},
				fleet_alerts: {
					where: { vehicle_id: { eq: vehA.id } },
					fields: ['alert_type']
				}
			});
			const vAfterWo = rowsOf(logsAndVeh, 'vehicles')[0];
			expect(vAfterWo?.['status']).toBe('available');
			expect(vAfterWo?.['next_service_km']).toBe('35600.0');

			const FuelDetailsShape = Schema.Struct({
				kind: Schema.Literal('fuel'),
				fuel_liters: Schema.optional(Schema.Number),
				km_per_liter: Schema.optional(Schema.Number)
			});
			const allLogs = rowsOf(logsAndVeh, 'vehicle_logs');
			const secondFuel = allLogs
				.filter((l) => l['kind'] === 'fuel')
				.map((l) => Option.getOrNull(Schema.decodeUnknownOption(FuelDetailsShape)(l['details'])))
				.find((d) => d?.fuel_liters === 120);
			expect(secondFuel?.km_per_liter).toBe(5);
			const incidentLog = allLogs.find((l) => l['kind'] === 'incident');
			expect(incidentLog?.['driver_id']).toBe(drvId);
			expect(incidentLog?.['route_id']).toBe(routeRef.id);

			const alertTypes = rowsOf(logsAndVeh, 'fleet_alerts').map((a) => a['alert_type']);
			expect(alertTypes).toContain('fuel_anomaly');
			expect(alertTypes).toContain('safety_defect');

			// 3. Traccar HTTP sync on `vehicles` (idle-quiet + stationary no-op write suppression) + Google Routes ETA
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
									speed: 27, // ~50.0 km/h
									attributes: { ignition: true, totalDistance: 20612000 }
								}
							]
						});
					}
					if (pollPhase === 'stationary') {
						// Unchanged position/speed 1 min later -> cursor advances, vehicle revision does NOT bump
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

			const afterPopulated = rowsOf(
				yield* viewer.query({
					vehicles: {
						where: { id: { eq: vehA.id } },
						fields: ['revision', 'last_ping_at', 'odometer_km']
					}
				}),
				'vehicles'
			)[0];
			expect(afterPopulated?.['last_ping_at']).toBe('2026-06-15T08:56:00.000Z');
			expect(afterPopulated?.['odometer_km']).toBe('20612.0');

			pollPhase = 'stationary';
			yield* t.syncs.read('vehicles.sync.transponder', { instance: gpsConnId });
			yield* t.run_due();

			const afterStationary = rowsOf(
				yield* viewer.query({
					vehicles: { where: { id: { eq: vehA.id } }, fields: ['revision', 'last_ping_at'] }
				}),
				'vehicles'
			)[0];
			// Stationary heartbeat suppressed: revision & last_ping_at stayed unchanged while cursor advanced
			expect(afterStationary?.['revision']).toBe(afterPopulated?.['revision']);
			expect(afterStationary?.['last_ping_at']).toBe('2026-06-15T08:56:00.000Z');

			pollPhase = 'quiet';
			yield* t.syncs.read('vehicles.sync.transponder', { instance: gpsConnId });
			expect(observedSince).toEqual([
				undefined,
				'2026-06-15T08:56:00.000Z',
				'2026-06-15T08:57:00.000Z'
			]);

			// 4. CSV import onto `vehicles` (refuses out-of-range fuel, accepts valid row)
			const badCsvText = [
				'transponder_id,recorded_at,lat,lng,speed_kmh,fuel_pct',
				'SYN-XPDR-020,2026-06-15T08:58:00.000Z,1.33,103.67,55,150'
			].join('\n');
			const badCsvUpload = yield* dispatcher.upload('vehicles.$import.gps_csv', {
				name: 'bad-gps.csv',
				mime: 'text/csv',
				bytes: new TextEncoder().encode(badCsvText)
			});
			if (badCsvUpload.kind !== 'committed') throw new Error('Bad CSV upload failed');
			const badImport = yield* dispatcher.sync_control('vehicles', 'gps_csv', {
				mode: 'import',
				file: badCsvUpload.output.id
			});
			if (badImport.kind !== 'committed') throw new Error('Bad CSV enqueue failed');
			yield* t.run_due();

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
			const badRunRows = yield* t.db.rows(Schema.Struct({ output: FileImportOutput }), {
				text: 'SELECT output FROM sys_run WHERE id = $1',
				params: [badImport.output.id]
			});
			expect(badRunRows[0]?.output.applied).toBe(false);
			expect(badRunRows[0]?.output.findings[0]?.field).toBe('fuel_pct');

			const goodCsvText = [
				'transponder_id,recorded_at,lat,lng,speed_kmh,fuel_pct',
				'SYN-XPDR-020,2026-06-15T08:58:00.000Z,1.33,103.67,55,70'
			].join('\n');
			const goodCsvUpload = yield* dispatcher.upload('vehicles.$import.gps_csv', {
				name: 'good-gps.csv',
				mime: 'text/csv',
				bytes: new TextEncoder().encode(goodCsvText)
			});
			if (goodCsvUpload.kind !== 'committed') throw new Error('Good CSV upload failed');
			const goodImport = yield* dispatcher.sync_control('vehicles', 'gps_csv', {
				mode: 'import',
				file: goodCsvUpload.output.id
			});
			expect(goodImport.kind).toBe('committed');
			yield* t.run_due();

			const afterCsvVeh = rowsOf(
				yield* viewer.query({
					vehicles: { where: { id: { eq: vehA.id } }, fields: ['last_ping_at', 'fuel_pct'] }
				}),
				'vehicles'
			)[0];
			expect(afterCsvVeh?.['last_ping_at']).toBe('2026-06-15T08:58:00.000Z');
			expect(afterCsvVeh?.['fuel_pct']).toBe('70.0');

			// 5. Run check_fleet_health -> raises compliance_expiry alerts for expiring vehicle insurance & driver license
			const healthJob = yield* dispatcher.run('check_fleet_health', {}, JobResult);
			expect(healthJob.kind).toBe('committed');
			yield* t.run_due();
			const complianceAlerts = rowsOf(
				yield* viewer.query({
					fleet_alerts: {
						where: { alert_type: { eq: 'compliance_expiry' } },
						fields: ['summary']
					}
				}),
				'fleet_alerts'
			);
			expect(complianceAlerts.length).toBeGreaterThanOrEqual(2);
		}).pipe(Effect.scoped)
);

it.effect(
	'coalesces active vehicle last_ping_at triggers on 5min grain and holds zero timers for parked vehicles and inactive drivers',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({
				root,
				now: '2026-06-15T09:00:00.000Z'
			});
			const configAdmin = yield* t.as(
				t.member(['fleet_read', 'fleet_operations', 'fleet_configuration'])
			);

			// Parked / stopped vehicles and inactive drivers arm zero timers
			const quietSetup = yield* configAdmin.act({
				'drivers.create': [
					{
						employee_code: 'DRV-INACT',
						full_name: 'Inactive Driver',
						license_class: 'class_4',
						license_expiry: PlainDate.make('2026-08-01'),
						status: 'inactive'
					}
				],
				'vehicles.create': [
					{
						registration_no: 'PARKED-1',
						vehicle_name: 'Parked Van',
						transponder_id: 'XP-PARKED-1',
						status: 'available',
						last_ping_at: Instant.make('2026-06-15T08:50:00.000Z')
					},
					{
						registration_no: 'STOPPED-1',
						vehicle_name: 'Stopped Lorry',
						transponder_id: 'XP-STOPPED-1',
						status: 'stopped',
						last_ping_at: Instant.make('2026-06-15T08:50:00.000Z')
					}
				]
			});
			if (quietSetup.kind !== 'committed') throw new Error('Quiet setup failed');
			expect(yield* t.quiet('check_fleet_health')).toBe(true);

			// Two active vehicles pinging at 09:01 and 09:03 both coalesce to 09:35 (30min + ceil 5min grain)
			const activeSetup = yield* configAdmin.act({
				'vehicles.create': [
					{
						registration_no: 'LIVE-1',
						vehicle_name: 'Active Lorry 1',
						transponder_id: 'XP-LIVE-1',
						status: 'en_route',
						current_speed_kmh: '55.0',
						last_ping_at: Instant.make('2026-06-15T09:01:00.000Z')
					},
					{
						registration_no: 'LIVE-2',
						vehicle_name: 'Active Lorry 2',
						transponder_id: 'XP-LIVE-2',
						status: 'idle',
						current_speed_kmh: '0.0',
						last_ping_at: Instant.make('2026-06-15T09:03:00.000Z')
					},
					{
						registration_no: 'LIVE-3',
						vehicle_name: 'Soon Parked Lorry',
						transponder_id: 'XP-LIVE-3',
						status: 'en_route',
						current_speed_kmh: '40.0',
						last_ping_at: Instant.make('2026-06-15T09:02:00.000Z')
					}
				]
			});
			if (activeSetup.kind !== 'committed') throw new Error('Active setup failed');
			const v1 = recordOf(activeSetup.records, 'vehicles', 0);
			const v2 = recordOf(activeSetup.records, 'vehicles', 1);
			const v3 = recordOf(activeSetup.records, 'vehicles', 2);
			expect(yield* t.quiet('check_fleet_health')).toBe(false);

			// Parking v3 disarms its timer immediately
			const parkV3 = yield* configAdmin.act({
				'vehicles.update': [{ target: v3, set: { status: 'stopped', current_speed_kmh: '0.0' } }]
			});
			if (parkV3.kind !== 'committed') throw new Error('Park v3 failed');

			// 09:34:59Z is before the 5min grain bucket (09:35:00Z): nothing fires yet
			t.clock.set('2026-06-15T09:34:59.000Z');
			const beforeBucket = yield* t.run_due();
			expect(beforeBucket.failed).toHaveLength(0);
			const alertsBefore = rowsOf(
				yield* configAdmin.query({
					fleet_alerts: { where: { alert_type: { eq: 'offline' } }, fields: ['vehicle_id'] }
				}),
				'fleet_alerts'
			);
			expect(alertsBefore).toHaveLength(0);

			// 09:35:00Z: single coalesced run marks both v1 and v2 offline
			t.clock.set('2026-06-15T09:35:00.000Z');
			const atBucket = yield* t.run_due();
			expect(atBucket.failed).toHaveLength(0);

			const timeRuns = yield* t.db.rows(Schema.Struct({ id: Schema.String }), {
				text: "SELECT id FROM sys_run WHERE automation = 'check_fleet_health' AND cause = 'time'",
				params: []
			});
			expect(timeRuns).toHaveLength(1);

			const after = yield* configAdmin.query({
				vehicles: {
					where: { id: { in: [v1.id, v2.id, v3.id] } },
					fields: ['registration_no', 'status', 'current_speed_kmh']
				},
				fleet_alerts: {
					where: { alert_type: { eq: 'offline' } },
					fields: ['vehicle_id', 'severity', 'summary']
				}
			});
			const byReg = new Map(
				rowsOf(after, 'vehicles').map((r) => [String(r['registration_no']), r])
			);
			expect(byReg.get('LIVE-1')?.['status']).toBe('offline');
			expect(byReg.get('LIVE-1')?.['current_speed_kmh']).toBe('0.0');
			expect(byReg.get('LIVE-2')?.['status']).toBe('offline');
			expect(byReg.get('LIVE-3')?.['status']).toBe('stopped');

			const offlineAlerts = rowsOf(after, 'fleet_alerts');
			expect(offlineAlerts).toHaveLength(2);
			expect(offlineAlerts.map((a) => a['vehicle_id']).sort()).toEqual([v1.id, v2.id].sort());

			// Zero timers remain after active vehicles went offline
			expect(yield* t.quiet('check_fleet_health')).toBe(true);
		}).pipe(Effect.scoped)
);

it.effect(
	'fires each vehicle and driver health time trigger at its exact Asia/Singapore 07:00 schedule and checks odometer service on odometer_km writes',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({
				root,
				now: '2026-06-01T00:00:00.000Z'
			});
			const configAdmin = yield* t.as(
				t.member(['fleet_read', 'fleet_operations', 'fleet_configuration'])
			);

			const setup = yield* configAdmin.act({
				'drivers.create': [
					{
						employee_code: 'DRV-TIME-1',
						full_name: 'Mei Ling Tan',
						license_class: 'class_4',
						license_expiry: PlainDate.make('2026-07-30'),
						status: 'active'
					}
				],
				'vehicles.create': [
					{
						registration_no: 'SVC-DATE-1',
						vehicle_name: 'Service Date Van',
						transponder_id: 'XP-SVC-1',
						next_service_date: PlainDate.make('2026-07-01')
					},
					{
						registration_no: 'INS-EXP-1',
						vehicle_name: 'Insurance Van',
						transponder_id: 'XP-INS-1',
						insurance_expiry: PlainDate.make('2026-07-20')
					},
					{
						registration_no: 'TAX-EXP-1',
						vehicle_name: 'Road Tax Van',
						transponder_id: 'XP-TAX-1',
						road_tax_expiry: PlainDate.make('2026-07-25')
					},
					{
						registration_no: 'INSP-EXP-1',
						vehicle_name: 'Inspection Van',
						transponder_id: 'XP-INSP-1',
						inspection_expiry: PlainDate.make('2026-07-28')
					},
					{
						registration_no: 'ODO-SVC-1',
						vehicle_name: 'Odometer Lorry',
						transponder_id: 'XP-ODO-1',
						odometer_km: '10000.0',
						next_service_km: '15000.0'
					}
				]
			});
			if (setup.kind !== 'committed') throw new Error('Schedule setup failed');
			const drvId = recordOf(setup.records, 'drivers').id;
			const vSvc = recordOf(setup.records, 'vehicles', 0);
			const vIns = recordOf(setup.records, 'vehicles', 1);
			const vTax = recordOf(setup.records, 'vehicles', 2);
			const vInsp = recordOf(setup.records, 'vehicles', 3);
			let vOdo = recordOf(setup.records, 'vehicles', 4);

			const initialDue = yield* t.run_due();
			expect(initialDue.failed).toHaveLength(0);
			expect(
				rowsOf(
					yield* configAdmin.query({ fleet_alerts: { fields: ['alert_type'] } }),
					'fleet_alerts'
				)
			).toHaveLength(0);

			// 1. Odometer write trigger: non-odometer update does not alert; advancing within 500km does
			const noteEdit = yield* configAdmin.act({
				'vehicles.update': [{ target: vOdo, set: { notes: 'Checked tyres' } }]
			});
			if (noteEdit.kind !== 'committed') throw new Error('Note edit failed');
			vOdo = recordOf(noteEdit.records, 'vehicles');
			yield* t.run_due();
			expect(
				rowsOf(
					yield* configAdmin.query({
						fleet_alerts: { where: { vehicle_id: { eq: vOdo.id } }, fields: ['alert_type'] }
					}),
					'fleet_alerts'
				)
			).toHaveLength(0);

			const odoAdvance = yield* configAdmin.act({
				'vehicles.update': [{ target: vOdo, set: { odometer_km: '14600.0' } }]
			});
			if (odoAdvance.kind !== 'committed') throw new Error('Odometer update failed');
			const odoDue = yield* t.run_due();
			expect(odoDue.failed).toHaveLength(0);
			const odoAlerts = rowsOf(
				yield* configAdmin.query({
					fleet_alerts: {
						where: { vehicle_id: { eq: vOdo.id }, alert_type: { eq: 'maintenance_due' } },
						fields: ['severity', 'summary']
					}
				}),
				'fleet_alerts'
			);
			expect(odoAlerts).toHaveLength(1);
			expect(odoAlerts[0]?.['severity']).toBe('warning');
			expect(String(odoAlerts[0]?.['summary'])).toContain('14600.0/15000.0 km');

			// 2. next_service_date (-14d at 07:00 Asia/Singapore = 2026-06-16T23:00:00.000Z)
			t.clock.set('2026-06-16T22:59:00.000Z');
			yield* t.run_due();
			expect(
				rowsOf(
					yield* configAdmin.query({
						fleet_alerts: { where: { vehicle_id: { eq: vSvc.id } }, fields: ['alert_type'] }
					}),
					'fleet_alerts'
				)
			).toHaveLength(0);

			t.clock.set('2026-06-16T23:00:00.000Z');
			yield* t.run_due();
			const svcAlerts = rowsOf(
				yield* configAdmin.query({
					fleet_alerts: {
						where: { vehicle_id: { eq: vSvc.id }, alert_type: { eq: 'maintenance_due' } },
						fields: ['severity', 'summary']
					}
				}),
				'fleet_alerts'
			);
			expect(svcAlerts).toHaveLength(1);
			expect(svcAlerts[0]?.['severity']).toBe('warning');
			expect(String(svcAlerts[0]?.['summary'])).toContain('service date 2026-07-01');

			// 3. insurance_expiry (-30d at 07:00 SGT = 2026-06-19T23:00:00.000Z)
			t.clock.set('2026-06-19T23:00:00.000Z');
			yield* t.run_due();
			const insWarn = rowsOf(
				yield* configAdmin.query({
					fleet_alerts: {
						where: { vehicle_id: { eq: vIns.id }, alert_type: { eq: 'compliance_expiry' } },
						fields: ['revision', 'severity', 'summary']
					}
				}),
				'fleet_alerts'
			);
			expect(insWarn).toHaveLength(1);
			expect(insWarn[0]?.['severity']).toBe('warning');
			expect(String(insWarn[0]?.['summary'])).toContain('Insurance due 2026-07-20');

			// Resolve the 30-day warning without renewing so the +1d expired rung raises critical
			const insWarnRow = insWarn[0];
			if (!insWarnRow) throw new Error('Expected insurance warning alert');
			const insAlertRef = recordOf(
				[
					{
						model: 'fleet_alerts',
						id: String(insWarnRow['id']),
						revision: Number(insWarnRow['revision'])
					}
				],
				'fleet_alerts'
			);
			const resolveIns = yield* configAdmin.act({
				'fleet_alerts.update': [{ target: insAlertRef, set: { status: 'resolved' } }]
			});
			if (resolveIns.kind !== 'committed') throw new Error('Resolve insurance alert failed');

			// 4. road_tax_expiry (-30d at 07:00 SGT = 2026-06-24T23:00:00.000Z)
			t.clock.set('2026-06-24T23:00:00.000Z');
			yield* t.run_due();
			const taxAlerts = rowsOf(
				yield* configAdmin.query({
					fleet_alerts: {
						where: { vehicle_id: { eq: vTax.id }, alert_type: { eq: 'compliance_expiry' } },
						fields: ['severity', 'summary']
					}
				}),
				'fleet_alerts'
			);
			expect(taxAlerts).toHaveLength(1);
			expect(taxAlerts[0]?.['severity']).toBe('warning');
			expect(String(taxAlerts[0]?.['summary'])).toContain('Road tax due 2026-07-25');

			// 5. inspection_expiry (-30d at 07:00 SGT = 2026-06-27T23:00:00.000Z)
			t.clock.set('2026-06-27T23:00:00.000Z');
			yield* t.run_due();
			const inspAlerts = rowsOf(
				yield* configAdmin.query({
					fleet_alerts: {
						where: { vehicle_id: { eq: vInsp.id }, alert_type: { eq: 'compliance_expiry' } },
						fields: ['severity', 'summary']
					}
				}),
				'fleet_alerts'
			);
			expect(inspAlerts).toHaveLength(1);
			expect(inspAlerts[0]?.['severity']).toBe('warning');
			expect(String(inspAlerts[0]?.['summary'])).toContain('Inspection due 2026-07-28');

			// 6. drivers.license_expiry (-30d at 07:00 SGT = 2026-06-29T23:00:00.000Z)
			t.clock.set('2026-06-29T23:00:00.000Z');
			yield* t.run_due();
			const drvAlerts = rowsOf(
				yield* configAdmin.query({
					fleet_alerts: {
						where: { driver_id: { eq: drvId }, alert_type: { eq: 'compliance_expiry' } },
						fields: ['severity', 'summary']
					}
				}),
				'fleet_alerts'
			);
			expect(drvAlerts).toHaveLength(1);
			expect(drvAlerts[0]?.['severity']).toBe('warning');
			expect(String(drvAlerts[0]?.['summary'])).toContain('license expiring 2026-07-30');

			// 7. insurance_expiry +1d expired rung (07:00 SGT on 2026-07-21 = 2026-07-20T23:00:00.000Z)
			t.clock.set('2026-07-20T23:00:00.000Z');
			const expiredDue = yield* t.run_due();
			expect(expiredDue.failed).toHaveLength(0);
			const insCritical = rowsOf(
				yield* configAdmin.query({
					fleet_alerts: {
						where: {
							vehicle_id: { eq: vIns.id },
							driver_id: { is_null: true },
							alert_type: { eq: 'compliance_expiry' },
							status: { eq: 'open' }
						},
						fields: ['severity', 'summary']
					}
				}),
				'fleet_alerts'
			);
			expect(insCritical).toHaveLength(1);
			expect(insCritical[0]?.['severity']).toBe('critical');
			expect(String(insCritical[0]?.['summary'])).toContain('Insurance expired 2026-07-20');
		}).pipe(Effect.scoped)
);
