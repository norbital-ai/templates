import { Effect, Schema } from 'effect';
import { fileURLToPath } from 'node:url';
import { expect, it } from '@effect/vitest';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { committed, type TestOptions } from '@norbital-ai/fuselage-cli/test';
import { readStopLines } from '../src/app/operations/bulk-stops.js';
import { buildPodReceiptHtml } from '../src/data/model/routes/deliveries/pod-pdf.js';
import { MAX_STOPS_PER_RUN, planRuns, runTimes } from '../src/lib/planner.js';
import { fixtureId, recordOf, workspace as acquireWorkspace } from './test-runtime.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const DEPOT = { lat: 1.3521, lng: 103.8198 };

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

const RoutesRequest = Schema.Struct({
	path: Schema.String,
	body: Schema.Struct({
		intermediates: Schema.Array(Schema.Unknown),
		departureTime: Schema.optional(Schema.String)
	})
});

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

const stopAt = (i: number) => ({
	consignee_name: `Site ${i}`,
	address: `${i} Synthetic Rd`,
	location: { lat: 1.3 + (i % 10) * 0.01, lng: 103.7 + (i % 20) * 0.01 }
});

it('plans balanced runs by place, assigns nearest crew, caps per-run size, and parses pasted stop lists', () => {
	const crews = [
		{ id: 'v1', origin: DEPOT },
		{ id: 'v2', origin: DEPOT }
	];
	const stops = [
		{ id: 'w1', location: { lat: 1.33, lng: 103.65 } },
		{ id: 'e1', location: { lat: 1.35, lng: 103.95 } },
		{ id: 'w2', location: { lat: 1.34, lng: 103.68 } },
		{ id: 'e2', location: { lat: 1.36, lng: 103.98 } },
		{ id: 'w3', location: { lat: 1.32, lng: 103.7 } },
		{ id: 'e3', location: { lat: 1.34, lng: 103.92 } }
	];
	const runs = planRuns(crews, stops);
	expect(runs.map((run) => run.stops.map((stop) => stop.id).sort())).toEqual(
		expect.arrayContaining([
			['e1', 'e2', 'e3'],
			['w1', 'w2', 'w3']
		])
	);
	const minutes = runs.map((run) => runTimes(run.legs).minutes);
	expect(Math.min(...minutes) / Math.max(...minutes)).toBeGreaterThanOrEqual(0.7);

	const near = planRuns(
		[
			{ id: 'far', origin: { lat: 1.3, lng: 103.6 } },
			{ id: 'near', origin: { lat: 1.36, lng: 103.98 } }
		],
		[{ location: { lat: 1.36, lng: 103.97 } }]
	);
	expect(near.map((run) => run.crew.id)).toEqual(['near']);

	const grid = Array.from({ length: 300 }, (_, i) => ({
		id: i,
		location: { lat: 1.25 + (i % 17) * 0.01, lng: 103.65 + (i % 31) * 0.011 }
	}));
	const manyRuns = planRuns(
		Array.from({ length: 3 }, (_, i) => ({ id: i, origin: DEPOT })),
		grid
	);
	expect(manyRuns.flatMap((run) => run.stops.map((s) => s.id)).sort((a, b) => a - b)).toEqual(
		grid.map((s) => s.id)
	);
	for (const run of manyRuns) expect(run.stops.length).toBeLessThanOrEqual(MAX_STOPS_PER_RUN);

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
		null,
		null
	]);
});

