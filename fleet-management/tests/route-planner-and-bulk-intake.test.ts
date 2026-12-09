import { Effect, Schema } from 'effect';
import { fileURLToPath } from 'node:url';
import { expect, it } from '@effect/vitest';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import type { TestOptions } from '@norbital-ai/fuselage-cli/test';
import { buildPodReceiptHtml } from '../src/data/model/routes/deliveries/pod-pdf.js';
import { readStopLines } from '../src/app/operations/bulk-stops.js';
import { MAX_STOPS_PER_RUN, planRuns, runTimes } from '../src/lib/planner.js';
import { fixtureId, recordOf, rowsOf, workspace as acquireWorkspace } from './test-runtime.js';

const root = fileURLToPath(new URL('..', import.meta.url));

const Planned = Schema.Struct({
	routes: Schema.Number,
	stops: Schema.Number,
	stops_left: Schema.Number,
	shortest_minutes: Schema.Number,
	longest_minutes: Schema.Number,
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

const DEPOT = { lat: 1.3521, lng: 103.8198 };

it('plans balanced runs by place', () => {
	const crews = [
		{ id: 'v1', origin: DEPOT },
		{ id: 'v2', origin: DEPOT }
	];
	// 3 west stops + 3 east stops interleaved
	const stops = [
		{ id: 'w1', location: { lat: 1.33, lng: 103.65 } },
		{ id: 'e1', location: { lat: 1.35, lng: 103.95 } },
		{ id: 'w2', location: { lat: 1.34, lng: 103.68 } },
		{ id: 'e2', location: { lat: 1.36, lng: 103.98 } },
		{ id: 'w3', location: { lat: 1.32, lng: 103.7 } },
		{ id: 'e3', location: { lat: 1.34, lng: 103.92 } }
	];
	const runs = planRuns(crews, stops);

	// the west and the east each make a run, balanced
	expect(runs.map((run) => run.stops.map((stop) => stop.id).sort())).toEqual(
		expect.arrayContaining([
			['e1', 'e2', 'e3'],
			['w1', 'w2', 'w3']
		])
	);
	const minutes = runs.map((run) => runTimes(run.legs).minutes);
	expect(Math.min(...minutes) / Math.max(...minutes)).toBeGreaterThanOrEqual(0.7);
	// every stop is reached after the one before it
	for (const { legs, stops: made } of runs) {
		const { arrivals } = runTimes(legs);
		expect(arrivals).toHaveLength(made.length);
		expect(arrivals).toEqual([...arrivals].sort((x, y) => x - y));
	}
});

it('gives a stop to the vehicle nearest it, and a run no more stops than a route holds', () => {
	const near = planRuns(
		[
			{ id: 'far', origin: { lat: 1.3, lng: 103.6 } },
			{ id: 'near', origin: { lat: 1.36, lng: 103.98 } }
		],
		[{ location: { lat: 1.36, lng: 103.97 } }]
	);
	expect(near.map((run) => run.crew.id)).toEqual(['near']);

	// a large plan: each stop on exactly one run
	const grid = Array.from({ length: 300 }, (_, i) => ({
		id: i,
		location: { lat: 1.25 + (i % 17) * 0.01, lng: 103.65 + (i % 31) * 0.011 }
	}));
	const crews = Array.from({ length: 3 }, (_, i) => ({ id: i, origin: DEPOT }));
	const runs = planRuns(crews, grid);
	const planned = runs.flatMap((run) => run.stops.map((stop) => stop.id));
	expect(planned.sort((x, y) => x - y)).toEqual(grid.map((stop) => stop.id));
	for (const run of runs) expect(run.stops.length).toBeLessThanOrEqual(MAX_STOPS_PER_RUN);
});

it('reads a pasted list of stops, and leaves what it cannot read', () => {
	const lines = readStopLines(
		[
			'consignee|address|qty|do',
			'Alpha Co | 10 Marina Blvd | 5 | DO-100',
			'Beta Yard, 22 Tuas Ave, Block 4, 1.3206, 103.6368',
			'Gamma Site @1.3500,103.9000',
			'15 Orchard Rd, Singapore 238841',
			'Delta Co\t8 Shenton Way\t2\t\t1.2789, 103.8536',
			'',
			'Echo Co | 1 Fusionopolis | many | DO-200',
			'Foxtrot, Nowhere, 95.5, 103.8'
		].join('\n')
	);
	expect(lines.map(({ stop }) => stop)).toEqual([
		{
			consignee_name: 'Alpha Co',
			address: '10 Marina Blvd',
			ordered_qty: '5.00',
			do_reference: 'DO-100',
			location: null
		},
		{
			consignee_name: 'Beta Yard',
			address: '22 Tuas Ave, Block 4',
			ordered_qty: '1.00',
			do_reference: null,
			location: { lat: 1.3206, lng: 103.6368 }
		},
		{
			consignee_name: 'Gamma Site',
			address: 'Gamma Site',
			ordered_qty: '1.00',
			do_reference: null,
			location: { lat: 1.35, lng: 103.9 }
		},
		{
			consignee_name: '15 Orchard Rd, Singapore 238841',
			address: '15 Orchard Rd, Singapore 238841',
			ordered_qty: '1.00',
			do_reference: null,
			location: null
		},
		{
			consignee_name: 'Delta Co',
			address: '8 Shenton Way',
			ordered_qty: '2.00',
			do_reference: null,
			location: { lat: 1.2789, lng: 103.8536 }
		},
		// a quantity that is not one, and coordinates that are nowhere
		null,
		null
	]);
	expect(lines.at(-1)?.line).toBe('Foxtrot, Nowhere, 95.5, 103.8');
});

it.effect(
	'plans balanced routes across compliant drivers, supports re-planning, imports bulk CSV stops, and handles issue re-queueing',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({
				root,
				now: '2026-06-15T08:00:00.000Z'
			});
			const viewer = yield* t.as(t.member(['fleet_read']));
			const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));
			const admin = yield* t.as(
				t.member(['fleet_read', 'fleet_operations', 'fleet_configuration'])
			);

			// Viewer cannot invoke route planning
			const viewerDenied = yield* viewer.run('plan_routes', {}, Planned).pipe(Effect.flip);
			expect(viewerDenied._tag).toBe('ActRefused');

			// Setup 2 compliant vehicles + 1 maintenance vehicle (must be excluded) + 2 compliant drivers + depot
			const setup = yield* admin.act({
				'geofences.create': [
					{
						code: 'SYN-DEPOT',
						name: 'Central Depot',
						zone_type: 'depot',
						shape: 'circle',
						center: { lat: 1.3521, lng: 103.8198 },
						radius_m: 300,
						active: true
					}
				],
				'drivers.create': [
					{
						employee_code: 'SYN-P-01',
						full_name: 'Alex Lim',
						license_class: 'class_4',
						license_expiry: PlainDate.make('2028-01-01'),
						status: 'active'
					},
					{
						employee_code: 'SYN-P-02',
						full_name: 'Bala Nair',
						license_class: 'class_4',
						license_expiry: PlainDate.make('2028-01-01'),
						status: 'active'
					}
				]
			});
			if (setup.kind !== 'committed') throw new Error('Setup failed');
			const drv1 = recordOf(setup.records, 'drivers', 0).id;
			const drv2 = recordOf(setup.records, 'drivers', 1).id;

			const vehSetup = yield* dispatcher.act({
				'vehicles.create': [
					{
						registration_no: 'SYN-PL-1',
						vehicle_name: 'Planner Van 1',
						vehicle_type: 'van',
						transponder_id: 'XP-PL-1',
						driver_id: drv1,
						required_license_class: 'class_3',
						insurance_expiry: PlainDate.make('2028-01-01'),
						road_tax_expiry: PlainDate.make('2028-01-01'),
						inspection_expiry: PlainDate.make('2028-01-01'),
						last_location: { lat: 1.3521, lng: 103.8198 }
					},
					{
						registration_no: 'SYN-PL-2',
						vehicle_name: 'Planner Van 2',
						vehicle_type: 'van',
						transponder_id: 'XP-PL-2',
						driver_id: drv2,
						required_license_class: 'class_3',
						insurance_expiry: PlainDate.make('2028-01-01'),
						road_tax_expiry: PlainDate.make('2028-01-01'),
						inspection_expiry: PlainDate.make('2028-01-01'),
						last_location: { lat: 1.3521, lng: 103.8198 }
					},
					{
						registration_no: 'SYN-PL-M',
						vehicle_name: 'Grounded Van',
						vehicle_type: 'van',
						transponder_id: 'XP-PL-M',
						status: 'maintenance',
						required_license_class: 'class_3'
					}
				]
			});
			if (vehSetup.kind !== 'committed') throw new Error('Vehicle setup failed');
			const maintVehId = recordOf(vehSetup.records, 'vehicles', 2).id;

			// 0 stops -> refused cleanly
			const noStops = yield* dispatcher.run('plan_routes', {}, Planned).pipe(Effect.flip);
			expect(noStops._tag).toBe('ActRefused');

			// Bulk import 4 unrouted stops via deliveries.stops_csv sync
			const badCsv = [
				'consignee_name,address,lat,lng,ordered_qty',
				'Bad Stop,Nowhere,95,103.8,2'
			].join('\n');
			const badUp = yield* dispatcher.upload('deliveries.$import.stops_csv', {
				name: 'bad-stops.csv',
				mime: 'text/csv',
				bytes: new TextEncoder().encode(badCsv)
			});
			if (badUp.kind !== 'committed') throw new Error('Bad CSV upload failed');
			const badImp = yield* dispatcher.sync_control('deliveries', 'stops_csv', {
				mode: 'import',
				file: badUp.output.id
			});
			if (badImp.kind !== 'committed') throw new Error('Bad CSV import enqueue failed');
			yield* t.run_due();
			const badRun = yield* t.db.rows(Schema.Struct({ output: FileImportOutput }), {
				text: 'SELECT output FROM sys_run WHERE id = $1',
				params: [badImp.output.id]
			});
			expect(badRun[0]?.output.applied).toBe(false);
			expect(badRun[0]?.output.findings[0]?.field).toBe('lat');

			const goodCsv = [
				'consignee_name,address,lat,lng,ordered_qty,do_reference',
				'West Hub 1,10 Tuas Rd,1.3206,103.6368,3,DO-W1',
				'East Hub 1,20 Changi Rd,1.3550,103.9600,4,DO-E1',
				'West Hub 2,12 Jurong Rd,1.3350,103.6900,2,DO-W2',
				'East Hub 2,25 Tampines Ave,1.3480,103.9400,5,DO-E2'
			].join('\n');
			const goodUp = yield* dispatcher.upload('deliveries.$import.stops_csv', {
				name: 'morning-stops.csv',
				mime: 'text/csv',
				bytes: new TextEncoder().encode(goodCsv)
			});
			if (goodUp.kind !== 'committed') throw new Error('Good CSV upload failed');
			const goodImp = yield* dispatcher.sync_control('deliveries', 'stops_csv', {
				mode: 'import',
				file: goodUp.output.id
			});
			expect(goodImp.kind).toBe('committed');
			yield* t.run_due();

			const importedCount = rowsOf(
				yield* dispatcher.query({ deliveries: { fields: ['consignee_name'] } }),
				'deliveries'
			);
			expect(importedCount).toHaveLength(4);

			// the same file sent again adds nothing, and says which stops it skipped
			const again = yield* dispatcher.sync_control('deliveries', 'stops_csv', {
				mode: 'import',
				file: goodUp.output.id
			});
			if (again.kind !== 'committed') throw new Error('Second import enqueue failed');
			yield* t.run_due();
			const againRun = yield* t.db.rows(Schema.Struct({ output: FileImportOutput }), {
				text: 'SELECT output FROM sys_run WHERE id = $1',
				params: [again.output.id]
			});
			expect(againRun[0]?.output.findings.map((finding) => finding.severity)).toEqual(
				Array.from({ length: 4 }, () => 'warn')
			);
			expect(
				rowsOf(yield* dispatcher.query({ deliveries: { fields: [] } }), 'deliveries')
			).toHaveLength(4);

			// Plan the queue
			const planned = yield* dispatcher.run('plan_routes', {}, Planned);
			expect(planned).toMatchObject({ routes: 2, stops: 4, stops_left: 0 });
			expect(planned.shortest_minutes / planned.longest_minutes).toBeGreaterThanOrEqual(0.6);

			const afterPlan = yield* dispatcher.query({
				routes: { fields: ['status', 'vehicle_id', 'driver_id'] },
				deliveries: { fields: ['route_id', 'stop_sequence', 'consignee_name'] }
			});
			const routeRows = rowsOf(afterPlan, 'routes');
			expect(routeRows).toHaveLength(2);
			expect(routeRows.every((r) => r['status'] === 'planned')).toBe(true);
			expect(routeRows.every((r) => r['vehicle_id'] !== maintVehId)).toBe(true);
			const deliveryRows = rowsOf(afterPlan, 'deliveries');
			expect(deliveryRows.every((d) => d['route_id'] !== null)).toBe(true);

			// Add 1 more stop and re-plan all draft routes
			const extra = yield* dispatcher.act({
				'deliveries.create': [
					{
						consignee_name: 'Central Drop',
						address: '1 Raffles Pl',
						location: { lat: 1.284, lng: 103.851 },
						ordered_qty: '1.00'
					}
				]
			});
			if (extra.kind !== 'committed') throw new Error('Extra stop failed');

			const replanned = yield* dispatcher.run('plan_routes', { replan_planned: true }, Planned);
			expect(replanned).toMatchObject({ routes: 2, stops: 5 });

			const afterReplan = yield* dispatcher.query({
				routes: { fields: ['status'] }
			});
			// Draft routes were cleanly replaced (still 2 routes, not 4)
			expect(rowsOf(afterReplan, 'routes')).toHaveLength(2);

			// Failing a delivery raises an issue; re-queueing returns it to unrouted pending and resolves the issue
			const oneStop = rowsOf(
				yield* dispatcher.query({
					deliveries: {
						where: { consignee_name: { eq: 'Central Drop' } },
						fields: ['revision', 'status', 'route_id']
					}
				}),
				'deliveries'
			)[0];
			if (!oneStop) throw new Error('Missing Central Drop');
			const failAct = yield* dispatcher.act({
				'deliveries.update': [
					{
						target: {
							id: recordOf(extra.records, 'deliveries').id,
							revision: Number(oneStop['revision'])
						},
						set: { status: 'failed', failure_reason: 'site_closed' }
					}
				]
			});
			if (failAct.kind !== 'committed') throw new Error('Fail act failed');
			yield* t.run_due();

			const issues = rowsOf(
				yield* dispatcher.query({
					fleet_alerts: {
						where: { alert_type: { eq: 'delivery_exception' } },
						fields: ['revision', 'status', 'delivery_id']
					}
				}),
				'fleet_alerts'
			);
			expect(issues).toHaveLength(1);
			const issueRow = issues[0];
			if (!issueRow) throw new Error('Expected delivery_exception issue');
			const failedDelRef = recordOf(failAct.records, 'deliveries');

			const requeued = yield* dispatcher.act({
				'deliveries.update': [
					{
						target: failedDelRef,
						set: { status: 'pending', route_id: null, failure_reason: null }
					}
				],
				'fleet_alerts.update': [
					{
						target: {
							id: recordOf(
								[
									{
										model: 'fleet_alerts',
										id: String(issueRow['id']),
										revision: Number(issueRow['revision'])
									}
								],
								'fleet_alerts'
							).id,
							revision: Number(issueRow['revision'])
						},
						set: { status: 'resolved', resolution_notes: 'Returned to unrouted queue.' }
					}
				]
			});
			expect(requeued.kind).toBe('committed');
		}).pipe(Effect.scoped)
);

