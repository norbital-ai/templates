import { DateTime, Deferred, Effect, Option, Schema } from 'effect';
import { fileURLToPath } from 'node:url';
import { expect, it } from '@effect/vitest';
import { Instant, PlainDate, type Id, type Point } from '@norbital-ai/fuselage';
import { committed, JobResult, type TestOptions } from '@norbital-ai/fuselage-cli/test';
import { UNLOAD_MINUTES } from '../src/lib/geo.js';
import { recordOf, workspace as acquireWorkspace, type T } from './test-runtime.js';

const root = fileURLToPath(new URL('..', import.meta.url));

const LinkRequest = Schema.Struct({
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

type Position = {
	readonly uniqueId: string;
	readonly fixTime: string;
	readonly latitude: number;
	readonly longitude: number;
	readonly speed: number;
	readonly attributes: { readonly ignition: boolean; readonly totalDistance: number };
};

const position = (uniqueId: string, fixTime: string, km: number): Position => ({
	uniqueId,
	fixTime,
	latitude: 1.3 + km / 1_000,
	longitude: 103.8,
	speed: 25,
	attributes: { ignition: true, totalDistance: (10_000 + km) * 1_000 }
});

/** Connects a GPS gateway that answers every poll with what `answer` says, and keeps the `since` it was asked for. */
const gateway = Effect.fnUntraced(function* (t: T, answer: () => readonly Position[]) {
	const admin = yield* t.as(t.admin);
	const { id } = committed(
		yield* admin.create.sys_integration([
			{ integration: 'gps_transponder', name: 'Gateway', owner: null }
		])
	).of('sys_integration');
	const since: Array<string | undefined> = [];
	t.fakes.links.answer = (_instance, request) => {
		since.push(
			Option.getOrUndefined(Schema.decodeUnknownOption(LinkRequest)(request))?.query?.['since']
		);
		return Effect.succeed({ status: 200, body: [...answer()] });
	};
	yield* t.integrations.pair(id, { api_key: 'syn-key', webhook_secret: 'syn-secret' });
	since.length = 0;
	return { since, poll: t.syncs.read('vehicles.sync.transponder', { instance: id }) };
});

const vehicleOf = Effect.fnUntraced(function* (t: T, id: Id<'vehicles'>) {
	const viewer = yield* t.as(t.member(['fleet_read']));
	return Option.getOrThrow(
		Option.fromNullishOr(
			(yield* viewer.query.vehicles({ name: 'row', where: { id: { eq: id } } })).rows[0]
		)
	);
});

it.effect(
	'a repeated gateway answer reads no workspace row, and a late fix still gets through',
	() =>
		Effect.gen(function* () {
			let calls = 0;
			const t = yield* acquireWorkspace({
				root,
				now: '2026-06-15T09:00:00.000Z',
				providers: [fakeHttpProvider],
				guest_crossed: (_session, made) => {
					calls += made;
				}
			});
			const admin = yield* t.as(t.admin);
			const made = yield* admin.create.vehicles(
				['A', 'B'].map((n) => ({
					registration_no: `SYN-LATE-${n}`,
					vehicle_name: `Late Van ${n}`,
					transponder_id: `XP-LATE-${n}`
				}))
			);
			const a = recordOf(made.records, 'vehicles', 0).id;
			const b = recordOf(made.records, 'vehicles', 1).id;

			let answer = [position('XP-LATE-A', '2026-06-15T08:56:00.000Z', 5)];
			const { since, poll } = yield* gateway(t, () => answer);
			const callsOfPoll = Effect.gen(function* () {
				calls = 0;
				yield* poll;
				return calls;
			});

			yield* poll;
			expect((yield* vehicleOf(t, a)).last_ping_at).toBe('2026-06-15T08:56:00.000Z');
			// the poll before wrote the vehicle, so this one compares the answer with it again
			expect(yield* callsOfPoll).toBe(2);
			const settled = yield* vehicleOf(t, a);
			expect(yield* callsOfPoll).toBe(1);
			expect((yield* vehicleOf(t, a)).revision).toBe(settled.revision);

			answer = [...answer, position('XP-LATE-B', '2026-06-15T08:50:00.000Z', 2)];
			expect(yield* callsOfPoll).toBeGreaterThan(1);
			expect(yield* vehicleOf(t, b)).toMatchObject({
				last_ping_at: '2026-06-15T08:50:00.000Z',
				odometer_km: '10002.0'
			});
			expect((yield* vehicleOf(t, a)).revision).toBe(settled.revision);

			yield* poll;
			expect(yield* callsOfPoll).toBe(1);
			expect(since).toEqual([
				undefined,
				...Array.from({ length: 5 }, () => '2026-06-15T08:56:00.000Z')
			]);
		}).pipe(Effect.scoped)
);

/** A fleet's transponders: each `send` is a vehicle's next position, a second and a metre after the last one sent. */
const transponders = Effect.fnUntraced(function* (t: T, from: string) {
	const admin = yield* t.as(t.admin);
	const sent = { count: 0 };
	const send = Effect.fnUntraced(function* (vehicle: Id<'vehicles'>, at?: Point) {
		const target = yield* t.target('vehicles', vehicle);
		sent.count += 1;
		yield* admin.update.vehicles([
			{
				target,
				set: {
					last_ping_at: Instant.unsafe(
						DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(from), { seconds: sent.count }))
					),
					last_location: at ?? { lat: 1.3 + sent.count / 100_000, lng: 103.8 },
					current_speed_kmh: '46.3',
					ignition_on: true,
					odometer_km: (10_000 + sent.count / 10).toFixed(1)
				}
			}
		]);
	});
	return { sent, send };
});

