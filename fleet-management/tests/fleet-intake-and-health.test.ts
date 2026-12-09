import { Effect, Schema } from 'effect';
import { fileURLToPath } from 'node:url';
import { expect, it } from '@effect/vitest';
import { Instant, PlainDate, type Id } from '@norbital-ai/fuselage';
import { JobResult } from '@norbital-ai/fuselage-cli/test';
import { recordOf, rowsOf, workspace as acquireWorkspace } from './test-runtime.js';

const root = fileURLToPath(new URL('..', import.meta.url));

const answer = (output: object) => ({
	content: JSON.stringify(output),
	tool_calls: [],
	finish: 'stop' as const,
	usage: { input: 0, output: 0 }
});

it.effect(
	'sends each inbound fleet message to AI once: an ignored one is not re-sent when the next arrives, and no plate list rides along',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({
				root,
				now: '2026-06-15T09:00:00.000Z',
				fakes: {
					ai: {
						cassette: {
							default: [
								answer({ category: 'ignore', summary: 'Greeting' }),
								answer({ category: 'ignore', summary: 'Lunch plans' })
							]
						}
					}
				}
			});
			const admin = yield* t.as(t.admin);
			const setup = yield* admin.act({
				'sys_integration.create': [
					{ integration: 'whatsapp', name: 'Driver WhatsApp', owner: null }
				],
				'vehicles.create': [
					{
						registration_no: 'SYNPLATE77',
						vehicle_name: 'Synthetic Van',
						transponder_id: 'SYN-XPDR-077'
					}
				]
			});
			if (setup.kind !== 'committed') throw new Error('Setup failed');
			const whatsapp = recordOf(setup.records, 'sys_integration').id;

			yield* t.receive(whatsapp, {
				id: 'syn-wa-1',
				thread: '6580007001@s.whatsapp.net',
				sent_at: t.clock.now(),
				from: { handle: '6580007001@s.whatsapp.net', name: 'Driver One' },
				text: 'Good morning team',
				attachments: []
			});
			t.clock.advance('2s');
			expect((yield* t.run_due()).failed).toEqual([]);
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
			expect((yield* t.run_due()).failed).toEqual([]);

			// the second run classifies only the message that started it
			expect(t.fakes.ai?.requests).toHaveLength(2);
			expect(t.fakes.ai?.remaining()).toEqual({ default: 0 });
			expect(JSON.stringify(t.fakes.ai?.requests)).not.toContain('SYNPLATE77');
		}).pipe(Effect.scoped)
);

it.effect("raises a driver's licence alert on the driver alone, once, never on some vehicle", () =>
	Effect.gen(function* () {
		const t = yield* acquireWorkspace({ root, now: '2026-06-15T09:00:00.000Z' });
		const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));
		const configAdmin = yield* t.as(
			t.member(['fleet_read', 'fleet_operations', 'fleet_configuration'])
		);
		const setup = yield* configAdmin.act({
			'drivers.create': [
				{
					employee_code: 'SYN-D-LIC',
					full_name: 'Synthetic Licence Holder',
					license_expiry: PlainDate.make('2026-06-25')
				}
			],
			'vehicles.create': [
				{
					registration_no: 'SYNLIC01',
					vehicle_name: 'Unassigned Lorry',
					transponder_id: 'SYN-XPDR-LIC'
				}
			]
		});
		if (setup.kind !== 'committed') throw new Error('Setup failed');
		const driverId = recordOf(setup.records, 'drivers').id;

		for (let pass = 0; pass < 2; pass++) {
			const run = yield* dispatcher.run('check_fleet_health', {}, JobResult);
			expect(run.kind).toBe('committed');
			expect((yield* t.run_due()).failed).toEqual([]);
		}

		const alerts = rowsOf(
			yield* dispatcher.query({
				fleet_alerts: {
					where: { alert_type: { eq: 'compliance_expiry' }, driver_id: { eq: driverId } },
					fields: ['vehicle_id', 'driver_id']
				}
			}),
			'fleet_alerts'
		);
		expect(alerts).toHaveLength(1);
		expect(alerts[0]?.['vehicle_id']).toBeNull();
	}).pipe(Effect.scoped)
);