it.effect(
	'resolves completed-route POD PDF metadata (route, vehicle, driver) from nested delivery output and allows inline verify override on flagged delivered PODs',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({
				root,
				now: '2026-06-15T08:00:00.000Z'
			});
			const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));
			const admin = yield* t.as(
				t.member(['fleet_read', 'fleet_operations', 'fleet_configuration'])
			);

			const drvSetup = yield* admin.act({
				'drivers.create': [
					{
						employee_code: 'SYN-POD-DRV',
						full_name: 'Marcus Tan',
						license_class: 'class_4',
						license_expiry: PlainDate.make('2028-01-01'),
						status: 'active'
					}
				]
			});
			if (drvSetup.kind !== 'committed') throw new Error('Driver setup failed');
			const driverId = recordOf(drvSetup.records, 'drivers').id;

			const vehSetup = yield* dispatcher.act({
				'vehicles.create': [
					{
						registration_no: 'SYN-POD-99',
						vehicle_name: 'Completed Route Van',
						vehicle_type: 'van',
						transponder_id: 'XP-POD-99',
						driver_id: driverId,
						required_license_class: 'class_3',
						insurance_expiry: PlainDate.make('2028-01-01'),
						road_tax_expiry: PlainDate.make('2028-01-01'),
						inspection_expiry: PlainDate.make('2028-01-01'),
						last_location: { lat: 1.3521, lng: 103.8198 }
					}
				]
			});
			if (vehSetup.kind !== 'committed') throw new Error('Vehicle setup failed');
			const vehicleId = recordOf(vehSetup.records, 'vehicles').id;

			const routeCreate = yield* dispatcher.act({
				'routes.create': [
					{
						title: 'Completed East Run',
						vehicle_id: vehicleId,
						driver_id: driverId,
						origin_name: 'Depot',
						origin_location: { lat: 1.3521, lng: 103.8198 },
						destination_name: 'East Site',
						destination_location: { lat: 1.36, lng: 103.95 },
						planned_departure: Instant.make('2026-06-15T08:00:00.000Z'),
						planned_arrival: Instant.make('2026-06-15T10:00:00.000Z')
					}
				]
			});
			if (routeCreate.kind !== 'committed') throw new Error('Route create failed');
			let routeRef = recordOf(routeCreate.records, 'routes');

			const delCreate = yield* dispatcher.act({
				'deliveries.create': [
					{
						route_id: routeRef.id,
						stop_sequence: 1,
						do_reference: 'DO-COMP-01',
						consignee_name: 'Harbour East Trading',
						address: '88 Changi South Ave',
						location: { lat: 1.36, lng: 103.95 },
						ordered_qty: '5.00'
					}
				]
			});
			if (delCreate.kind !== 'committed') throw new Error('Delivery create failed');
			const delRef = recordOf(delCreate.records, 'deliveries');

			// Deliver off-site (>300m away) -> status=delivered, pod_verification_status=off_site
			const delivered = yield* dispatcher.act({
				'deliveries.update': [
					{
						target: delRef,
						set: {
							status: 'delivered',
							delivered_qty: '5.00',
							recipient_name: 'Site Clerk',
							pod_signed: true,
							pod_location: { lat: 1.375, lng: 103.95 }
						}
					}
				]
			});
			if (delivered.kind !== 'committed') throw new Error('Delivery capture failed');
			const deliveredRef = recordOf(delivered.records, 'deliveries');

			// Complete the route so it no longer appears in the active/planned routes query
			for (const nextStatus of ['dispatched', 'en_route', 'completed'] as const) {
				const step = yield* dispatcher.act({
					'routes.update': [{ target: routeRef, set: { status: nextStatus } }]
				});
				if (step.kind !== 'committed') throw new Error(`Route move ${nextStatus} failed`);
				routeRef = recordOf(step.records, 'routes');
			}

			// Query exactly as +board.page.svelte does
			const boardRes = yield* dispatcher.query({
				routes: {
					where: { status: { in: ['planned', 'dispatched', 'en_route'] } },
					fields: ['route_number', 'status']
				},
				deliveries: {
					where: { id: { eq: delRef.id } },
					fields: [
						'revision',
						'delivery_number',
						'do_reference',
						'consignee_name',
						'address',
						'ordered_qty',
						'delivered_qty',
						'status',
						'tracking_token',
						'recipient_name',
						'pod_signed',
						'pod_captured_at',
						'pod_distance_m',
						'pod_verification_status',
						'notes',
						'route_id'
					],
					route_id: {
						fields: ['route_number', 'title', 'status', 'vehicle_id', 'driver_id'],
						vehicle_id: { fields: ['registration_no'] },
						driver_id: { fields: ['full_name'] }
					}
				}
			});
			expect(rowsOf(boardRes, 'routes')).toHaveLength(0);

			const CompletedDeliveryRow = Schema.Struct({
				delivery_number: Schema.String,
				do_reference: Schema.NullOr(Schema.String),
				consignee_name: Schema.String,
				address: Schema.String,
				ordered_qty: Schema.String,
				delivered_qty: Schema.NullOr(Schema.String),
				status: Schema.Literals([
					'pending',
					'en_route',
					'arrived',
					'delivered',
					'partial',
					'failed'
				]),
				tracking_token: Schema.NullOr(Schema.String),
				recipient_name: Schema.NullOr(Schema.String),
				pod_signed: Schema.Boolean,
				pod_captured_at: Schema.NullOr(Schema.String),
				pod_distance_m: Schema.NullOr(Schema.Number),
				pod_verification_status: Schema.Literals([
					'pending',
					'verified',
					'off_site',
					'unsigned',
					'quantity_mismatch',
					'duplicate_photo'
				]),
				notes: Schema.NullOr(Schema.String),
				route_id: Schema.NullOr(
					Schema.Struct({
						route_number: Schema.String,
						title: Schema.String,
						status: Schema.String,
						vehicle_id: Schema.NullOr(Schema.Struct({ registration_no: Schema.String })),
						driver_id: Schema.NullOr(Schema.Struct({ full_name: Schema.String }))
					})
				)
			});

			const delRow = Schema.decodeUnknownSync(CompletedDeliveryRow)(
				rowsOf(boardRes, 'deliveries')[0]
			);
			expect(delRow.pod_verification_status).toBe('off_site');
			expect(delRow.route_id?.status).toBe('completed');
			expect(delRow.route_id?.route_number).toMatch(/^RTE-/);
			expect(delRow.route_id?.vehicle_id?.registration_no).toBe('SYN-POD-99');
			expect(delRow.route_id?.driver_id?.full_name).toBe('Marcus Tan');

			const pdfHtml = buildPodReceiptHtml({
				delivery_number: delRow.delivery_number,
				do_reference: delRow.do_reference,
				tracking_token: delRow.tracking_token,
				consignee_name: delRow.consignee_name,
				address: delRow.address,
				ordered_qty: delRow.ordered_qty,
				delivered_qty: delRow.delivered_qty,
				status: delRow.status,
				recipient_name: delRow.recipient_name,
				pod_signed: delRow.pod_signed,
				pod_captured_at: delRow.pod_captured_at,
				pod_distance_m: delRow.pod_distance_m,
				pod_verification_status: delRow.pod_verification_status,
				route_number: delRow.route_id?.route_number ?? null,
				vehicle_reg: delRow.route_id?.vehicle_id?.registration_no ?? null,
				driver_name: delRow.route_id?.driver_id?.full_name ?? null,
				notes: delRow.notes
			});
			expect(pdfHtml).toContain(delRow.route_id?.route_number ?? '');
			expect(pdfHtml).toContain('SYN-POD-99');
			expect(pdfHtml).toContain('Marcus Tan');

			// Inline Verify / Override on flagged-but-delivered POD passes delivered_pod_locked
			const verified = yield* dispatcher.act({
				'deliveries.update': [
					{
						target: deliveredRef,
						set: { pod_verification_status: 'verified' }
					}
				]
			});
			expect(verified.kind).toBe('committed');
			const afterVerify = rowsOf(
				yield* dispatcher.query({
					deliveries: {
						where: { id: { eq: delRef.id } },
						fields: ['status', 'pod_verification_status']
					}
				}),
				'deliveries'
			);
			expect(afterVerify[0]?.['pod_verification_status']).toBe('verified');
		}).pipe(Effect.scoped)
);