/**
 * Runs what is due while `vehicles` keep sending, each as fast as it can from `from` on, until the health check has
 * settled. Answers how many positions arrived.
 */
const checkWhileSending = Effect.fnUntraced(function* (
	t: T,
	vehicles: readonly Id<'vehicles'>[],
	from: string
) {
	const { sent, send } = yield* transponders(t, from);
	const unsettled = t.db.rows(Schema.Struct({ id: Schema.String }), {
		text: "SELECT id::text AS id FROM sys_run WHERE automation = 'check_fleet_health' AND state IN ('queued', 'running')",
		params: []
	});
	yield* Effect.all(
		[
			t.run_due(),
			...vehicles.map((vehicle) =>
				send(vehicle).pipe(
					Effect.andThen(unsettled),
					Effect.repeat({ until: (runs) => runs.length === 0 })
				)
			)
		],
		{ concurrency: 'unbounded' }
	);
	return sent.count;
});

it.effect('vehicles that keep sending positions never stop the health check', () =>
	Effect.gen(function* () {
		const t = yield* acquireWorkspace({ root, now: '2026-06-15T09:00:00.000Z' });
		const admin = yield* t.as(t.admin);
		const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));
		const alerts = dispatcher.query.fleet_alerts({ name: 'row' });

		const made = yield* admin.create.vehicles(
			['1', '2', '3', '4'].map((n) => ({
				registration_no: `SYN-LIVE-${n}`,
				vehicle_name: `Live Lorry ${n}`,
				transponder_id: `XP-LIVE-${n}`,
				odometer_km: '10000.0',
				next_service_km: '10300.0',
				next_service_date: PlainDate.make('2026-06-20'),
				insurance_expiry: PlainDate.make('2026-06-25')
			}))
		);
		const sending = made.records.map((_, i) => recordOf(made.records, 'vehicles', i).id);

		expect(yield* checkWhileSending(t, sending, '2026-06-15T08:40:00.000Z')).toBeGreaterThan(
			sending.length
		);
		const raised = (yield* alerts).rows;
		expect(raised.map((alert) => alert.alert_type).sort()).toEqual([
			...sending.map(() => 'compliance_expiry'),
			...sending.map(() => 'maintenance_due')
		]);
		for (const alert of raised.filter((a) => a.alert_type === 'maintenance_due')) {
			expect(alert.summary).toMatch(
				/^SYN-LIVE-\d preventive service due \(odo 10\d{3}\.\d\/10300\.0 km, service date 2026-06-20\)\.$/
			);
		}

		for (const from of ['2026-06-15T08:45:00.000Z', '2026-06-15T08:50:00.000Z']) {
			const open = (yield* alerts).rows.filter((alert) => alert.status === 'open');
			yield* dispatcher.update.fleet_alerts(
				open.map(({ id, revision }) => ({ target: { id, revision }, set: { status: 'resolved' } }))
			);
			expect((yield* dispatcher.run('check_fleet_health', {}, JobResult)).kind).toBe('committed');
			expect(yield* checkWhileSending(t, sending, from)).toBeGreaterThan(sending.length);
			expect((yield* alerts).rows.filter((alert) => alert.status === 'open')).toHaveLength(
				raised.length
			);
		}
	}).pipe(Effect.scoped)
);

