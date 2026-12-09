import { DateTime, Duration, Effect, Option } from 'effect';
import { automation, instance_id, type Row } from '@norbital-ai/fuselage';
import { estimateEtaMinutes, type GeoPoint } from '../lib/geo.js';

const DELAY_THRESHOLD_MINUTES = 15;
const GOOGLE_CONCURRENCY = 8;
/** Active routes read and written together; a larger fleet is refreshed a batch at a time. */
const ROUTES_AT_ONCE = 100;
/** A dispatched or en-route route, with its vehicle's position and speed. */
type ActiveRoute = Pick<
	Row<'routes'>,
	| 'id'
	| 'revision'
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
/** What a refresh did, as it adds up over the batches. */
type Refreshed = {
	readonly updated_routes: number;
	readonly delay_alerts_created: number;
	readonly used_google_routes: boolean;
};

export default automation({
	description:
		'Recalculates live ETAs for all dispatched and en-route vehicles using current GPS coordinates and speed (or Google Routes traffic when connected), raising route_delay alerts when projected arrival slips.',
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
		const { sys_integration } = yield* ctx.query({
			sys_integration: {
				where: {
					integration: { eq: 'google_routes' },
					active: { eq: true },
					owner: { is_null: true }
				},
				fields: ['integration'],
				limit: 1
			}
		});
		const googleConn = sys_integration.rows[0];
		const googleAccount = googleConn ? instance_id('google_routes', googleConn) : null;
		const nowDt = DateTime.makeUnsafe(ctx.now);

		const queryGoogleEta = Effect.fnUntraced(function* (origin: GeoPoint, dest: GeoPoint) {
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
				if (Number.isFinite(seconds)) return Math.max(1, Math.ceil(seconds / 60));
			}
			return null;
		});

		/** One batch of active routes: their ETAs, and the delay alerts they earn. */
		const refresh = Effect.fnUntraced(function* (routes: readonly ActiveRoute[]) {
			const originOf = (route: ActiveRoute) =>
				route.vehicle_id?.last_location ?? route.origin_location;
			// the delay alerts these routes already have open: at most one per route
			const open = yield* ctx.query({
				fleet_alerts: {
					where: {
						route_id: { in: routes.map((route) => route.id) },
						alert_type: { eq: 'route_delay' },
						status: { in: ['open', 'acknowledged'] }
					},
					aggregate: { by: 'route_id' },
					limit: routes.length
				}
			});
			const delayed = new Set(
				open.fleet_alerts.rows.flatMap((a) => (a.key.route_id === null ? [] : [a.key.route_id]))
			);
			const routeUpdates = [];
			const delayAlerts = [];
			// Google requests in flight together, a few at a time: one sequential call per route would hold the page
			const googleEtas = yield* Effect.forEach(
				routes,
				(route) => queryGoogleEta(originOf(route), route.destination_location),
				{ concurrency: GOOGLE_CONCURRENCY }
			);

			for (const [index, route] of routes.entries()) {
				const vehicle = route.vehicle_id;
				const origin = originOf(route);
				const googleEta = googleEtas[index] ?? null;
				const nextEta =
					googleEta ??
					estimateEtaMinutes(origin, route.destination_location, vehicle?.current_speed_kmh);

				if (nextEta !== route.eta_minutes) {
					routeUpdates.push({
						target: { id: route.id, revision: route.revision },
						set: { eta_minutes: nextEta }
					});
				}

				const plannedOpt = DateTime.make(route.planned_arrival);
				if (Option.isNone(plannedOpt)) {
					yield* Effect.logWarning('Skipping route delay check: invalid planned_arrival instant', {
						route_id: route.id,
						route_number: route.route_number,
						planned_arrival: route.planned_arrival
					});
					continue;
				}
				const projectedDt = DateTime.addDuration(nowDt, Duration.minutes(nextEta));
				if (DateTime.isLessThanOrEqualTo(projectedDt, plannedOpt.value)) continue;
				const delayMinutes = Math.round(
					Duration.toMillis(DateTime.distance(plannedOpt.value, projectedDt)) / 60_000
				);
				if (vehicle && delayMinutes >= DELAY_THRESHOLD_MINUTES && !delayed.has(route.id)) {
					delayAlerts.push({
						vehicle_id: vehicle.id,
						route_id: route.id,
						alert_type: 'route_delay' as const,
						severity: delayMinutes >= 45 ? ('critical' as const) : ('warning' as const),
						recorded_at: ctx.now,
						location: origin,
						summary: `${vehicle.registration_no} on ${route.route_number} (${route.destination_name}) projected ${delayMinutes} min late (ETA ${nextEta} min).`
					});
				}
			}

			if (routeUpdates.length > 0 || delayAlerts.length > 0) {
				yield* ctx.act({
					...(routeUpdates.length > 0 ? { 'routes.update': routeUpdates } : {}),
					...(delayAlerts.length > 0 ? { 'fleet_alerts.create': delayAlerts } : {})
				});
			}

			const done: Refreshed = {
				updated_routes: routeUpdates.length,
				delay_alerts_created: delayAlerts.length,
				used_google_routes: googleEtas.some((eta) => eta !== null)
			};
			return done;
		});

		const none: Refreshed = {
			updated_routes: 0,
			delay_alerts_created: 0,
			used_google_routes: false
		};
		return yield* ctx.query(
			{
				routes: {
					where: { status: { in: ['dispatched', 'en_route'] } },
					fields: [
						'revision',
						'route_number',
						'title',
						'vehicle_id',
						'origin_location',
						'destination_name',
						'destination_location',
						'planned_arrival',
						'eta_minutes'
					],
					vehicle_id: { fields: ['registration_no', 'last_location', 'current_speed_kmh'] },
					limit: ROUTES_AT_ONCE
				}
			},
			function* (routes, { acc }) {
				const done = yield* refresh(routes);
				return {
					updated_routes: acc.updated_routes + done.updated_routes,
					delay_alerts_created: acc.delay_alerts_created + done.delay_alerts_created,
					used_google_routes: acc.used_google_routes || done.used_google_routes
				};
			},
			{ initial: none }
		);
	}
});
