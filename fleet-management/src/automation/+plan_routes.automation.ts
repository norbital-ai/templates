import { DateTime, Effect } from 'effect';
import {
	automation,
	Instant,
	new_id,
	type Id,
	type Row,
	type WriteInput
} from '@norbital-ai/fuselage';
import { computeRouteDistanceKm, type GeoPoint } from '../service/geo/+service.ts';
import { MAX_STOPS_PER_RUN, planRuns, runTimes } from '../service/planner/+service.ts';
import { isDriverDispatchable, isVehicleDispatchable } from '../service/dispatch/+service.ts';

const MAX_STOPS = 300;
const MAX_VEHICLES = 100;
const LEGS_AT_ONCE = 26;
const GOOGLE_CONCURRENCY = 8;

type Readings = {
	readonly [vehicle: string]: Pick<Row<'vehicles'>, 'status' | 'last_location'>;
};
const NO_READINGS: Readings = {};
const NO_TRIPS: readonly Pick<Row<'routes'>, 'vehicle_id' | 'driver_id'>[] = [];

type Crew = {
	readonly vehicle_id: Id<'vehicles'>;
	readonly driver_id: Id<'drivers'> | null;
	readonly title: string;
	readonly origin_name: string;
	readonly origin: GeoPoint;
};

export default automation({
	description: 'automations.plan_routes.description',
	mode: 'call',
	input: {
		departure: { kind: 'instant', optional: true },
		replan_planned: { kind: 'bool', optional: true },
		max_drivers: { kind: 'int', min: 1, optional: true }
	},
	output: {
		kind: 'object',
		fields: {
			routes: { kind: 'int' },
			stops: { kind: 'int' },
			stops_left: { kind: 'int' },
			shortest_minutes: { kind: 'int' },
			longest_minutes: { kind: 'int' },
			used_google_routes: { kind: 'bool' }
		}
	},
	policies: ['fleet_automation'],
	starters: ['fleet_operations', 'fleet_configuration'],
	run: function* (input, ctx) {
		const replan = input.replan_planned === true;
		// What a ping moves is read in batches, whose guards end with them, so no position that arrives while Google is
		// asked stops the plan. Everything read after these does.
		const readings = yield* ctx.query.vehicles(
			{ name: 'position', where: { status: { ne: 'maintenance' } }, omit: ['current_speed_kmh'] },
			function* (rows, { acc }) {
				return {
					...acc,
					...Object.fromEntries(
						rows.map(({ id, status, last_location }) => [id, { status, last_location }])
					)
				};
			},
			{ initial: NO_READINGS }
		);
		const trips = yield* ctx.query.routes(
			{
				name: 'crew',
				where: {
					kind: { eq: 'unscheduled_trip' },
					status: { in: ['planned', 'dispatched', 'en_route'] }
				}
			},
			function* (rows, { acc }) {
				return [...acc, ...rows.map(({ vehicle_id, driver_id }) => ({ vehicle_id, driver_id }))];
			},
			{ initial: NO_TRIPS }
		);
		const { deliveries, routes, geofences, sys_integration } = yield* Effect.all(
			{
				deliveries: ctx.query.deliveries({
					name: 'stop',
					where: {
						status: { eq: 'pending' },
						or: [
							{ route_id: { is_null: true } },
							...(replan ? [{ route_id: { is: { status: { eq: 'planned' as const } } } }] : [])
						]
					},
					order_by: [{ route_id: 'asc' }, { stop_sequence: 'asc' }, { created_at: 'asc' }],
					limit: MAX_STOPS
				}),
				routes: ctx.query.routes({
					name: 'crew',
					where: {
						kind: { eq: 'dispatched' },
						status: { in: ['planned', 'dispatched', 'en_route'] }
					},
					omit: ['status'],
					limit: 5_000
				}),
				geofences: ctx.query.geofences({
					name: 'depots',
					where: { active: { eq: true }, zone_type: { eq: 'depot' } },
					order_by: { code: 'asc' },
					limit: 1
				}),
				sys_integration: ctx.query.sys_integration({
					name: 'default',
					where: {
						integration: { eq: 'google_routes' },
						active: { eq: true },
						owner: { is_null: true }
					},
					limit: 1,
					omit: ['name', 'configuration', 'status']
				})
			},
			{ concurrency: 'unbounded' }
		);
		if (deliveries.rows.length === 0) return yield* ctx.refuse('errors.plan_no_stops');

		const replanned = new Set(deliveries.rows.flatMap((stop) => stop.route_id?.id ?? []));
		const drafts = routes.rows.filter((route) => replanned.has(route.id));
		const busy = [...trips, ...routes.rows.filter((route) => !drafts.includes(route))];
		const busyVehicles = [...new Set(busy.map((route) => route.vehicle_id))];
		const busyDrivers = new Set(busy.flatMap((route) => route.driver_id ?? []));
		const unexpired = { gte: ctx.today };
		const { vehicles, drivers } = yield* Effect.all(
			{
				vehicles: ctx.query.vehicles({
					name: 'crew',
					where: {
						status: { ne: 'maintenance' },
						not: { id: { in: busyVehicles } },
						and: [
							{ or: [{ insurance_expiry: { is_null: true } }, { insurance_expiry: unexpired }] },
							{ or: [{ road_tax_expiry: { is_null: true } }, { road_tax_expiry: unexpired }] },
							{ or: [{ inspection_expiry: { is_null: true } }, { inspection_expiry: unexpired }] }
						]
					},
					order_by: { registration_no: 'asc' },
					omit: ['status'],
					limit: MAX_VEHICLES
				}),
				drivers: ctx.query.drivers({
					name: 'roster',
					where: { status: { eq: 'active' } },
					order_by: { employee_code: 'asc' },
					limit: 1_000
				})
			},
			{ concurrency: 'unbounded' }
		);

		const eligibleVehicles = vehicles.rows.flatMap((row) => {
			const reading = readings[row.id];
			if (reading === undefined) return [];
			const vehicle = { ...row, ...reading };
			return isVehicleDispatchable(vehicle, ctx.today) ? [vehicle] : [];
		});
		const depot = geofences.rows[0];
		const spare = new Map(
			drivers.rows.filter((d) => !busyDrivers.has(d.id)).map((driver) => [driver.id, driver])
		);
		const driverOf = new Map<Id<'vehicles'>, (typeof drivers.rows)[number]>();
		for (const own of [true, false]) {
			for (const vehicle of eligibleVehicles) {
				if (driverOf.has(vehicle.id)) continue;
				const driver = [...spare.values()].find(
					(candidate) =>
						(!own || candidate.id === vehicle.driver_id) &&
						isDriverDispatchable(candidate, vehicle.required_license_class, ctx.today)
				);
				if (driver === undefined) continue;
				driverOf.set(vehicle.id, driver);
				spare.delete(driver.id);
			}
		}

		const crews = eligibleVehicles
			.flatMap((vehicle): Crew[] => {
				const driver = driverOf.get(vehicle.id);
				const origin = vehicle.last_location ?? depot?.center;
				if ((driver === undefined && drivers.rows.length > 0) || origin === undefined) return [];
				return [
					{
						vehicle_id: vehicle.id,
						driver_id: driver?.id ?? null,
						title:
							driver === undefined
								? vehicle.registration_no
								: `${driver.full_name} (${vehicle.registration_no})`,
						origin_name:
							vehicle.last_location === null && depot !== undefined
								? depot.name
								: `${vehicle.registration_no} GPS`,
						origin
					}
				];
			})
			.slice(0, input.max_drivers ?? MAX_VEHICLES);
		if (crews.length === 0) return yield* ctx.refuse('errors.plan_no_drivers');

		const stops = deliveries.rows.slice(0, crews.length * MAX_STOPS_PER_RUN);
		const stopsLeft = deliveries.total - stops.length;
		if (replan && stopsLeft > 0) {
			return yield* ctx.refuse('errors.plan_too_many_stops', { values: { max: stops.length } });
		}

		const departure = input.departure ?? ctx.now;
		const after = (minutes: number) =>
			Instant.unsafe(DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(departure), { minutes })));
		const leavesLater = DateTime.isGreaterThan(
			DateTime.makeUnsafe(departure),
			DateTime.makeUnsafe(ctx.now)
		);
		const google = sys_integration.rows[0];

		const stretchMinutes = Effect.fnUntraced(function* (points: readonly GeoPoint[]) {
			const stations = points.map(({ lat, lng }) => ({
				location: { latLng: { latitude: lat, longitude: lng } }
			}));
			const [origin] = stations;
			const destination = stations[stations.length - 1];
			if (google === undefined || origin === undefined || destination === undefined) return null;
			const answer = yield* ctx
				.request(google.id, {
					method: 'POST',
					path: '/directions/v2:computeRoutes',
					query: { fields: 'routes.legs.duration' },
					body: {
						origin,
						destination,
						intermediates: stations.slice(1, -1),
						travelMode: 'DRIVE',
						routingPreference: 'TRAFFIC_AWARE',
						...(leavesLater ? { departureTime: after(0) } : {})
					},
					output: {
						kind: 'object',
						fields: {
							routes: {
								kind: 'object',
								many: true,
								optional: true,
								fields: {
									legs: {
										kind: 'object',
										many: true,
										optional: true,
										fields: { duration: { kind: 'text', optional: true } }
									}
								}
							}
						}
					}
				})
				.pipe(
					Effect.tapCause((cause) => Effect.logWarning('Google Routes lookup failed', cause)),
					Effect.catch(() => Effect.succeed(null))
				);
			const legs = answer?.routes?.[0]?.legs ?? [];
			const minutes = legs.map(({ duration }) => parseFloat(duration ?? '') / 60);
			return minutes.length === points.length - 1 && minutes.every(Number.isFinite)
				? minutes
				: null;
		});

		const trafficMinutes = Effect.fnUntraced(function* (points: readonly GeoPoint[]) {
			const starts = points.flatMap((_, at) =>
				at % LEGS_AT_ONCE === 0 && at < points.length - 1 ? [at] : []
			);
			const stretches = yield* Effect.forEach(starts, (start) =>
				stretchMinutes(points.slice(start, start + LEGS_AT_ONCE + 1))
			);
			return stretches.includes(null) ? null : stretches.flatMap((minutes) => minutes ?? []);
		});

		const runs = yield* Effect.forEach(
			planRuns(crews, stops),
			Effect.fnUntraced(function* (run) {
				const timed = yield* trafficMinutes([
					run.crew.origin,
					...run.stops.map((stop) => stop.location)
				]);
				return { ...run, ...runTimes(timed ?? run.legs), timed: timed !== null };
			}),
			{ concurrency: GOOGLE_CONCURRENCY }
		);

		const routeCreates: WriteInput<'routes.create'>[number][] = [];
		const routeUpdates: WriteInput<'routes.update'>[number][] = [];
		const deliveryUpdates: WriteInput<'deliveries.update'>[number][] = [];
		for (const [index, { crew, stops: runStops, arrivals, minutes }] of runs.entries()) {
			const last = runStops[runStops.length - 1];
			if (last === undefined) continue;
			const set = {
				title: crew.title,
				vehicle_id: crew.vehicle_id,
				driver_id: crew.driver_id,
				origin_name: crew.origin_name,
				origin_location: crew.origin,
				destination_name: last.consignee_name,
				destination_location: last.location,
				planned_departure: departure,
				planned_arrival: after(minutes),
				eta_minutes: arrivals[arrivals.length - 1] ?? 0
			};
			const draft = drafts[index];
			const id = draft?.id ?? new_id('routes');
			if (draft === undefined) {
				routeCreates.push({ id, kind: 'dispatched', ...set });
			} else {
				routeUpdates.push({
					target: { id, revision: draft.revision },
					set: {
						...set,
						planned_distance_km: computeRouteDistanceKm(
							crew.origin,
							last.location,
							runStops.map((s) => s.location)
						)
					}
				});
			}
			for (const [at, stop] of runStops.entries()) {
				deliveryUpdates.push({
					target: { id: stop.id, revision: stop.revision },
					set: {
						route_id: id,
						stop_sequence: at + 1,
						eta_minutes: arrivals[at] ?? 0
					}
				});
			}
		}

		for (const { id, revision } of drafts.slice(runs.length)) {
			routeUpdates.push({ target: { id, revision }, set: { status: 'cancelled' } });
		}

		yield* ctx.transaction([
			...(routeCreates.length > 0 ? [ctx.create.routes(routeCreates)] : []),
			...(routeUpdates.length > 0 ? [ctx.update.routes(routeUpdates)] : []),
			ctx.update.deliveries(deliveryUpdates)
		]);

		const durations = runs.map((run) => run.minutes);
		return {
			routes: runs.length,
			stops: deliveryUpdates.length,
			stops_left: stopsLeft,
			shortest_minutes: Math.min(...durations),
			longest_minutes: Math.max(...durations),
			used_google_routes: runs.some((run) => run.timed)
		};
	}
});