it.effect('vehicles that come back while their silence is judged leave the silent one found', () =>
	Effect.gen(function* () {
		const t = yield* acquireWorkspace({ root, now: '2026-06-15T08:20:00.000Z' });
		const admin = yield* t.as(t.admin);
		const made = yield* admin.create.vehicles(
			['1', '2', '3', '4', 'SILENT'].map((n) => ({
				registration_no: `SYN-BACK-${n}`,
				vehicle_name: `Lorry ${n}`,
				transponder_id: `XP-BACK-${n}`,
				status: 'en_route' as const,
				current_speed_kmh: '40.0',
				last_ping_at: Instant.make('2026-06-15T08:20:00.000Z')
			}))
		);
		const returning = [0, 1, 2, 3].map((i) => recordOf(made.records, 'vehicles', i).id);
		const silent = recordOf(made.records, 'vehicles', 4).id;

		t.clock.set('2026-06-15T08:50:00.000Z');
		yield* checkWhileSending(t, returning, '2026-06-15T08:40:00.000Z');
		t.clock.set('2026-06-15T08:55:00.000Z');
		yield* t.run_due();

		const viewer = yield* t.as(t.member(['fleet_read']));
		expect((yield* vehicleOf(t, silent)).status).toBe('offline');
		expect(
			(yield* viewer.query.fleet_alerts({
				name: 'row',
				where: { vehicle_id: { eq: silent }, alert_type: { eq: 'offline' } }
			})).rows
		).toHaveLength(1);
		for (const id of returning) expect((yield* vehicleOf(t, id)).status).toBe('en_route');
	}).pipe(Effect.scoped)
);

const Refreshed = Schema.Struct({
	updated_routes: Schema.Number,
	delay_alerts_created: Schema.Number,
	used_google_routes: Schema.Boolean
});

const Planned = Schema.Struct({
	routes: Schema.Number,
	stops: Schema.Number,
	used_google_routes: Schema.Boolean
});

const RoutesRequest = Schema.Struct({
	body: Schema.Struct({ intermediates: Schema.Array(Schema.Unknown) })
});

const YARD = { lat: 1.3, lng: 103.8 };

/** Connects Google Routes, ten minutes to a leg. `asked.meanwhile` happens once, while it is asked the first time. */
const google = Effect.fnUntraced(function* (t: T) {
	const admin = yield* t.as(t.admin);
	const { id } = committed(
		yield* admin.create.sys_integration([
			{ integration: 'google_routes', name: 'Google Routes', owner: null }
		])
	).of('sys_integration');
	yield* t.integrations.pair(id, { api_key: 'syn' });
	const asked: { times: number; meanwhile: Effect.Effect<unknown, unknown> } = {
		times: 0,
		meanwhile: Effect.void
	};
	t.fakes.links.answer = (_instance, request) =>
		Effect.gen(function* () {
			asked.times += 1;
			const { meanwhile } = asked;
			asked.meanwhile = Effect.void;
			yield* Effect.orDie(meanwhile);
			const { body } = Schema.decodeUnknownSync(RoutesRequest)(request);
			return {
				status: 200,
				body: {
					routes: [{ legs: [...body.intermediates, null].map(() => ({ duration: '600s' })) }]
				}
			};
		});
	return asked;
});