it.effect(
	'handles bulk CSV stop dedupe (in-file and case-insensitive), balanced planning, standing route isolation, cancel/delete guards, re-queue reset, Google chunking/fallback, and completed-route POD override in one workspace',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({
				root,
				now: '2026-06-15T08:00:00.000Z',
				providers: [http]
			});
			const viewer = yield* t.as(t.member(['fleet_read']));
			const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));
			const admin = yield* t.as(
				t.member(['fleet_read', 'fleet_operations', 'fleet_configuration'])
			);

			expect((yield* viewer.run('plan_routes', {}, Planned).pipe(Effect.flip))._tag).toBe(
				'ActRefused'
			);
			expect((yield* dispatcher.run('plan_routes', {}, Planned).pipe(Effect.flip))._tag).toBe(
				'ActRefused'
			);

			const setup = yield* admin.transaction([
				admin.create.geofences([
					{
						code: 'SYN-DEPOT',
						name: 'Central Depot',
						zone_type: 'depot',
						shape: 'circle',
						center: DEPOT,
						radius_m: 300,
						active: true
					}
				]),
				admin.create.drivers([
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
				])
			]);
			if (setup.kind !== 'committed') throw new Error('Setup failed');
			const drv1 = recordOf(setup.records, 'drivers', 0).id;
			const drv2 = recordOf(setup.records, 'drivers', 1).id;

			const vehSetup = yield* dispatcher.create.vehicles([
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
					last_location: DEPOT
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
					last_location: DEPOT
				},
				{
					registration_no: 'SYN-PL-M',
					vehicle_name: 'Grounded Van',
					vehicle_type: 'van',
					transponder_id: 'XP-PL-M',
					status: 'maintenance',
					required_license_class: 'class_3'
				}
			]);
			if (vehSetup.kind !== 'committed') throw new Error('Vehicle setup failed');
			const veh1Id = recordOf(vehSetup.records, 'vehicles', 0).id;
			const maintVehId = recordOf(vehSetup.records, 'vehicles', 2).id;

			const badUp = yield* dispatcher.upload('deliveries.$import.stops_csv', {
				name: 'bad-stops.csv',
				mime: 'text/csv',
				bytes: new TextEncoder().encode(
					'consignee_name,address,lat,lng,ordered_qty\nBad Stop,Nowhere,95,103.8,2'
				)
			});
			if (badUp.kind !== 'committed') throw new Error('Bad CSV upload failed');
			const badImp = yield* dispatcher.sync_control('deliveries', 'stops_csv', {
				mode: 'import',
				file: badUp.output.id
			});
			if (badImp.kind !== 'committed') throw new Error('Bad CSV enqueue failed');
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
				'West Hub Dup,10 Tuas Rd,1.3206,103.6368,3,do-w1',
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
			if (goodImp.kind !== 'committed') throw new Error('Good CSV enqueue failed');
			yield* t.run_due();
			const firstRun = yield* t.db.rows(Schema.Struct({ output: FileImportOutput }), {
				text: 'SELECT output FROM sys_run WHERE id = $1',
				params: [goodImp.output.id]
			});
			expect(firstRun[0]?.output.findings.map((f) => f.severity)).toEqual(['warn']);
			expect((yield* dispatcher.query.deliveries({ name: 'row' })).rows).toHaveLength(4);

			const againImp = yield* dispatcher.sync_control('deliveries', 'stops_csv', {
				mode: 'import',
				file: goodUp.output.id
			});
			if (againImp.kind !== 'committed') throw new Error('Second CSV enqueue failed');
			yield* t.run_due();
			const againRun = yield* t.db.rows(Schema.Struct({ output: FileImportOutput }), {
				text: 'SELECT output FROM sys_run WHERE id = $1',
				params: [againImp.output.id]
			});
			expect(againRun[0]?.output.findings).toHaveLength(5);
			expect((yield* dispatcher.query.deliveries({ name: 'row' })).rows).toHaveLength(4);

			const standing = committed(
				yield* dispatcher.create.routes([
					{
						title: 'Standing yard transfer',
						vehicle_id: veh1Id,
						origin_name: 'Yard',
						origin_location: DEPOT,
						destination_name: 'Port',
						destination_location: { lat: 1.26, lng: 103.82 },
						planned_departure: Instant.make('2026-06-16T08:00:00.000Z'),
						planned_arrival: Instant.make('2026-06-16T10:00:00.000Z')
					}
				])
			).of('routes');

			const firstPlan = yield* dispatcher.run('plan_routes', {}, Planned);
			expect(firstPlan).toMatchObject({ routes: 1, stops: 4, stops_left: 0 });
			const plannedRoutes = (yield* dispatcher.query.routes({ name: 'row' })).rows;
			expect(plannedRoutes.every((r) => r['vehicle_id'] !== maintVehId)).toBe(true);
			const draftRoute = plannedRoutes.find((r) => r['title'] !== 'Standing yard transfer');
			if (draftRoute === undefined) throw new Error('Expected planned draft route');
			expect(draftRoute['vehicle_id']).not.toBe(veh1Id);

			const plannedStops = (yield* dispatcher.query.deliveries({ name: 'row' })).rows;
			expect(plannedStops.every((d) => d['route_id'] === draftRoute.id)).toBe(true);
			expect(plannedStops.every((d) => typeof d['eta_minutes'] === 'number')).toBe(true);

			const extraStop = committed(
				yield* dispatcher.create.deliveries([
					{
						consignee_name: 'Central Drop',
						address: '1 Raffles Pl',
						location: { lat: 1.284, lng: 103.851 },
						ordered_qty: '1.00'
					}
				])
			).of('deliveries');
			expect((yield* dispatcher.run('plan_routes', {}, Planned).pipe(Effect.flip))._tag).toBe(
				'ActRefused'
			);

			const departure = Instant.make('2026-06-16T01:00:00.000Z');
			expect(
				yield* dispatcher.run('plan_routes', { replan_planned: true, departure }, Planned)
			).toMatchObject({ routes: 1, stops: 5, stops_left: 0 });
			const afterReplan = (yield* dispatcher.query.routes({ name: 'row' })).rows;
			expect(afterReplan).toHaveLength(2);
			expect(afterReplan.find((r) => r['title'] === 'Standing yard transfer')?.['vehicle_id']).toBe(
				veh1Id
			);

			yield* dispatcher.delete.routes([{ target: standing }]);

			const activeDraft = afterReplan.find((r) => r['title'] !== 'Standing yard transfer');
			if (activeDraft === undefined) throw new Error('Expected active draft route');
			const dispatched = committed(
				yield* dispatcher.update.routes([
					{
						target: { id: activeDraft.id, revision: Number(activeDraft['revision']) },
						set: { status: 'dispatched' }
					}
				])
			).of('routes');

			const allOnRoute = (yield* dispatcher.query.deliveries({
				name: 'row',
				where: { route_id: { eq: dispatched.id } }
			})).rows;
			expect(allOnRoute.every((d) => d['status'] === 'en_route')).toBe(true);

			const firstStopRow = allOnRoute.find((d) => d.id !== extraStop.id);
			if (firstStopRow === undefined) throw new Error('Expected first stop on route');
			const deliveredStop = committed(
				yield* dispatcher.update.deliveries([
					{
						target: { id: firstStopRow.id, revision: Number(firstStopRow['revision']) },
						set: {
							status: 'delivered',
							recipient_name: 'Site Clerk',
							pod_signed: true,
							pod_location: { lat: 1.41, lng: 103.95 }
						}
					}
				])
			).of('deliveries');

			const dispFresh = (yield* dispatcher.query.routes({
				name: 'row',
				where: { id: { eq: dispatched.id } }
			})).rows[0];
			expect(
				(yield* dispatcher.delete
					.routes([{ target: { id: dispatched.id, revision: Number(dispFresh?.['revision']) } }])
					.pipe(Effect.flip))._tag
			).toBe('ActRefused');

			yield* dispatcher.update.routes([
				{
					target: { id: dispatched.id, revision: Number(dispFresh?.['revision']) },
					set: { status: 'cancelled' }
				}
			]);
			const afterCancel = (yield* dispatcher.query.deliveries({ name: 'row' })).rows;
			expect(afterCancel.filter((d) => d['status'] === 'delivered')).toHaveLength(1);
			const returned = afterCancel.filter((d) => d['status'] === 'pending');
			expect(returned).toHaveLength(4);
			expect(returned.every((d) => d['route_id'] === null && d['eta_minutes'] === null)).toBe(true);

			const delDetail = (yield* dispatcher.query.deliveries({
				name: 'default',
				where: { id: { eq: deliveredStop.id } }
			})).rows[0];
			if (delDetail === undefined) throw new Error('Expected delivery detail row');
			expect(delDetail['pod_verification_status']).toBe('off_site');
			const NestedRouteSchema = Schema.NullOr(
				Schema.Struct({
					route_number: Schema.String,
					vehicle_id: Schema.NullOr(Schema.Struct({ registration_no: Schema.String })),
					driver_id: Schema.NullOr(Schema.Struct({ full_name: Schema.String }))
				})
			);
			const nestedRoute = Schema.decodeUnknownSync(NestedRouteSchema)(delDetail['route_id']);
			const pdfHtml = buildPodReceiptHtml({
				delivery_number: String(delDetail['delivery_number']),
				tracking_token: delDetail['tracking_token'] ? String(delDetail['tracking_token']) : null,
				consignee_name: String(delDetail['consignee_name']),
				address: String(delDetail['address']),
				ordered_qty: String(delDetail['ordered_qty']),
				delivered_qty: delDetail['delivered_qty'] ? String(delDetail['delivered_qty']) : null,
				status: 'delivered',
				recipient_name: 'Site Clerk',
				pod_signed: true,
				pod_verification_status: 'off_site',
				route_number: nestedRoute?.route_number ?? null,
				vehicle_reg: nestedRoute?.vehicle_id?.registration_no ?? null,
				driver_name: nestedRoute?.driver_id?.full_name ?? null
			});
			expect(pdfHtml).toContain(nestedRoute?.route_number ?? '');
			expect(pdfHtml).toContain('SYN-PL-2');
			expect(pdfHtml).toContain('Bala Nair');

			expect(
				(yield* dispatcher.update.deliveries([
					{ target: deliveredStop, set: { pod_verification_status: 'verified' } }
				])).kind
			).toBe('committed');

			const failTarget = (yield* dispatcher.query.deliveries({
				name: 'row',
				where: { id: { eq: extraStop.id } }
			})).rows[0];
			if (failTarget === undefined) throw new Error('Expected extra stop row');
			const failedStop = committed(
				yield* dispatcher.update.deliveries([
					{
						target: { id: extraStop.id, revision: Number(failTarget['revision']) },
						set: {
							status: 'failed',
							failure_reason: 'recipient_absent',
							pod_location: { lat: 1.4, lng: 103.9 }
						}
					}
				])
			).of('deliveries');
			yield* t.run_due();
			yield* dispatcher.update.deliveries([
				{ target: failedStop, set: { status: 'pending', route_id: null } }
			]);
			const resetRow = (yield* dispatcher.query.deliveries({
				name: 'row',
				where: { id: { eq: extraStop.id } }
			})).rows[0];
			expect(resetRow).toMatchObject({
				status: 'pending',
				failure_reason: null,
				pod_captured_at: null,
				pod_location: null,
				pod_distance_m: null
			});

			const googleConn = committed(
				yield* admin.create.sys_integration([
					{ integration: 'google_routes', name: 'Google Routes', owner: null }
				])
			).of('sys_integration');
			yield* t.integrations.pair(googleConn.id, { api_key: 'syn' });

			const asked: (typeof RoutesRequest.Type)[] = [];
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

			yield* dispatcher.create.deliveries(Array.from({ length: 8 }, (_, i) => stopAt(i)));
			const gPlanned = yield* dispatcher.run('plan_routes', { departure }, Planned);
			expect(gPlanned).toMatchObject({ routes: 2, stops: 12, used_google_routes: true });
			expect(asked).toHaveLength(2);
			expect(asked.map(({ path }) => path)).toEqual([
				'/directions/v2:computeRoutes',
				'/directions/v2:computeRoutes'
			]);

			asked.length = 0;
			yield* dispatcher.create.deliveries(Array.from({ length: 50 }, (_, i) => stopAt(10 + i)));
			expect(
				yield* dispatcher.run('plan_routes', { replan_planned: true, max_drivers: 1 }, Planned)
			).toMatchObject({ routes: 1, stops: 62, longest_minutes: 1240, used_google_routes: true });
			expect(asked.map(({ body }) => body.intermediates.length + 1)).toEqual([26, 26, 10]);

			t.fakes.links.answer = () => Effect.succeed({ status: 403, body: {} });
			expect(yield* dispatcher.run('plan_routes', { replan_planned: true }, Planned)).toMatchObject(
				{ routes: 2, stops: 62, used_google_routes: false }
			);

			yield* dispatcher.create.deliveries(Array.from({ length: 143 }, (_, i) => stopAt(100 + i)));
			expect(
				(yield* dispatcher.run('plan_routes', { replan_planned: true }, Planned).pipe(Effect.flip))
					._tag
			).toBe('ActRefused');

			const drafts = (yield* dispatcher.query.routes({
				name: 'row',
				where: { status: { eq: 'planned' } }
			})).rows;
			yield* dispatcher.delete.routes(
				drafts.map((d) => ({
					target: { id: fixtureId('routes', d.id), revision: Number(d['revision']) }
				}))
			);
			expect(yield* dispatcher.run('plan_routes', {}, Planned)).toMatchObject({
				routes: 2,
				stops: 2 * MAX_STOPS_PER_RUN,
				stops_left: 5
			});
		}).pipe(Effect.scoped)
);
