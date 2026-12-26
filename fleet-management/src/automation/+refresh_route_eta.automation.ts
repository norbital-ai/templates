import { DateTime, Duration, Effect, Option } from 'effect';
import { automation, instance_id, type Id, type Row, type WriteInput } from '@norbital-ai/fuselage';
import { computeMultiStopEtas, type GeoPoint } from '../lib/geo.js';

const DELAY_THRESHOLD_MINUTES = 15;
const GOOGLE_CONCURRENCY = 8;
const LEGS_AT_ONCE = 26;
const ROUTES_AT_ONCE = 100;
const WRITE_PASSES = 5;

type ActiveRoute = Pick<
	Row<'routes'>,
	| 'id'
	| 'route_number'
	| 'origin_location'
	| 'destination_name'
	| 'destination_location'
	| 'planned_arrival'
	| 'eta_minutes'
> & {
	readonly vehicle_id: Pick<
		Row<'vehicles'>,
		'id' | 'registration_no' | 'last_location' | 'current_speed_kmh'
	> | null;
};

type Stop = Pick<Row<'deliveries'>, 'id' | 'location' | 'status'>;

/** One route's new arrival times, and what they hold for. */
type Timed = {
	readonly id: Id<'routes'>;
	readonly basis: string;
	readonly eta_minutes: number | null;
	readonly stops: readonly { readonly id: Id<'deliveries'>; readonly eta_minutes: number }[];
	readonly delay: {
		readonly vehicle_id: Id<'vehicles'>;
		readonly severity: 'warning' | 'critical';
		readonly location: GeoPoint;
		readonly summary: string;
	} | null;
};

type Asked = { readonly timed: readonly Timed[]; readonly used_google_routes: boolean };

type Written = {
	readonly updated_routes: number;
	readonly delay_alerts_created: number;
	readonly unwritten: readonly Id<'routes'>[];
};

/** What a route's arrival times hold for: its vehicle, its ends, its promised arrival and its stops, in order. */
const basisOf = (
	route: Pick<Row<'routes'>, 'origin_location' | 'destination_location' | 'planned_arrival'>,
	vehicle: Id<'vehicles'> | null,
	stops: readonly Stop[]
) =>
	JSON.stringify([
		vehicle,
		[route.origin_location, route.destination_location].map(({ lat, lng }) => [lat, lng]),
		route.planned_arrival,
		stops.map(({ id, location, status }) => [id, location.lat, location.lng, status === 'arrived'])
	]);

const NO_ROUTES: readonly Id<'routes'>[] = [];
const NOTHING_ASKED: Asked = { timed: [], used_google_routes: false };

const byRoute = <S extends { readonly route_id: Id<'routes'> | null }>(stops: readonly S[]) =>
	Map.groupBy(stops, (stop) => stop.route_id);