const vehiclesNamed = Effect.fnUntraced(function* (t: T, names: readonly string[]) {
	const admin = yield* t.as(t.admin);
	const made = yield* admin.create.vehicles(
		names.map((name) => ({
			registration_no: `SYN-${name}`,
			vehicle_name: `Van ${name}`,
			transponder_id: `XP-${name}`,
			last_ping_at: Instant.make('2026-06-15T08:30:00.000Z'),
			last_location: YARD
		}))
	);
	return names.map((_, i) => recordOf(made.records, 'vehicles', i).id);
});

const boardOf = Effect.fnUntraced(function* (t: T) {
	const viewer = yield* t.as(t.member(['fleet_read']));
	return yield* Effect.all({
		routes: viewer.query.routes({ name: 'row', order_by: { id: 'asc' } }),
		deliveries: viewer.query.deliveries({ name: 'row', order_by: { id: 'asc' } })
	});
});

/** `run` beside vehicles that send without a pause, and beside what their positions set off. */
const whileSending = Effect.fnUntraced(function* <A, E>(
	t: T,
	vehicles: readonly Id<'vehicles'>[],
	asked: Effect.Success<ReturnType<typeof google>>,
	run: Effect.Effect<A, E>
) {
	const { sent, send } = yield* transponders(t, '2026-06-15T08:35:00.000Z');
	const live = { running: true };
	const enough = yield* Deferred.make<void>();
	asked.meanwhile = Deferred.await(enough);
	const [answer] = yield* Effect.all(
		[
			run.pipe(
				Effect.ensuring(
					Effect.sync(() => {
						live.running = false;
					})
				)
			),
			Effect.forEach(vehicles, (vehicle) => send(vehicle), { concurrency: 'unbounded' }).pipe(
				Effect.andThen(t.run_due()),
				Effect.andThen(
					Effect.suspend(() =>
						sent.count > vehicles.length * 2 ? Deferred.succeed(enough, undefined) : Effect.void
					)
				),
				Effect.repeat({ while: () => live.running })
			)
		],
		{ concurrency: 'unbounded' }
	);
	return { answer, sent: sent.count };
});

const waiting = (n: number) => ({
	consignee_name: `Shop ${n}`,
	address: `${n} Synthetic Road`,
	location: { lat: 1.32 + n / 100, lng: 103.85 }
});

/** One dispatched route for each vehicle, with two stops. */
const underWay = Effect.fnUntraced(function* (t: T, vehicles: readonly Id<'vehicles'>[]) {
	const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));
	const made = yield* dispatcher.create.routes(
		vehicles.map((vehicle_id, i) => ({
			title: `Round ${i}`,
			vehicle_id,
			origin_name: 'Yard',
			origin_location: YARD,
			destination_name: 'Harbour',
			destination_location: { lat: 1.36, lng: 103.9 },
			planned_departure: Instant.make('2026-06-15T08:50:00.000Z'),
			planned_arrival: Instant.make('2026-06-15T23:00:00.000Z')
		}))
	);
	const routes = vehicles.map((_, i) => recordOf(made.records, 'routes', i).id);
	const stopped = yield* dispatcher.create.deliveries(
		routes.flatMap((route_id, i) =>
			[1, 2].map((n) => ({
				route_id,
				stop_sequence: n,
				consignee_name: `Shop ${i}-${n}`,
				address: `${n} Synthetic Road`,
				location: { lat: 1.32 + n / 50, lng: 103.85 + i / 100 }
			}))
		)
	);
	yield* t.run_due();
	for (const route of routes) {
		yield* dispatcher.update.routes([
			{ target: yield* t.target('routes', route), set: { status: 'dispatched' } }
		]);
	}
	yield* t.run_due();
	return routes.map((id, i) => ({
		id,
		stops: [0, 1].map((n) => recordOf(stopped.records, 'deliveries', i * 2 + n).id)
	}));
});