const http: NonNullable<TestOptions['providers']>[number] = {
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

/** Two vehicles, each with its own driver, and a depot to leave from. */
const twoCrews = Effect.fnUntraced(function* () {
	const t = yield* acquireWorkspace({ root, now: '2026-06-15T08:00:00.000Z', providers: [http] });
	const admin = yield* t.as(t.member(['fleet_read', 'fleet_operations', 'fleet_configuration']));
	const drivers = yield* admin.act({
		'drivers.create': ['Alex Lim', 'Bala Nair'].map((full_name, i) => ({
			employee_code: `SYN-C-${i}`,
			full_name,
			license_class: 'class_4' as const
		}))
	});
	if (drivers.kind !== 'committed') throw new Error('Drivers failed');
	const vehicles = yield* admin.act({
		'vehicles.create': [0, 1].map((i) => ({
			registration_no: `SYN-C-${i}`,
			vehicle_name: `Crew Van ${i}`,
			transponder_id: `XP-C-${i}`,
			driver_id: recordOf(drivers.records, 'drivers', i).id,
			last_location: DEPOT
		}))
	});
	if (vehicles.kind !== 'committed') throw new Error('Vehicles failed');
	return {
		t,
		dispatcher: yield* t.as(t.member(['fleet_read', 'fleet_operations'])),
		vehicles: [0, 1].map((i) => recordOf(vehicles.records, 'vehicles', i).id)
	};
});

const stopAt = (i: number) => ({
	consignee_name: `Site ${i}`,
	address: `${i} Synthetic Rd`,
	location: { lat: 1.3 + (i % 10) * 0.01, lng: 103.7 + (i % 20) * 0.01 }
});

const StopRow = Schema.Struct({
	status: Schema.String,
	route_id: Schema.NullOr(Schema.String)
});
const RouteRow = Schema.Struct({
	id: Schema.String,
	revision: Schema.Number,
	status: Schema.String,
	title: Schema.String,
	vehicle_id: Schema.String
});

it.effect(
	'plans only what is free: a vehicle holding a route gets no second one, and a re-plan leaves a route it did not plan',
	() =>
		Effect.gen(function* () {
			const { dispatcher, vehicles } = yield* twoCrews();
			const routes = Effect.fnUntraced(function* () {
				const read = yield* dispatcher.query({
					routes: { fields: ['revision', 'status', 'title', 'vehicle_id'] }
				});
				return rowsOf(read, 'routes').map((row) => Schema.decodeUnknownSync(RouteRow)(row));
			});
			const [first] = vehicles;
			if (first === undefined) throw new Error('No vehicle');
			yield* dispatcher.act({
				'routes.create': [
					{
						title: 'Standing yard transfer',
						vehicle_id: first,
						origin_name: 'Yard',
						origin_location: DEPOT,
						destination_name: 'Port',
						destination_location: { lat: 1.26, lng: 103.82 },
						planned_departure: Instant.make('2026-06-16T08:00:00.000Z'),
						planned_arrival: Instant.make('2026-06-16T10:00:00.000Z')
					}
				]
			});

			yield* dispatcher.act({ 'deliveries.create': [stopAt(1), stopAt(2)] });
			expect(yield* dispatcher.run('plan_routes', {}, Planned)).toMatchObject({
				routes: 1,
				stops: 2
			});
			const [planned] = (yield* routes()).filter((r) => r.title !== 'Standing yard transfer');
			expect(planned?.vehicle_id).not.toBe(first);

			// both vehicles now hold a route
			yield* dispatcher.act({ 'deliveries.create': [stopAt(3)] });
			const none = yield* dispatcher.run('plan_routes', {}, Planned).pipe(Effect.flip);
			expect(none._tag).toBe('ActRefused');

			// the draft is planned again with the new stop, leaving when asked; the standing route is not a draft of its own
			const departure = Instant.make('2026-06-16T01:00:00.000Z');
			expect(
				yield* dispatcher.run('plan_routes', { replan_planned: true, departure }, Planned)
			).toMatchObject({ routes: 1, stops: 3, stops_left: 0 });
			const after = yield* routes();
			expect(after).toHaveLength(2);
			expect(after.find((r) => r.title === 'Standing yard transfer')).toMatchObject({
				status: 'planned',
				vehicle_id: first
			});
			const departing = rowsOf(
				yield* dispatcher.query({
					routes: { where: { planned_departure: { eq: departure } }, fields: [] }
				}),
				'routes'
			);
			expect(departing.map((r) => r['id'])).toEqual([planned?.id]);
		}).pipe(Effect.scoped)
);

it.effect(
	'a route takes its stops out with it, and gives back the unmade ones when it is called off',
	() =>
		Effect.gen(function* () {
			const { dispatcher } = yield* twoCrews();
			const stops = Effect.fnUntraced(function* () {
				const read = yield* dispatcher.query({
					deliveries: { fields: ['status', 'route_id'], order_by: { consignee_name: 'asc' } }
				});
				return rowsOf(read, 'deliveries').map((row) => Schema.decodeUnknownSync(StopRow)(row));
			});
			/** Plans the queue on one vehicle, and dispatches it. */
			const dispatchPlan = Effect.fnUntraced(function* () {
				yield* dispatcher.run('plan_routes', { max_drivers: 1 }, Planned);
				const read = yield* dispatcher.query({
					routes: {
						where: { status: { eq: 'planned' } },
						fields: ['revision', 'status', 'title', 'vehicle_id']
					}
				});
				const [draft] = rowsOf(read, 'routes').map((row) =>
					Schema.decodeUnknownSync(RouteRow)(row)
				);
				if (draft === undefined) throw new Error('No draft');
				const sent = yield* dispatcher.act({
					'routes.update': [
						{
							target: { id: fixtureId('routes', draft.id), revision: draft.revision },
							set: { status: 'dispatched' }
						}
					]
				});
				if (sent.kind !== 'committed') throw new Error('Dispatch failed');
				return recordOf(sent.records, 'routes');
			});
			yield* dispatcher.act({ 'deliveries.create': [stopAt(1), stopAt(2)] });
			const route = yield* dispatchPlan();
			expect(yield* stops()).toEqual([
				{ status: 'en_route', route_id: route.id },
				{ status: 'en_route', route_id: route.id }
			]);

			// the first is made; the vehicle breaks down before the second
			const made = rowsOf(
				yield* dispatcher.query({
					deliveries: {
						where: { consignee_name: { eq: 'Site 1' } },
						fields: ['revision']
					}
				}),
				'deliveries'
			)[0];
			yield* dispatcher.act({
				'deliveries.update': [
					{
						target: {
							id: fixtureId('deliveries', String(made?.['id'])),
							revision: Number(made?.['revision'])
						},
						set: { status: 'delivered', recipient_name: 'Guard', pod_signed: true }
					}
				]
			});
			const current = rowsOf(
				yield* dispatcher.query({
					routes: { where: { id: { eq: route.id } }, fields: ['revision'] }
				}),
				'routes'
			)[0];
			const cancelled = yield* dispatcher.act({
				'routes.update': [
					{
						target: { id: route.id, revision: Number(current?.['revision']) },
						set: { status: 'cancelled' }
					}
				]
			});
			expect(cancelled.kind).toBe('committed');
			expect(yield* stops()).toEqual([
				{ status: 'delivered', route_id: route.id },
				{ status: 'pending', route_id: null }
			]);

			// dispatched again: it cannot be deleted from under its stops
			const again = yield* dispatchPlan();
			const refused = yield* dispatcher
				.act({ 'routes.delete': [{ target: again }] })
				.pipe(Effect.flip);
			expect(refused._tag).toBe('ActRefused');
			expect((yield* stops())[1]).toEqual({ status: 'en_route', route_id: again.id });
		}).pipe(Effect.scoped)
);

it.effect('plans what its vehicles can carry and leaves the rest queued', () =>
	Effect.gen(function* () {
		const { dispatcher } = yield* twoCrews();
		yield* dispatcher.act({
			'deliveries.create': Array.from({ length: 205 }, (_, i) => stopAt(i))
		});
		expect(yield* dispatcher.run('plan_routes', {}, Planned)).toMatchObject({
			routes: 2,
			stops: 2 * MAX_STOPS_PER_RUN,
			stops_left: 5
		});
		// a re-plan takes all of its stops or none
		const refused = yield* dispatcher
			.run('plan_routes', { replan_planned: true }, Planned)
			.pipe(Effect.flip);
		expect(refused._tag).toBe('ActRefused');
	}).pipe(Effect.scoped)
);

it.effect('a failed delivery back in the queue starts over', () =>
	Effect.gen(function* () {
		const { dispatcher } = yield* twoCrews();
		const created = yield* dispatcher.act({ 'deliveries.create': [stopAt(1)] });
		if (created.kind !== 'committed') throw new Error('Create failed');
		const failed = yield* dispatcher.act({
			'deliveries.update': [
				{
					target: recordOf(created.records, 'deliveries'),
					set: {
						status: 'failed',
						failure_reason: 'recipient_absent',
						pod_location: { lat: 1.4, lng: 103.9 }
					}
				}
			]
		});
		if (failed.kind !== 'committed') throw new Error('Fail failed');
		yield* dispatcher.act({
			'deliveries.update': [
				{
					target: recordOf(failed.records, 'deliveries'),
					set: { status: 'pending', route_id: null }
				}
			]
		});
		const [row] = rowsOf(
			yield* dispatcher.query({
				deliveries: {
					fields: [
						'status',
						'failure_reason',
						'pod_captured_at',
						'pod_location',
						'pod_distance_m',
						'delivered_qty'
					]
				}
			}),
			'deliveries'
		);
		expect(row).toMatchObject({
			status: 'pending',
			failure_reason: null,
			pod_captured_at: null,
			pod_location: null,
			pod_distance_m: null,
			delivered_qty: null
		});
	}).pipe(Effect.scoped)
);

const RoutesRequest = Schema.Struct({
	path: Schema.String,
	body: Schema.Struct({
		intermediates: Schema.Array(Schema.Unknown),
		departureTime: Schema.optional(Schema.String)
	})
});

it.effect('asks Google about the roads a plan drives, once a route, and plans without it', () =>
	Effect.gen(function* () {
		const { t, dispatcher } = yield* twoCrews();
		const admin = yield* t.as(t.admin);
		const connected = yield* admin.act({
			'sys_integration.create': [
				{ integration: 'google_routes', name: 'Google Routes', owner: null }
			]
		});
		if (connected.kind !== 'committed') throw new Error('Connection failed');
		yield* t.integrations.pair(recordOf(connected.records, 'sys_integration').id, {
			api_key: 'syn'
		});
		const asked: (typeof RoutesRequest.Type)[] = [];
		// every road takes ten minutes
		t.fakes.links.answer = (_instance, request) => {
			const ask = Schema.decodeUnknownSync(RoutesRequest)(request);
			asked.push(ask);
			return Effect.succeed({
				status: 200,
				body: {
					routes: [{ legs: [...ask.body.intermediates, null].map(() => ({ duration: '600s' })) }]
				}
			});
		};
		yield* dispatcher.act({
			'deliveries.create': Array.from({ length: 12 }, (_, i) => stopAt(i))
		});
		const departure = Instant.make('2026-06-16T01:00:00.000Z');
		const planned = yield* dispatcher.run('plan_routes', { departure }, Planned);
		expect(planned).toMatchObject({ routes: 2, stops: 12, used_google_routes: true });
		expect(asked).toHaveLength(2);
		expect(asked.map(({ path }) => path)).toEqual(
			Array.from({ length: 2 }, () => '/directions/v2:computeRoutes')
		);
		expect(asked.map(({ body }) => body.departureTime)).toEqual([departure, departure]);
		// its routes are timed by those roads: ten minutes to each stop, ten to unload
		const made = asked.map(({ body }) => body.intermediates.length + 1);
		expect(made.reduce((sum, count) => sum + count, 0)).toBe(12);
		expect(planned.longest_minutes).toBe(20 * Math.max(...made));
		expect(planned.shortest_minutes).toBe(20 * Math.min(...made));

		// more stops than Google takes at once are asked about a stretch at a time
		asked.length = 0;
		yield* dispatcher.act({
			'deliveries.create': Array.from({ length: 50 }, (_, i) => stopAt(i))
		});
		expect(
			yield* dispatcher.run('plan_routes', { replan_planned: true, max_drivers: 1 }, Planned)
		).toMatchObject({ routes: 1, stops: 62, longest_minutes: 1240, used_google_routes: true });
		expect(asked.map(({ body }) => body.intermediates.length + 1)).toEqual([26, 26, 10]);

		// Google refusing costs the traffic, never the plan
		t.fakes.links.answer = () => Effect.succeed({ status: 403, body: {} });
		expect(yield* dispatcher.run('plan_routes', { replan_planned: true }, Planned)).toMatchObject({
			routes: 2,
			stops: 62,
			used_google_routes: false
		});
	}).pipe(Effect.scoped)
);