export default automation({
	description: 'automations.refresh_route_eta.description',
	mode: 'call',
	input: {},
	output: {
		kind: 'object',
		fields: {
			updated_routes: { kind: 'int' },
			delay_alerts_created: { kind: 'int' },
			used_google_routes: { kind: 'bool' }
		}
	},
	policies: ['fleet_automation'],
	run: function* (_input, ctx) {
		const sys_integration = yield* ctx.query.sys_integration({
			name: 'default',
			where: {
				integration: { eq: 'google_routes' },
				active: { eq: true },
				owner: { is_null: true }
			},
			limit: 1,
			omit: ['name', 'configuration', 'status']
		});
		const googleConn = sys_integration.rows[0];
		const googleAccount = googleConn ? instance_id('google_routes', googleConn) : null;
		const nowDt = DateTime.makeUnsafe(ctx.now);

		const querySingleLegGoogle = Effect.fnUntraced(function* (origin: GeoPoint, dest: GeoPoint) {
			if (googleAccount === null) return null;
			const answer = yield* ctx
				.request(googleAccount, {
					method: 'POST',
					path: '/distanceMatrix/v2:computeRouteMatrix',
					query: { fields: 'originIndex,destinationIndex,duration,condition' },
					body: {
						origins: [
							{
								waypoint: { location: { latLng: { latitude: origin.lat, longitude: origin.lng } } }
							}
						],
						destinations: [
							{ waypoint: { location: { latLng: { latitude: dest.lat, longitude: dest.lng } } } }
						],
						travelMode: 'DRIVE',
						routingPreference: 'TRAFFIC_AWARE'
					},
					output: {
						kind: 'object',
						many: true,
						fields: {
							originIndex: { kind: 'int', optional: true },
							destinationIndex: { kind: 'int', optional: true },
							duration: { kind: 'text', optional: true },
							condition: { kind: 'text', optional: true }
						}
					}
				})
				.pipe(
					Effect.tapCause((cause) => Effect.logWarning('Google Routes ETA lookup failed', cause)),
					Effect.catch(() => Effect.succeed(null))
				);
			const first = answer?.[0];
			if (first?.condition === 'ROUTE_EXISTS' && first.duration != null) {
				const seconds = parseFloat(first.duration);
				if (Number.isFinite(seconds)) return [seconds / 60];
			}
			return null;
		});

		const queryStretchGoogle = Effect.fnUntraced(function* (points: readonly GeoPoint[]) {
			if (googleAccount === null || points.length < 2) return null;
			const stations = points.map(({ lat, lng }) => ({
				location: { latLng: { latitude: lat, longitude: lng } }
			}));
			const [origin] = stations;
			const destination = stations[stations.length - 1];
			if (!origin || !destination) return null;
			const answer = yield* ctx
				.request(googleAccount, {
					method: 'POST',
					path: '/directions/v2:computeRoutes',
					query: { fields: 'routes.legs.duration' },
					body: {
						origin,
						destination,
						intermediates: stations.slice(1, -1),
						travelMode: 'DRIVE',
						routingPreference: 'TRAFFIC_AWARE'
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
					Effect.tapCause((cause) =>
						Effect.logWarning('Google Routes multi-stop ETA lookup failed', cause)
					),
					Effect.catch(() => Effect.succeed(null))
				);
			const legs = answer?.routes?.[0]?.legs ?? [];
			const minutes = legs.map(({ duration }) => parseFloat(duration ?? '') / 60);
			return minutes.length === points.length - 1 && minutes.every(Number.isFinite)
				? minutes
				: null;
		});

		const queryRouteLegsGoogle = Effect.fnUntraced(function* (points: readonly GeoPoint[]) {
			if (googleAccount === null || points.length < 2) return null;
			if (points.length === 2 && points[0] && points[1]) {
				return yield* querySingleLegGoogle(points[0], points[1]);
			}
			const starts = points.flatMap((_, at) =>
				at % LEGS_AT_ONCE === 0 && at < points.length - 1 ? [at] : []
			);
			const stretches = yield* Effect.forEach(starts, (start) =>
				queryStretchGoogle(points.slice(start, start + LEGS_AT_ONCE + 1))
			);
			return stretches.includes(null) ? null : stretches.flatMap((m) => m ?? []);
		});

		const ask = Effect.fnUntraced(function* (routes: readonly ActiveRoute[]) {
			const deliveries = yield* ctx.query.deliveries({
				name: 'arrivals',
				where: {
					route_id: { in: routes.map((route) => route.id) },
					status: { in: ['pending', 'en_route', 'arrived'] }
				},
				order_by: { stop_sequence: 'asc' },
				limit: routes.length * 100
			});
			const stopsOf = byRoute(deliveries.rows);
			const originOf = (route: ActiveRoute) =>
				route.vehicle_id?.last_location ?? route.origin_location;

			const googleLegSets = yield* Effect.forEach(
				routes,
				(route) => {
					const stops = stopsOf.get(route.id) ?? [];
					const unarrived = stops.filter((s) => s.status !== 'arrived');
					const pts =
						stops.length === 0
							? [originOf(route), route.destination_location]
							: unarrived.length === 0
								? []
								: [
										stops[0]?.status === 'arrived' ? stops[0].location : originOf(route),
										...unarrived.map((s) => s.location)
									];
					return queryRouteLegsGoogle(pts);
				},
				{ concurrency: GOOGLE_CONCURRENCY }
			);

			const timed: Timed[] = [];
			for (const [index, route] of routes.entries()) {
				const vehicle = route.vehicle_id;
				const origin = originOf(route);
				const stops = stopsOf.get(route.id) ?? [];

				const { perStop, routeEtaMinutes } = computeMultiStopEtas({
					origin,
					fallbackDestination: route.destination_location,
					stops: stops.map((s) => ({
						id: s.id,
						location: s.location,
						arrived: s.status === 'arrived'
					})),
					currentSpeedKmh: vehicle?.current_speed_kmh,
					legMinutes: googleLegSets[index] ?? null
				});
				const etaBefore = new Map(stops.map((stop) => [stop.id, stop.eta_minutes]));
				const found = {
					id: route.id,
					basis: basisOf(route, vehicle?.id ?? null, stops),
					eta_minutes: routeEtaMinutes === route.eta_minutes ? null : routeEtaMinutes,
					stops: perStop.filter((stop) => stop.eta_minutes !== etaBefore.get(stop.id))
				};

				const plannedOpt = DateTime.make(route.planned_arrival);
				if (Option.isNone(plannedOpt)) {
					yield* Effect.logWarning('Skipping route delay check: invalid planned_arrival instant', {
						route_id: route.id,
						route_number: route.route_number,
						planned_arrival: route.planned_arrival
					});
					timed.push({ ...found, delay: null });
					continue;
				}
				const projectedDt = DateTime.addDuration(nowDt, Duration.minutes(routeEtaMinutes));
				const delayMinutes = DateTime.isLessThanOrEqualTo(projectedDt, plannedOpt.value)
					? 0
					: Math.round(
							Duration.toMillis(DateTime.distance(plannedOpt.value, projectedDt)) / 60_000
						);
				timed.push({
					...found,
					delay:
						vehicle && delayMinutes >= DELAY_THRESHOLD_MINUTES
							? {
									vehicle_id: vehicle.id,
									severity: delayMinutes >= 45 ? 'critical' : 'warning',
									location: origin,
									summary: `${vehicle.registration_no} on ${route.route_number} (${route.destination_name}) projected ${delayMinutes} min late (ETA ${routeEtaMinutes} min).`
								}
							: null
				});
			}
			const asked: Asked = {
				timed: timed.filter(
					(route) => route.eta_minutes !== null || route.stops.length > 0 || route.delay !== null
				),
				used_google_routes: googleLegSets.some((legs) => legs !== null)
			};
			return asked;
		});

		// Google is asked for every route first. A batched read holds its guard only for its own batch, so nothing read
		// for the questions holds the writes: each is judged against its route as it stands now.
		const { timed, used_google_routes } = yield* ctx.query.routes(
			{
				name: 'eta',
				where: { status: { in: ['dispatched', 'en_route'] } },
				limit: ROUTES_AT_ONCE
			},
			function* (routes, { acc }) {
				const asked = yield* ask(routes);
				return {
					timed: [...acc.timed, ...asked.timed],
					used_google_routes: acc.used_google_routes || asked.used_google_routes
				};
			},
			{ initial: NOTHING_ASKED }
		);
		const timedOf = new Map(timed.map((route) => [route.id, route]));

		const write = Effect.fnUntraced(function* (
			routes: readonly Pick<
				Row<'routes'>,
				| 'id'
				| 'revision'
				| 'vehicle_id'
				| 'origin_location'
				| 'destination_location'
				| 'planned_arrival'
			>[]
		) {
			const { deliveries, fleet_alerts } = yield* Effect.all(
				{
					deliveries: ctx.query.deliveries({
						name: 'arrivals',
						where: {
							route_id: { in: routes.map((route) => route.id) },
							status: { in: ['pending', 'en_route', 'arrived'] }
						},
						order_by: { stop_sequence: 'asc' },
						limit: routes.length * 100,
						omit: ['arrived_at', 'eta_minutes']
					}),
					fleet_alerts: ctx.query.fleet_alerts({
						name: 'default',
						where: {
							route_id: { in: routes.map((route) => route.id) },
							alert_type: { eq: 'route_delay' },
							status: { in: ['open', 'acknowledged'] }
						},
						aggregate: { by: 'route_id' },
						limit: routes.length
					})
				},
				{ concurrency: 'unbounded' }
			);
			const stopsOf = byRoute(deliveries.rows);
			const delayed = new Set(fleet_alerts.rows.map((alert) => alert.key.route_id));

			const routeUpdates: WriteInput<'routes.update'>[number][] = [];
			const deliveryUpdates: WriteInput<'deliveries.update'>[number][] = [];
			const delayAlerts: WriteInput<'fleet_alerts.create'>[number][] = [];
			for (const { id, revision, vehicle_id, ...route } of routes) {
				const stops = stopsOf.get(id) ?? [];
				const times = timedOf.get(id);
				if (times === undefined || times.basis !== basisOf(route, vehicle_id, stops)) continue;
				if (times.eta_minutes !== null) {
					routeUpdates.push({
						target: { id, revision },
						set: { eta_minutes: times.eta_minutes }
					});
				}
				const revisionOf = new Map(stops.map((stop) => [stop.id, stop.revision]));
				for (const stop of times.stops) {
					const seen = revisionOf.get(stop.id);
					if (seen === undefined) continue;
					deliveryUpdates.push({
						target: { id: stop.id, revision: seen },
						set: { eta_minutes: stop.eta_minutes }
					});
				}
				if (times.delay !== null && !delayed.has(id)) {
					delayAlerts.push({
						...times.delay,
						route_id: id,
						alert_type: 'route_delay',
						recorded_at: ctx.now
					});
				}
			}

			if (routeUpdates.length > 0 || deliveryUpdates.length > 0 || delayAlerts.length > 0) {
				yield* ctx.transaction([
					...(routeUpdates.length > 0 ? [ctx.update.routes(routeUpdates)] : []),
					...(deliveryUpdates.length > 0 ? [ctx.update.deliveries(deliveryUpdates)] : []),
					...(delayAlerts.length > 0 ? [ctx.create.fleet_alerts(delayAlerts)] : [])
				]);
			}
			return { updated_routes: routeUpdates.length, delay_alerts_created: delayAlerts.length };
		});

		/** Writes the routes still waiting. A page whose routes moved or closed in that instant waits for the next pass. */
		const writeWaiting = (waiting: Written) =>
			ctx.query.routes(
				{
					name: 'assignment',
					where: {
						id: { in: waiting.unwritten },
						status: { in: ['dispatched', 'en_route'] }
					},
					omit: ['status'],
					limit: ROUTES_AT_ONCE
				},
				function* (routes, { acc }) {
					const done = yield* write(routes).pipe(
						Effect.catchIf(
							(error) =>
								error._tag === 'ActConflict' ||
								(error._tag === 'ActRefused' && error.code === 'locked'),
							() => Effect.succeed(null)
						)
					);
					return done === null
						? { ...acc, unwritten: [...acc.unwritten, ...routes.map((route) => route.id)] }
						: {
								...acc,
								updated_routes: acc.updated_routes + done.updated_routes,
								delay_alerts_created: acc.delay_alerts_created + done.delay_alerts_created
							};
				},
				{ initial: { ...waiting, unwritten: NO_ROUTES } }
			);

		let written: Written = {
			updated_routes: 0,
			delay_alerts_created: 0,
			unwritten: timed.map((route) => route.id)
		};
		for (let pass = 0; pass < WRITE_PASSES && written.unwritten.length > 0; pass += 1) {
			written = yield* writeWaiting(written);
		}
		const { unwritten, ...totals } = written;
		if (unwritten.length > 0) {
			yield* Effect.logWarning(
				'Arrival times were not saved: these routes kept changing while they were written',
				{ route_ids: unwritten }
			);
		}
		return { ...totals, used_google_routes };
	}
});