it.effect('the first moving position starts a dispatched route, whatever its stops wait for', () =>
	Effect.gen(function* () {
		const t = yield* acquireWorkspace({ root, now: '2026-06-15T09:00:00.000Z' });
		const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));
		const [vehicle] = yield* vehiclesNamed(t, ['START']);
		if (vehicle === undefined) throw new Error('Van');
		const [route] = yield* underWay(t, [vehicle]);
		if (route === undefined) throw new Error('Route');
		const here = { lat: 1.31, lng: 103.81 };
		yield* dispatcher.create.deliveries(
			[here, { lat: 1.35, lng: 103.88 }].map((location, i) => ({
				...waiting(i),
				location,
				route_id: route.id,
				stop_sequence: 3 + i
			}))
		);
		yield* t.run_due();

		const { send } = yield* transponders(t, '2026-06-15T08:35:00.000Z');
		yield* send(vehicle, here);
		yield* t.run_due();
		const board = yield* boardOf(t);
		expect(board.routes.rows.map(({ status }) => status)).toEqual(['en_route']);
		expect(
			board.deliveries.rows
				.toSorted((a, b) => a.stop_sequence - b.stop_sequence)
				.map(({ status }) => status)
		).toEqual(['en_route', 'en_route', 'arrived', 'en_route']);
	}).pipe(Effect.scoped)
);

const GOOGLE_TIMES = [10, 10 + UNLOAD_MINUTES + 10];

it.effect('a position that arrives while Google is asked does not stop the arrival times', () =>
	Effect.gen(function* () {
		const t = yield* acquireWorkspace({
			root,
			now: '2026-06-15T09:00:00.000Z',
			providers: [fakeHttpProvider]
		});
		const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));
		const vehicles = yield* vehiclesNamed(t, ['ETA-1', 'ETA-2', 'ETA-LOOSE']);
		const [first, second, loose] = vehicles;
		if (first === undefined || second === undefined || loose === undefined) throw new Error('Vans');
		const routes = yield* underWay(t, [first, second]);
		const asked = yield* google(t);
		const { send } = yield* transponders(t, '2026-06-15T08:35:00.000Z');

		asked.meanwhile = Effect.gen(function* () {
			yield* send(first);
			yield* send(loose, { lat: 1.4, lng: 103.9 });
			yield* t.run_due();
			const board = yield* boardOf(t);
			expect(board.routes.rows.map(({ kind, status }) => [kind, status]).sort()).toEqual([
				['dispatched', 'dispatched'],
				['dispatched', 'en_route'],
				['unscheduled_trip', 'en_route']
			]);
		});
		expect(yield* dispatcher.run('refresh_route_eta', {}, Refreshed)).toMatchObject({
			updated_routes: 2,
			used_google_routes: true
		});
		expect(asked.times).toBe(2);
		const board = yield* boardOf(t);
		for (const { id, stops } of routes) {
			expect(board.routes.rows.find((route) => route.id === id)?.eta_minutes).toBe(GOOGLE_TIMES[1]);
			expect(
				stops.map((stop) => board.deliveries.rows.find((row) => row.id === stop)?.eta_minutes)
			).toEqual(GOOGLE_TIMES);
		}
	}).pipe(Effect.scoped)
);