it.effect(
	'blames a late summons on the driver whose route covered it, however many routes the vehicle ran since',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({ root, now: '2026-06-15T09:00:00.000Z' });
			const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));
			const configAdmin = yield* t.as(
				t.member(['fleet_read', 'fleet_operations', 'fleet_configuration'])
			);
			const people = yield* configAdmin.act({
				'drivers.create': [
					{ employee_code: 'SYN-D-EARLY', full_name: 'Early Driver' },
					{ employee_code: 'SYN-D-NOW', full_name: 'Current Driver' }
				]
			});
			if (people.kind !== 'committed') throw new Error('Drivers failed');
			const earlyDriver = recordOf(people.records, 'drivers', 0).id;
			const currentDriver = recordOf(people.records, 'drivers', 1).id;

			const vehicle = yield* dispatcher.act({
				'vehicles.create': [
					{
						registration_no: 'SYNSUM01',
						vehicle_name: 'Summons Lorry',
						transponder_id: 'SYN-XPDR-SUM',
						driver_id: currentDriver
					}
				]
			});
			if (vehicle.kind !== 'committed') throw new Error('Vehicle failed');
			const vehicleId = recordOf(vehicle.records, 'vehicles').id;

			const leg = (driver: typeof earlyDriver, day: number) => ({
				title: `Run ${day}`,
				vehicle_id: vehicleId,
				driver_id: driver,
				origin_name: 'Depot',
				origin_location: { lat: 1.32, lng: 103.65 },
				destination_name: 'Hub',
				destination_location: { lat: 1.37, lng: 103.99 },
				planned_departure: Instant.unsafe(`2026-05-${String(day).padStart(2, '0')}T08:00:00.000Z`),
				planned_arrival: Instant.unsafe(`2026-05-${String(day).padStart(2, '0')}T09:30:00.000Z`)
			});
			// the summons' route, then more later routes than a "latest N routes" read would hold
			const routes = yield* dispatcher.act({
				'routes.create': [
					leg(earlyDriver, 1),
					...Array.from({ length: 25 }, (_, i) => leg(currentDriver, i + 2))
				]
			});
			if (routes.kind !== 'committed') throw new Error('Routes failed');
			const summonsRoute = recordOf(routes.records, 'routes', 0).id;

			const summons = yield* dispatcher.act({
				'vehicle_logs.create': [
					{
						kind: 'incident',
						vehicle_id: vehicleId,
						occurred_at: Instant.make('2026-05-01T08:45:00.000Z'),
						summary: 'Late camera summons',
						details: {
							kind: 'incident',
							incident_type: 'traffic_summons',
							reference_no: 'SYN-TP-1'
						}
					}
				]
			});
			if (summons.kind !== 'committed') throw new Error('Summons failed');

			const logs = rowsOf(
				yield* dispatcher.query({
					vehicle_logs: {
						where: { id: { eq: recordOf(summons.records, 'vehicle_logs').id } },
						fields: ['driver_id', 'route_id']
					}
				}),
				'vehicle_logs'
			);
			expect(logs[0]?.['driver_id']).toBe(earlyDriver);
			expect(logs[0]?.['route_id']).toBe(summonsRoute);
		}).pipe(Effect.scoped)
);

it.effect(
	'checks service the moment a vehicle comes due, once; not again while it stays due; again once serviced and due anew',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({ root, now: '2026-06-15T09:00:00.000Z' });
			const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));
			const writeRuns = Effect.map(
				t.db.rows(Schema.Struct({ n: Schema.Number }), {
					text: "SELECT count(*)::int AS n FROM sys_run WHERE automation = 'check_fleet_health' AND cause = 'write'",
					params: []
				}),
				(rows) => rows[0]?.n
			);
			const serviceAlerts = Effect.map(
				dispatcher.query({
					fleet_alerts: {
						where: { alert_type: { eq: 'maintenance_due' } },
						fields: ['revision', 'vehicle_id', 'status', 'summary'],
						order_by: { recorded_at: 'asc' }
					}
				}),
				(answer) => rowsOf(answer, 'fleet_alerts')
			);
			const move = Effect.fnUntraced(function* (
				vehicle: { readonly id: Id<'vehicles'>; readonly revision: number },
				set: { readonly odometer_km?: string; readonly next_service_km?: string }
			) {
				const moved = yield* dispatcher.act({ 'vehicles.update': [{ target: vehicle, set }] });
				if (moved.kind !== 'committed') throw new Error('Vehicle update failed');
				return recordOf(moved.records, 'vehicles');
			});

			const created = yield* dispatcher.act({
				'vehicles.create': [
					{
						registration_no: 'SYNSVC01',
						vehicle_name: 'Service Lorry',
						transponder_id: 'SYN-XPDR-SVC',
						odometer_km: '19000.0',
						next_service_km: '20300.0'
					}
				]
			});
			if (created.kind !== 'committed') throw new Error('Vehicle failed');
			let vehicle = recordOf(created.records, 'vehicles');
			expect(yield* t.quiet('check_fleet_health')).toBe(true);

			// within 500 km of the next service: due now, checked now
			vehicle = yield* move(vehicle, { odometer_km: '19900.0' });
			expect(yield* t.quiet('check_fleet_health')).toBe(false);
			expect((yield* t.run_due()).failed).toEqual([]);
			expect((yield* serviceAlerts).map((a) => [a['vehicle_id'], a['status']])).toEqual([
				[vehicle.id, 'open']
			]);

			// still due: another odometer write starts nothing
			vehicle = yield* move(vehicle, { odometer_km: '19950.0' });
			expect(yield* t.quiet('check_fleet_health')).toBe(true);
			expect(yield* writeRuns).toBe(1);

			// serviced: the alert is resolved and the next service moves out of reach
			const [open] = yield* serviceAlerts;
			if (open === undefined) throw new Error('Expected the service alert');
			const resolved = yield* dispatcher.act({
				'fleet_alerts.update': [
					{
						target: recordOf(
							[
								{
									model: 'fleet_alerts',
									id: String(open['id']),
									revision: Number(open['revision'])
								}
							],
							'fleet_alerts'
						),
						set: { status: 'resolved' }
					}
				]
			});
			if (resolved.kind !== 'committed') throw new Error('Resolve failed');
			vehicle = yield* move(vehicle, { next_service_km: '34950.0' });
			expect(yield* t.quiet('check_fleet_health')).toBe(true);

			// due again: checked again, a new alert
			vehicle = yield* move(vehicle, { odometer_km: '34500.0' });
			expect(yield* t.quiet('check_fleet_health')).toBe(false);
			expect((yield* t.run_due()).failed).toEqual([]);
			expect(yield* writeRuns).toBe(2);
			expect((yield* serviceAlerts).map((a) => a['status']).sort()).toEqual(['open', 'resolved']);
		}).pipe(Effect.scoped)
);
