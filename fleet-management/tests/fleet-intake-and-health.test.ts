import { Effect, Schema } from 'effect';
import { fileURLToPath } from 'node:url';
import { expect, it } from '@effect/vitest';
import { Instant, PlainDate, type Id } from '@norbital-ai/fuselage';
import { committed, JobResult } from '@norbital-ai/fuselage-cli/test';
import { fixtureId, recordOf, workspace as acquireWorkspace } from './test-runtime.js';
import { teams } from './teams.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

const answer = (output: object) => ({
	content: JSON.stringify(output),
	tool_calls: [],
	finish: 'stop' as const,
	usage: { input: 0, output: 0 }
});

const POD_JPEG_BYTES = new Uint8Array([
	0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
	0x00, 0x01, 0x00, 0x00, 0xff, 0xd9
]);
const NOTE_TXT_BYTES = new TextEncoder().encode('non-image note attachment');

it.effect(
	'pre-filters trivial chatter, classifies inbound POD/DVIR/fuel/maintenance/incident messages with MIME filtering & SHA-256 dedupe, handles unmatched/burst failures, and runs health/summons/service-due rules in one workspace',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({
				root,
				now: '2026-06-15T09:00:00.000Z',
				seed: { sys_team: teams },
				fakes: {
					ai: {
						cassette: {
							default: [
								answer({ category: 'ignore', summary: 'Greeting' }),
								answer({ category: 'ignore', summary: 'Lunch plans' }),
								answer({
									category: 'pod',
									do_reference: 'DO-WA-101',
									delivery_status: 'delivered',
									recipient_name: 'Mei Ling',
									delivered_qty: 4,
									pod_signed: true,
									summary: 'Delivered DO-WA-101 with signed photo'
								}),
								answer({
									category: 'pod',
									do_reference: 'DO-WA-102',
									delivery_status: 'delivered',
									recipient_name: 'K. Tan',
									delivered_qty: 2,
									pod_signed: true,
									summary: 'Delivered DO-WA-102 reusing photo'
								}),
								answer({
									category: 'inspection',
									vehicle_plate: 'SYNPLATE77',
									inspection_result: 'critical_defect',
									summary: 'Pre-trip check found cracked brake hose'
								}),
								answer({
									category: 'maintenance',
									vehicle_plate: 'SYNPLATE77',
									service_type: 'corrective',
									vendor_name: 'Jurong Workshop',
									invoice_ref: 'INV-881',
									cost_amount: 420,
									summary: 'Replaced front brake hose'
								}),
								answer({
									category: 'fuel',
									vehicle_plate: 'SYNPLATE77',
									fuel_liters: 55,
									cost_amount: 145,
									odometer_km: 12500,
									station_name: 'Shell Tuas',
									summary: 'Diesel top-up 55L'
								}),
								answer({
									category: 'incident',
									vehicle_plate: 'SYNPLATE77',
									incident_type: 'traffic_summons',
									reference_no: 'TP-7701',
									cost_amount: 150,
									summary: 'ERP fine notice'
								}),
								answer({
									category: 'pod',
									do_reference: 'DO-MISSING-999',
									delivery_status: 'delivered',
									recipient_name: 'Lee',
									pod_signed: true,
									summary: 'Delivered DO-MISSING-999'
								}),
								answer({
									category: 'fuel',
									vehicle_plate: 'UNKNOWN88',
									fuel_liters: 45,
									cost_amount: 120,
									summary: 'Fuel receipt for UNKNOWN88'
								})
							]
						}
					}
				}
			});
			const admin = yield* t.as(t.admin);
			const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));
			const configAdmin = yield* t.as(
				t.member(['fleet_read', 'fleet_operations', 'fleet_configuration'])
			);

			const setup = yield* admin.transaction([
				admin.create.sys_integration([
					{ integration: 'whatsapp', name: 'Driver WhatsApp', owner: null },
					{ integration: 'email', name: 'Fleet Ops Email', owner: null }
				]),
				admin.create.drivers([
					{
						employee_code: 'SYN-D-WA',
						full_name: 'Rajesh Kumar',
						phone: '+65 8111 2233'
					},
					{ employee_code: 'SYN-D-EARLY', full_name: 'Early Driver' },
					{ employee_code: 'SYN-D-NOW', full_name: 'Current Driver' }
				]),
				admin.create.vehicles([
					{
						registration_no: 'SYNPLATE77',
						vehicle_name: 'Synthetic Van',
						transponder_id: 'SYN-XPDR-077',
						odometer_km: '12000.0'
					},
					{
						registration_no: 'SYNLIC01',
						vehicle_name: 'Unassigned Lorry',
						transponder_id: 'SYN-XPDR-LIC'
					},
					{
						registration_no: 'SYNSVC01',
						vehicle_name: 'Service Lorry',
						transponder_id: 'SYN-XPDR-SVC',
						odometer_km: '19000.0',
						next_service_km: '20300.0'
					}
				])
			]);
			if (setup.kind !== 'committed') throw new Error('Setup failed');
			const whatsapp = recordOf(setup.records, 'sys_integration', 0).id;
			const emailConn = recordOf(setup.records, 'sys_integration', 1).id;
			const waDriverId = recordOf(setup.records, 'drivers', 0).id;
			const earlyDriver = recordOf(setup.records, 'drivers', 1).id;
			const currentDriver = recordOf(setup.records, 'drivers', 2).id;
			const intakeVehId = recordOf(setup.records, 'vehicles', 0).id;
			let svcVehicle = recordOf(setup.records, 'vehicles', 2);

			const existingPhoto = yield* dispatcher.upload('deliveries.pod_photos', {
				name: 'pre-existing.jpg',
				mime: 'image/jpeg',
				bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
			});
			if (existingPhoto.kind !== 'committed') throw new Error('Existing photo upload failed');
			const podDels = yield* dispatcher.create.deliveries([
				{
					do_reference: 'DO-WA-101',
					consignee_name: 'Marina Depot',
					address: '10 Marina Rd',
					location: { lat: 1.28, lng: 103.85 },
					ordered_qty: '4.00',
					pod_photos: [existingPhoto.output]
				},
				{
					do_reference: 'DO-WA-102',
					consignee_name: 'Jurong Depot',
					address: '20 Jurong Rd',
					location: { lat: 1.33, lng: 103.7 },
					ordered_qty: '2.00'
				}
			]);
			if (podDels.kind !== 'committed') throw new Error('POD deliveries failed');
			const podDel1Id = recordOf(podDels.records, 'deliveries', 0).id;
			const podDel2Id = recordOf(podDels.records, 'deliveries', 1).id;

			yield* t.receive(whatsapp, {
				id: 'syn-trivial-1',
				thread: '6580007001@s.whatsapp.net',
				sent_at: t.clock.now(),
				from: { handle: '6580007001@s.whatsapp.net', name: 'Driver One' },
				text: 'ok',
				attachments: []
			});
			yield* t.receive(whatsapp, {
				id: 'syn-trivial-2',
				thread: '6580007001@s.whatsapp.net',
				sent_at: t.clock.now(),
				from: { handle: '6580007001@s.whatsapp.net', name: 'Driver One' },
				text: 'Thanks!',
				attachments: []
			});
			t.clock.advance('2s');
			yield* t.run_due();
			expect(t.fakes.ai?.requests).toHaveLength(0);

			yield* t.receive(whatsapp, {
				id: 'syn-wa-1',
				thread: '6580007001@s.whatsapp.net',
				sent_at: t.clock.now(),
				from: { handle: '6580007001@s.whatsapp.net', name: 'Driver One' },
				text: 'Good morning team',
				attachments: []
			});
			t.clock.advance('2s');
			yield* t.run_due();
			expect(t.fakes.ai?.requests).toHaveLength(1);

			yield* t.receive(whatsapp, {
				id: 'syn-wa-2',
				thread: '6580007001@s.whatsapp.net',
				sent_at: t.clock.now(),
				from: { handle: '6580007001@s.whatsapp.net', name: 'Driver One' },
				text: 'Anyone for lunch?',
				attachments: []
			});
			t.clock.advance('2s');
			yield* t.run_due();
			expect(t.fakes.ai?.requests).toHaveLength(2);
			expect(JSON.stringify(t.fakes.ai?.requests)).not.toContain('SYNPLATE77');

			yield* t.receive(
				whatsapp,
				{
					id: 'syn-pod-1',
					thread: '6581112233@s.whatsapp.net',
					sent_at: t.clock.now(),
					from: { handle: '6581112233@s.whatsapp.net', name: 'Rajesh' },
					text: 'Delivered DO-WA-101 signed by Mei Ling',
					attachments: [
						{ name: 'signed-do.jpg', mime: 'image/jpeg', bytes: POD_JPEG_BYTES.byteLength, bin: 0 },
						{ name: 'notes.txt', mime: 'text/plain', bytes: NOTE_TXT_BYTES.byteLength, bin: 1 }
					]
				},
				{ bins: [POD_JPEG_BYTES, NOTE_TXT_BYTES] }
			);
			t.clock.advance('2s');
			yield* t.run_due();

			yield* t.receive(
				whatsapp,
				{
					id: 'syn-pod-2',
					thread: '6581112233@s.whatsapp.net',
					sent_at: t.clock.now(),
					from: { handle: '6581112233@s.whatsapp.net', name: 'Rajesh' },
					text: 'Delivered DO-WA-102 signed by K. Tan',
					attachments: [
						{ name: 'reused-do.jpg', mime: 'image/jpeg', bytes: POD_JPEG_BYTES.byteLength, bin: 0 }
					]
				},
				{ bins: [POD_JPEG_BYTES] }
			);
			t.clock.advance('2s');
			yield* t.run_due();

			const podRows = (yield* admin.query.deliveries({
				name: 'row',
				where: { id: { in: [podDel1Id, podDel2Id] } },
				order_by: { do_reference: 'asc' }
			})).rows;
			expect(podRows[0]).toMatchObject({
				do_reference: 'DO-WA-101',
				status: 'delivered',
				recipient_name: 'Mei Ling',
				pod_verification_status: 'verified'
			});
			const del1Photos = podRows[0]?.['pod_photos'];
			expect(Array.isArray(del1Photos) ? del1Photos : []).toHaveLength(2);
			expect(String(podRows[0]?.['pod_photo_sha256'])).toMatch(/^[0-9a-f]{64}$/);
			expect(podRows[1]).toMatchObject({
				do_reference: 'DO-WA-102',
				status: 'delivered',
				pod_verification_status: 'duplicate_photo',
				pod_photo_sha256: podRows[0]?.['pod_photo_sha256']
			});

			const logMessages = [
				{
					id: 'syn-dvir',
					channel: whatsapp,
					kind: 'whatsapp' as const,
					text: 'Pre-trip check SYNPLATE77 brake hose cracked'
				},
				{
					id: 'syn-maint',
					channel: emailConn,
					kind: 'email' as const,
					subject: 'Invoice INV-881 SYNPLATE77',
					text: 'Invoice INV-881 for SYNPLATE77 brake hose repair $420'
				},
				{
					id: 'syn-fuel',
					channel: whatsapp,
					kind: 'whatsapp' as const,
					text: 'SYNPLATE77 pumped 55L $145 odo 12500'
				},
				{
					id: 'syn-inc',
					channel: emailConn,
					kind: 'email' as const,
					subject: 'Traffic Summons TP-7701',
					text: 'Traffic summons TP-7701 for SYNPLATE77 $150'
				}
			];
			for (const entry of logMessages) {
				yield* t.receive(
					entry.channel,
					entry.kind === 'email'
						? {
								id: entry.id,
								thread: `${entry.id}-thread`,
								sent_at: t.clock.now(),
								from: { address: 'workshop@fleet.test', name: 'Jurong Workshop' },
								subject: entry.subject,
								text: entry.text,
								attachments: []
							}
						: {
								id: entry.id,
								thread: `${entry.id}-thread`,
								sent_at: t.clock.now(),
								from: { handle: '6581112233@s.whatsapp.net', name: 'Rajesh' },
								text: entry.text,
								attachments: []
							}
				);
				t.clock.advance('2s');
				yield* t.run_due();
			}

			const filedLogs = (yield* admin.query.vehicle_logs({
				name: 'row',
				where: { vehicle_id: { eq: intakeVehId } }
			})).rows;
			expect(filedLogs.map((l) => l['kind']).sort()).toEqual([
				'fuel',
				'incident',
				'inspection',
				'maintenance'
			]);
			expect(filedLogs.every((l) => l['source_message_id'] !== null)).toBe(true);
			expect(
				(yield* admin.query.vehicles({
					name: 'row',
					where: { id: { eq: intakeVehId } }
				})).rows[0]?.['status']
			).toBe('maintenance');

			yield* t.receive(whatsapp, {
				id: 'syn-unm-1',
				thread: '6581112233@s.whatsapp.net',
				sent_at: t.clock.now(),
				from: { handle: '6581112233@s.whatsapp.net', name: 'Rajesh' },
				text: 'Delivered DO-MISSING-999 signed by Lee',
				attachments: []
			});
			yield* t.receive(whatsapp, {
				id: 'syn-unm-2',
				thread: '6581112233@s.whatsapp.net',
				sent_at: t.clock.now(),
				from: { handle: '6581112233@s.whatsapp.net', name: 'Rajesh' },
				text: 'Filled 45L diesel for UNKNOWN88 $120',
				attachments: []
			});
			t.clock.advance('2s');
			yield* t.run_due();

			const sendFail = (id: string) =>
				t.receive(whatsapp, {
					id,
					thread: '6590009999@s.whatsapp.net',
					sent_at: t.clock.now(),
					from: { handle: '6590009999@s.whatsapp.net', name: 'Depot Desk' },
					text: `Synthetic note ${id}`,
					attachments: []
				});
			for (const id of ['syn-burst-1', 'syn-burst-2', 'syn-burst-3']) yield* sendFail(id);
			t.clock.advance('2s');
			yield* t.run_due();

			const unmatchedAlerts = (yield* admin.query.fleet_alerts({
				name: 'row',
				where: { driver_id: { eq: waDriverId }, alert_type: { eq: 'delivery_exception' } }
			})).rows;
			expect(unmatchedAlerts).toHaveLength(2);
			expect(unmatchedAlerts.some((a) => String(a['summary']).includes('DO-MISSING-999'))).toBe(
				true
			);
			expect(unmatchedAlerts.some((a) => String(a['summary']).includes('UNKNOWN88'))).toBe(true);

			const intakeAlerts = Effect.fnUntraced(function* () {
				return (yield* admin.query.fleet_alerts({
					name: 'row',
					where: { alert_type: { eq: 'message_intake' } }
				})).rows;
			});
			const [raised] = yield* intakeAlerts();
			expect(raised).toMatchObject({ status: 'open', occurrence_count: 3 });

			const settleIntake = Effect.fnUntraced(function* (status: 'acknowledged' | 'resolved') {
				const open = (yield* intakeAlerts()).find((a) => a['status'] !== 'resolved');
				if (open === undefined) throw new Error('Expected open message_intake alert');
				yield* admin.update.fleet_alerts([
					{
						target: { id: fixtureId('fleet_alerts', open.id), revision: open.revision },
						set: { status }
					}
				]);
			});
			yield* settleIntake('acknowledged');
			yield* sendFail('syn-burst-4');
			t.clock.advance('2s');
			yield* t.run_due();
			expect(yield* intakeAlerts()).toMatchObject([
				{ status: 'acknowledged', occurrence_count: 4 }
			]);

			yield* settleIntake('resolved');
			yield* sendFail('syn-burst-5');
			t.clock.advance('2s');
			yield* t.run_due();
			expect((yield* intakeAlerts()).map((r) => [r['status'], r['occurrence_count']])).toEqual(
				expect.arrayContaining([
					['resolved', 4],
					['open', 1]
				])
			);

			yield* t.db.write({
				text: `INSERT INTO sys_user (id, email, name, kind, admin, team) VALUES ('syn-desk', 'desk@fleet.test', 'Desk', 'staff', false, 'dispatch_test')`,
				params: []
			});
			const licDriverId = committed(
				yield* configAdmin.create.drivers([
					{
						employee_code: 'SYN-D-LIC',
						full_name: 'Synthetic Licence Holder',
						license_expiry: PlainDate.make('2026-06-25')
					}
				])
			).of('drivers').id;
			for (let pass = 0; pass < 2; pass++) {
				expect((yield* dispatcher.run('check_fleet_health', {}, JobResult)).kind).toBe('committed');
				yield* t.run_due();
			}
			const licAlerts = (yield* dispatcher.query.fleet_alerts({
				name: 'row',
				where: { alert_type: { eq: 'compliance_expiry' }, driver_id: { eq: licDriverId } }
			})).rows;
			expect(licAlerts).toHaveLength(1);
			expect(licAlerts[0]?.['vehicle_id']).toBeNull();
			const [told] = yield* t.db.read([
				{ text: `SELECT link FROM sys_notification WHERE member = 'syn-desk'`, params: [] }
			]);
			expect(told?.rows).toEqual([{ link: { model: 'fleet_alerts', id: licAlerts[0]?.['id'] } }]);

			const sumVeh = committed(
				yield* configAdmin.create.vehicles([
					{
						registration_no: 'SYNSUM01',
						vehicle_name: 'Summons Lorry',
						transponder_id: 'SYN-XPDR-SUM',
						driver_id: currentDriver
					}
				])
			).of('vehicles');
			const leg = (driver: Id<'drivers'>, day: number) => ({
				title: `Run ${day}`,
				vehicle_id: sumVeh.id,
				driver_id: driver,
				origin_name: 'Depot',
				origin_location: { lat: 1.32, lng: 103.65 },
				destination_name: 'Hub',
				destination_location: { lat: 1.37, lng: 103.99 },
				planned_departure: Instant.unsafe(`2026-05-${String(day).padStart(2, '0')}T08:00:00.000Z`),
				planned_arrival: Instant.unsafe(`2026-05-${String(day).padStart(2, '0')}T09:30:00.000Z`)
			});
			const histRoutes = yield* dispatcher.create.routes([
				leg(earlyDriver, 1),
				...Array.from({ length: 25 }, (_, i) => leg(currentDriver, i + 2))
			]);
			const summonsRouteId = committed(histRoutes).of('routes').id;
			const summonsLog = committed(
				yield* dispatcher.create.vehicle_logs([
					{
						kind: 'incident',
						vehicle_id: sumVeh.id,
						occurred_at: Instant.make('2026-05-01T08:45:00.000Z'),
						summary: 'Late camera summons',
						details: {
							kind: 'incident',
							incident_type: 'traffic_summons',
							reference_no: 'SYN-TP-1'
						}
					}
				])
			).of('vehicle_logs');
			const sumLogRow = (yield* dispatcher.query.vehicle_logs({
				name: 'row',
				where: { id: { eq: summonsLog.id } }
			})).rows[0];
			expect(sumLogRow?.['driver_id']).toBe(earlyDriver);
			expect(sumLogRow?.['route_id']).toBe(summonsRouteId);

			const writeRuns = Effect.map(
				t.db.rows(Schema.Struct({ n: Schema.Number }), {
					text: "SELECT count(*)::int AS n FROM sys_run WHERE automation = 'check_fleet_health' AND cause = 'write'",
					params: []
				}),
				(rows) => rows[0]?.n ?? 0
			);
			const baseWriteRuns = yield* writeRuns;

			svcVehicle = committed(
				yield* dispatcher.update.vehicles([{ target: svcVehicle, set: { odometer_km: '19900.0' } }])
			).of('vehicles');
			yield* t.run_due();
			expect(yield* writeRuns).toBe(baseWriteRuns + 1);

			svcVehicle = committed(
				yield* dispatcher.update.vehicles([{ target: svcVehicle, set: { odometer_km: '19950.0' } }])
			).of('vehicles');
			yield* t.run_due();
			expect(yield* writeRuns).toBe(baseWriteRuns + 1);

			const [svcAlert] = (yield* dispatcher.query.fleet_alerts({
				name: 'row',
				where: { vehicle_id: { eq: svcVehicle.id }, alert_type: { eq: 'maintenance_due' } }
			})).rows;
			if (svcAlert === undefined) throw new Error('Expected maintenance_due alert');
			yield* dispatcher.update.fleet_alerts([
				{ target: { id: svcAlert.id, revision: svcAlert.revision }, set: { status: 'resolved' } }
			]);
			svcVehicle = committed(
				yield* dispatcher.update.vehicles([
					{ target: svcVehicle, set: { next_service_km: '34950.0' } }
				])
			).of('vehicles');
			svcVehicle = committed(
				yield* dispatcher.update.vehicles([{ target: svcVehicle, set: { odometer_km: '34500.0' } }])
			).of('vehicles');
			yield* t.run_due();
			expect(yield* writeRuns).toBe(baseWriteRuns + 2);
		}).pipe(Effect.scoped)
);