it.effect(
	'a route that changes while Google is asked keeps its change, and the others get their times',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({
				root,
				now: '2026-06-15T09:00:00.000Z',
				providers: [fakeHttpProvider]
			});
			const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));
			const vehicles = yield* vehiclesNamed(t, [
				'KEPT',
				'CANCELLED',
				'MOVED',
				'SWAPPED',
				'ARRIVED'
			]);
			const [spare] = yield* vehiclesNamed(t, ['SPARE']);
			const arriving = vehicles[4];
			if (spare === undefined || arriving === undefined) throw new Error('Vans');
			const [kept, cancelled, moved, swapped, arrived] = yield* underWay(t, vehicles);
			if (!kept || !cancelled || !moved || !swapped || !arrived) throw new Error('Routes');
			const [movedStop] = moved.stops;
			if (movedStop === undefined) throw new Error('Stops');
			const asked = yield* google(t);
			const { send } = yield* transponders(t, '2026-06-15T08:35:00.000Z');

			const changed: Array<Effect.Success<ReturnType<typeof boardOf>>> = [];
			asked.meanwhile = Effect.gen(function* () {
				yield* dispatcher.update.routes([
					{ target: yield* t.target('routes', cancelled.id), set: { status: 'cancelled' } }
				]);
				yield* dispatcher.update.routes([
					{ target: yield* t.target('routes', swapped.id), set: { vehicle_id: spare } }
				]);
				yield* dispatcher.update.deliveries([
					{ target: yield* t.target('deliveries', movedStop), set: { location: YARD } }
				]);
				yield* send(arriving, { lat: 1.34, lng: 103.89 });
				yield* t.run_due();
				changed.push(yield* boardOf(t));
			});
			expect(yield* dispatcher.run('refresh_route_eta', {}, Refreshed)).toMatchObject({
				updated_routes: 1,
				used_google_routes: true
			});
			const [before] = changed;
			const after = yield* boardOf(t);
			if (before === undefined) throw new Error('Google was not asked');
			expect(before.deliveries.rows.find((row) => row.id === arrived.stops[0])?.status).toBe(
				'arrived'
			);
			expect(after.routes.rows.filter((route) => route.id !== kept.id)).toEqual(
				before.routes.rows.filter((route) => route.id !== kept.id)
			);
			expect(after.deliveries.rows.filter((stop) => stop.route_id !== kept.id)).toEqual(
				before.deliveries.rows.filter((stop) => stop.route_id !== kept.id)
			);
			expect(after.routes.rows.find((route) => route.id === kept.id)?.eta_minutes).toBe(
				GOOGLE_TIMES[1]
			);
		}).pipe(Effect.scoped)
);

it.effect('a position that arrives while Google is asked does not stop the plan', () =>
	Effect.gen(function* () {
		const t = yield* acquireWorkspace({
			root,
			now: '2026-06-15T09:00:00.000Z',
			providers: [fakeHttpProvider]
		});
		const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));
		const [busy, one, two] = yield* vehiclesNamed(t, ['PLAN-0', 'PLAN-1', 'PLAN-2']);
		if (busy === undefined || one === undefined || two === undefined) throw new Error('Vans');
		yield* underWay(t, [busy]);
		yield* dispatcher.create.deliveries([1, 2, 3, 4].map(waiting));
		const asked = yield* google(t);
		const { send } = yield* transponders(t, '2026-06-15T08:35:00.000Z');

		for (const replan_planned of [false, true]) {
			asked.meanwhile = Effect.gen(function* () {
				yield* send(busy);
				yield* send(one, { lat: replan_planned ? 1.45 : 1.4, lng: 103.9 });
				yield* send(two);
				yield* t.run_due();
			});
			expect(
				yield* dispatcher.run('plan_routes', { replan_planned, max_drivers: 1 }, Planned)
			).toMatchObject({ routes: 1, stops: 4, used_google_routes: true });
		}
		const board = yield* boardOf(t);
		expect(board.routes.rows.map(({ kind, status }) => [kind, status]).sort()).toEqual([
			['dispatched', 'en_route'],
			['dispatched', 'planned'],
			['unscheduled_trip', 'en_route']
		]);
	}).pipe(Effect.scoped)
);

