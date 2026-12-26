import { Effect, Schema } from 'effect';
import { fileURLToPath } from 'node:url';
import { expect, it } from '@effect/vitest';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { committed } from '@norbital-ai/fuselage-cli/test';
import { recordOf, workspace as acquireWorkspace } from './test-runtime.js';

const root = fileURLToPath(new URL('..', import.meta.url));

it.effect(
	'marks delivery arrival at 250 m, derives polygon centroids, prunes deactivated/deleted geofences from active_geofences, deduplicates zone alerts, and runs health time triggers cleanly',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({ root, now: '2026-06-01T00:00:00.000Z' });
			const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));
			const configAdmin = yield* t.as(
				t.member(['fleet_read', 'fleet_operations', 'fleet_configuration'])
			);

			const badCircle = yield* configAdmin.create
				.geofences([
					{
						code: 'SYN-NO-CENTER',
						name: 'Missing Center Circle',
						zone_type: 'customer',
						shape: 'circle',
						radius_m: 200
					}
				])
				.pipe(Effect.flip);
			expect(badCircle._tag).toBe('ActRefused');

			const zones = yield* configAdmin.create.geofences([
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
					shape: 'polygon',
					boundary: [
						{ lat: 1.309, lng: 103.809 },
						{ lat: 1.309, lng: 103.811 },
						{ lat: 1.311, lng: 103.811 },
						{ lat: 1.311, lng: 103.809 }
					],
					alert_on_enter: true,
					active: true
				}
			]);
			if (zones.kind !== 'committed') throw new Error('Zones failed');
			const zoneARef = recordOf(zones.records, 'geofences', 0);
			const zoneBRef = recordOf(zones.records, 'geofences', 1);

			const zoneBRow = (yield* configAdmin.query.geofences({
				name: 'default',
				where: { id: { eq: zoneBRef.id } }
			})).rows[0];
			expect(zoneBRow?.['center']).toEqual({ lat: 1.31, lng: 103.81 });

			const vehicle = yield* dispatcher.create.vehicles([
				{
					registration_no: 'SYN-ARR-01',
					vehicle_name: 'Arrival Van',
					vehicle_type: 'van',
					transponder_id: 'XP-ARR-1'
				}
			]);
			const vehicleId = committed(vehicle).of('vehicles').id;

			const route = yield* dispatcher.create.routes([
				{
					title: 'Early Run',
					vehicle_id: vehicleId,
					origin_name: 'Depot',
					origin_location: { lat: 1.32, lng: 103.7 },
					destination_name: 'Harbour',
					destination_location: { lat: 1.27, lng: 103.86 },
					planned_departure: Instant.make('2026-06-01T00:00:00.000Z'),
					planned_arrival: Instant.make('2026-06-01T02:00:00.000Z')
				}
			]);
			const routeRef = committed(route).of('routes');
			const del = yield* dispatcher.create.deliveries([
				{
					route_id: routeRef.id,
					stop_sequence: 1,
					consignee_name: 'Gate Stop',
					address: '1 Gate Way',
					location: { lat: 1.3, lng: 103.8 }
				}
			]);
			const delId = committed(del).of('deliveries').id;

			yield* dispatcher.update.routes([{ target: routeRef, set: { status: 'en_route' } }]);
			yield* t.run_due();

			const refreshVeh = Effect.fnUntraced(function* () {
				const row = (yield* dispatcher.query.vehicles({
					name: 'row',
					where: { id: { eq: vehicleId } }
				})).rows[0];
				return {
					id: vehicleId,
					revision: Number(row?.['revision']),
					active_geofences: row?.['active_geofences']
				};
			});

			let vState = yield* refreshVeh();
			yield* dispatcher.update.vehicles([
				{
					target: { id: vState.id, revision: vState.revision },
					set: {
						last_ping_at: Instant.make('2026-06-01T00:05:00.000Z'),
						last_location: { lat: 1.3001, lng: 103.8001 },
						current_speed_kmh: '5.0',
						ignition_on: true
					}
				}
			]);
			yield* t.run_due();

			const delAfter = (yield* dispatcher.query.deliveries({
				name: 'row',
				where: { id: { eq: delId } }
			})).rows[0];
			expect(delAfter).toMatchObject({
				status: 'arrived',
				arrived_at: '2026-06-01T00:05:00.000Z',
				eta_minutes: 0
			});

			const hops = [
				{ at: Instant.make('2026-06-01T00:10:00.000Z'), lat: 1.31, lng: 103.81 },
				{ at: Instant.make('2026-06-01T00:15:00.000Z'), lat: 1.3, lng: 103.8 }
			] as const;
			for (const fix of hops) {
				vState = yield* refreshVeh();
				yield* dispatcher.update.vehicles([
					{
						target: { id: vState.id, revision: vState.revision },
						set: {
							last_ping_at: fix.at,
							last_location: { lat: fix.lat, lng: fix.lng },
							current_speed_kmh: '5.0',
							ignition_on: true
						}
					}
				]);
				yield* t.run_due();
			}

			const entered = (yield* dispatcher.query.fleet_alerts({
				name: 'row',
				where: { vehicle_id: { eq: vehicleId }, alert_type: { eq: 'geofence_enter' } },
				order_by: { recorded_at: 'asc' }
			})).rows;
			expect(entered.map((a) => a['geofence_id'])).toEqual([zoneARef.id, zoneBRef.id]);

			vState = yield* refreshVeh();
			expect(vState.active_geofences).toEqual([zoneARef.id]);

			const deactivated = yield* configAdmin.update.geofences([
				{ target: zoneARef, set: { active: false } }
			]);
			expect(deactivated.kind).toBe('committed');
			yield* t.run_due();
			vState = yield* refreshVeh();
			expect(vState.active_geofences).toEqual([]);

			yield* dispatcher.update.vehicles([
				{
					target: { id: vState.id, revision: vState.revision },
					set: { status: 'stopped', current_speed_kmh: '0.0', ignition_on: false }
				}
			]);
			const rFresh = (yield* dispatcher.query.routes({
				name: 'row',
				where: { id: { eq: routeRef.id } }
			})).rows[0];
			yield* dispatcher.update.routes([
				{
					target: { id: routeRef.id, revision: Number(rFresh?.['revision']) },
					set: { status: 'completed' }
				}
			]);
			yield* t.run_due();

			const quietSetup = yield* configAdmin.transaction([
				configAdmin.create.drivers([
					{
						employee_code: 'DRV-INACT',
						full_name: 'Inactive Driver',
						license_class: 'class_4',
						license_expiry: PlainDate.make('2026-08-01'),
						status: 'inactive'
					}
				]),
				configAdmin.create.vehicles([
					{
						registration_no: 'PARKED-1',
						vehicle_name: 'Parked Van',
						transponder_id: 'XP-PARKED-1',
						status: 'available',
						last_ping_at: Instant.make('2026-06-01T00:10:00.000Z')
					}
				])
			]);
			if (quietSetup.kind !== 'committed') throw new Error('Quiet setup failed');
			expect(yield* t.quiet('check_fleet_health')).toBe(true);

			const liveSetup = yield* configAdmin.create.vehicles([
				{
					registration_no: 'LIVE-1',
					vehicle_name: 'Active Lorry 1',
					transponder_id: 'XP-LIVE-1',
					status: 'en_route',
					current_speed_kmh: '55.0',
					last_ping_at: Instant.make('2026-06-01T09:01:00.000Z')
				},
				{
					registration_no: 'LIVE-2',
					vehicle_name: 'Active Lorry 2',
					transponder_id: 'XP-LIVE-2',
					status: 'idle',
					current_speed_kmh: '0.0',
					last_ping_at: Instant.make('2026-06-01T09:03:00.000Z')
				},
				{
					registration_no: 'LIVE-3',
					vehicle_name: 'Soon Parked Lorry',
					transponder_id: 'XP-LIVE-3',
					status: 'en_route',
					current_speed_kmh: '40.0',
					last_ping_at: Instant.make('2026-06-01T09:02:00.000Z')
				}
			]);
			if (liveSetup.kind !== 'committed') throw new Error('Live setup failed');
			const v1 = recordOf(liveSetup.records, 'vehicles', 0);
			const v2 = recordOf(liveSetup.records, 'vehicles', 1);
			const v3 = recordOf(liveSetup.records, 'vehicles', 2);
			expect(yield* t.quiet('check_fleet_health')).toBe(false);

			yield* configAdmin.update.vehicles([
				{ target: v3, set: { status: 'stopped', current_speed_kmh: '0.0' } }
			]);

			t.clock.set('2026-06-01T09:34:59.000Z');
			yield* t.run_due();
			expect(
				(yield* configAdmin.query.fleet_alerts({
					name: 'row',
					where: { alert_type: { eq: 'offline' } }
				})).rows
			).toHaveLength(0);

			t.clock.set('2026-06-01T09:35:00.000Z');
			yield* t.run_due();
			const timeRuns = yield* t.db.rows(Schema.Struct({ id: Schema.String }), {
				text: "SELECT id FROM sys_run WHERE automation = 'check_fleet_health' AND cause = 'time'",
				params: []
			});
			expect(timeRuns).toHaveLength(1);
			const offlineAlerts = (yield* configAdmin.query.fleet_alerts({
				name: 'row',
				where: { alert_type: { eq: 'offline' } }
			})).rows;
			expect(offlineAlerts.map((a) => a['vehicle_id']).sort()).toEqual([v1.id, v2.id].sort());
			expect(yield* t.quiet('check_fleet_health')).toBe(true);

			const schedSetup = yield* configAdmin.transaction([
				configAdmin.create.drivers([
					{
						employee_code: 'DRV-TIME-1',
						full_name: 'Mei Ling Tan',
						license_class: 'class_4',
						license_expiry: PlainDate.make('2026-07-30'),
						status: 'active'
					}
				]),
				configAdmin.create.vehicles([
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
				])
			]);
			const drvId = committed(schedSetup).of('drivers').id;
			const vSvc = recordOf(schedSetup.records, 'vehicles', 0);
			const vIns = recordOf(schedSetup.records, 'vehicles', 1);
			const vTax = recordOf(schedSetup.records, 'vehicles', 2);
			const vInsp = recordOf(schedSetup.records, 'vehicles', 3);
			let vOdo = recordOf(schedSetup.records, 'vehicles', 4);

			const noteEdit = yield* configAdmin.update.vehicles([
				{ target: vOdo, set: { notes: 'Checked tyres' } }
			]);
			vOdo = committed(noteEdit).of('vehicles');
			yield* t.run_due();
			expect(
				(yield* configAdmin.query.fleet_alerts({
					name: 'row',
					where: { vehicle_id: { eq: vOdo.id } }
				})).rows
			).toHaveLength(0);

			yield* configAdmin.update.vehicles([{ target: vOdo, set: { odometer_km: '14600.0' } }]);
			yield* t.run_due();
			expect(
				(yield* configAdmin.query.fleet_alerts({
					name: 'row',
					where: { vehicle_id: { eq: vOdo.id }, alert_type: { eq: 'maintenance_due' } }
				})).rows
			).toHaveLength(1);

			t.clock.set('2026-06-16T22:59:00.000Z');
			yield* t.run_due();
			expect(
				(yield* configAdmin.query.fleet_alerts({
					name: 'row',
					where: { vehicle_id: { eq: vSvc.id } }
				})).rows
			).toHaveLength(0);

			t.clock.set('2026-06-16T23:00:00.000Z');
			yield* t.run_due();
			expect(
				(yield* configAdmin.query.fleet_alerts({
					name: 'row',
					where: { vehicle_id: { eq: vSvc.id }, alert_type: { eq: 'maintenance_due' } }
				})).rows
			).toHaveLength(1);

			t.clock.set('2026-06-19T23:00:00.000Z');
			yield* t.run_due();
			const insWarn = (yield* configAdmin.query.fleet_alerts({
				name: 'row',
				where: { vehicle_id: { eq: vIns.id }, alert_type: { eq: 'compliance_expiry' } }
			})).rows[0];
			if (insWarn === undefined) throw new Error('Expected insurance warning alert');
			expect(insWarn['severity']).toBe('warning');
			yield* configAdmin.update.fleet_alerts([
				{
					target: { id: insWarn.id, revision: insWarn.revision },
					set: { status: 'resolved' }
				}
			]);

			t.clock.set('2026-06-24T23:00:00.000Z');
			yield* t.run_due();
			expect(
				(yield* configAdmin.query.fleet_alerts({
					name: 'row',
					where: { vehicle_id: { eq: vTax.id }, alert_type: { eq: 'compliance_expiry' } }
				})).rows
			).toHaveLength(1);

			t.clock.set('2026-06-27T23:00:00.000Z');
			yield* t.run_due();
			expect(
				(yield* configAdmin.query.fleet_alerts({
					name: 'row',
					where: { vehicle_id: { eq: vInsp.id }, alert_type: { eq: 'compliance_expiry' } }
				})).rows
			).toHaveLength(1);

			t.clock.set('2026-06-29T23:00:00.000Z');
			yield* t.run_due();
			expect(
				(yield* configAdmin.query.fleet_alerts({
					name: 'row',
					where: { driver_id: { eq: drvId }, alert_type: { eq: 'compliance_expiry' } }
				})).rows
			).toHaveLength(1);

			t.clock.set('2026-07-20T23:00:00.000Z');
			yield* t.run_due();
			const insCritical = (yield* configAdmin.query.fleet_alerts({
				name: 'row',
				where: {
					vehicle_id: { eq: vIns.id },
					driver_id: { is_null: true },
					alert_type: { eq: 'compliance_expiry' },
					status: { eq: 'open' }
				}
			})).rows;
			expect(insCritical).toHaveLength(1);
			expect(insCritical[0]?.['severity']).toBe('critical');
		}).pipe(Effect.scoped)
);