it.effect('a stop, route or vehicle that changes while Google is asked stops the plan', () =>
	Effect.gen(function* () {
		const t = yield* acquireWorkspace({
			root,
			now: '2026-06-15T09:00:00.000Z',
			providers: [fakeHttpProvider]
		});
		const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));
		const vehicles = yield* vehiclesNamed(t, ['REAL-1', 'REAL-2', 'REAL-3', 'REAL-4', 'REAL-5']);
		const made = yield* dispatcher.create.deliveries([1, 2, 3, 4].map(waiting));
		const stop = recordOf(made.records, 'deliveries', 0).id;
		const asked = yield* google(t);
		const plan = dispatcher.run('plan_routes', { replan_planned: true, max_drivers: 1 }, Planned);
		const draft = Effect.gen(function* () {
			const { rows } = (yield* boardOf(t)).routes;
			const planned = rows.find(
				(row) => row.status === 'planned' && row.title !== 'Standing transfer'
			);
			if (planned === undefined) throw new Error('No planned route');
			const free = vehicles.find((id) => rows.every((row) => row.vehicle_id !== id));
			if (free === undefined) throw new Error('No idle van');
			return { target: yield* t.target('routes', planned.id), free };
		});

		const changes = {
			'a stop moves': Effect.gen(function* () {
				yield* dispatcher.update.deliveries([
					{ target: yield* t.target('deliveries', stop), set: { location: YARD } }
				]);
			}),
			'a vehicle is taken': Effect.gen(function* () {
				yield* dispatcher.create.routes([
					{
						title: 'Standing transfer',
						vehicle_id: (yield* draft).free,
						origin_name: 'Yard',
						origin_location: YARD,
						destination_name: 'Port',
						destination_location: { lat: 1.26, lng: 103.82 },
						planned_departure: Instant.make('2026-06-16T08:00:00.000Z'),
						planned_arrival: Instant.make('2026-06-16T10:00:00.000Z')
					}
				]);
			}),
			'a planned route gets another vehicle': Effect.gen(function* () {
				const { target, free } = yield* draft;
				yield* dispatcher.update.routes([{ target, set: { vehicle_id: free } }]);
			}),
			'a vehicle goes to the workshop': Effect.gen(function* () {
				const { free } = yield* draft;
				yield* dispatcher.update.vehicles([
					{ target: yield* t.target('vehicles', free), set: { status: 'maintenance' } }
				]);
			}),
			'a planned route is cancelled': Effect.gen(function* () {
				const { target } = yield* draft;
				yield* dispatcher.update.routes([{ target, set: { status: 'cancelled' } }]);
			}),
			'a planned route leaves': Effect.gen(function* () {
				const { target } = yield* draft;
				yield* dispatcher.update.routes([{ target, set: { status: 'dispatched' } }]);
			})
		};
		for (const [name, change] of Object.entries(changes)) {
			expect(yield* plan, name).toMatchObject({ routes: 1, stops: 4 });
			const changed: Array<Effect.Success<ReturnType<typeof boardOf>>> = [];
			asked.times = 0;
			asked.meanwhile = change.pipe(
				Effect.andThen(t.run_due()),
				Effect.andThen(boardOf(t)),
				Effect.map((board) => changed.push(board))
			);
			expect((yield* plan.pipe(Effect.flip))._tag, name).toBe('ActConflict');
			expect(asked.times, name).toBe(1);
			expect(yield* boardOf(t), name).toEqual(changed[0]);
		}
	}).pipe(Effect.scoped)
);

it.effect('vehicles that never stop sending stop neither the arrival times nor the plan', () =>
	Effect.gen(function* () {
		const t = yield* acquireWorkspace({
			root,
			now: '2026-06-15T09:00:00.000Z',
			providers: [fakeHttpProvider]
		});
		const dispatcher = yield* t.as(t.member(['fleet_read', 'fleet_operations']));
		const vehicles = yield* vehiclesNamed(t, ['SEND-1', 'SEND-2', 'SEND-3', 'SEND-4']);
		yield* underWay(t, vehicles.slice(0, 2));
		yield* dispatcher.create.deliveries([1, 2, 3, 4].map(waiting));
		const asked = yield* google(t);

		const refreshed = yield* whileSending(
			t,
			vehicles,
			asked,
			dispatcher.run('refresh_route_eta', {}, Refreshed)
		);
		expect(refreshed.answer).toMatchObject({ updated_routes: 2, used_google_routes: true });
		expect(refreshed.sent).toBeGreaterThan(vehicles.length * 2);

		for (const replan_planned of [false, true]) {
			asked.times = 0;
			const planned = yield* whileSending(
				t,
				vehicles,
				asked,
				dispatcher.run('plan_routes', { replan_planned, max_drivers: 1 }, Planned)
			);
			expect(planned.answer).toMatchObject({ routes: 1, stops: 4, used_google_routes: true });
			expect(asked.times).toBe(1);
		}
	}).pipe(Effect.scoped)
);
