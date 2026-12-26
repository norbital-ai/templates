import { Effect } from 'effect';
import { model, type Id, type WriteInput } from '@norbital-ai/fuselage';
import {
	computeMultiStopEtas,
	computeRouteDistanceKm,
	estimateEtaMinutes
} from '../../../lib/geo.js';
import { checkDispatchCompliance, deriveActualDistanceKm } from './dispatch.js';

const isActive = (status: string) => status === 'dispatched' || status === 'en_route';

export default model('routes', {
	description: 'models.routes.description',
	icon: 'lucide:route',
	record_label:
		"record.route_number != null ? record.route_number + ' · ' + record.title : record.title",
	fields: {
		route_number: { kind: 'seq', pattern: 'RTE-{yyyy}-{000}' },
		title: { kind: 'text' },
		kind: {
			kind: 'enum',
			values: ['dispatched', 'unscheduled_trip'],
			default: 'dispatched'
		},
		status: {
			kind: 'state',
			initial: 'planned',
			states: {
				planned: { to: ['dispatched', 'en_route', 'completed', 'cancelled'] },
				dispatched: { to: ['en_route', 'cancelled'] },
				en_route: { to: ['arrived', 'completed', 'cancelled'] },
				arrived: { to: ['completed'] },
				completed: { to: [] },
				cancelled: { to: [] }
			}
		},
		origin_name: { kind: 'text' },
		origin_location: { kind: 'point' },
		destination_name: { kind: 'text' },
		destination_location: { kind: 'point' },
		track: { kind: 'custom', of: 'route_track', optional: true },
		planned_departure: { kind: 'instant' },
		planned_arrival: { kind: 'instant' },
		actual_departure: { kind: 'instant', optional: true },
		actual_arrival: { kind: 'instant', optional: true },
		planned_distance_km: { kind: 'decimal', scale: 2, default: 0 },
		start_odometer_km: { kind: 'decimal', scale: 1, optional: true },
		end_odometer_km: { kind: 'decimal', scale: 1, optional: true },
		actual_distance_km: { kind: 'decimal', scale: 2, optional: true },
		idle_minutes: { kind: 'int', min: 0, default: 0 },
		eta_minutes: { kind: 'int', min: 0, optional: true },
		max_speed_recorded_kmh: { kind: 'decimal', scale: 1, optional: true },
		cargo_notes: { kind: 'text', format: 'markdown', optional: true },
		vehicle_id: {
			kind: 'ref',
			to: 'vehicles',
			inverse: 'routes',
			on_delete: 'restrict'
		},
		driver_id: {
			kind: 'ref',
			to: 'drivers',
			inverse: 'routes',
			optional: true,
			on_delete: 'set_null'
		}
	},
	constraints: {
		valid_window: { check: { planned_arrival: { gte: { field: 'planned_departure' } } } },
		valid_actual_distance: {
			check: {
				or: [{ actual_distance_km: { is_null: true } }, { actual_distance_km: { gte: 0 } }]
			}
		},
		valid_odometers: {
			check: {
				and: [
					{ or: [{ start_odometer_km: { is_null: true } }, { start_odometer_km: { gte: 0 } }] },
					{ or: [{ end_odometer_km: { is_null: true } }, { end_odometer_km: { gte: 0 } }] }
				]
			}
		},
		closed_locked: {
			locked: { status: { in: ['completed', 'cancelled'] } },
			except: ['cargo_notes']
		}
	},
	indexes: {
		by_vehicle_status: { on: ['vehicle_id', 'status'] },
		by_driver_status: { on: ['driver_id', 'status'] },
		by_status: { on: ['status', 'planned_departure'] },
		by_kind: { on: ['kind'] },
		find: { text: ['route_number', 'title', 'origin_name', 'destination_name', 'cargo_notes'] }
	},
	queries: {
		default: {
			fields: 'all',
			vehicle_id: {
				fields: ['registration_no', 'vehicle_name', 'status', 'current_speed_kmh', 'last_location']
			},
			driver_id: { fields: ['employee_code', 'full_name', 'phone'] }
		},
		row: { fields: 'all' },
		/** Which vehicle and driver a route holds. */
		crew: { fields: ['kind', 'status', 'vehicle_id', 'driver_id'] },
		/** What a route's planned distance is worked out from, and whom an alert about one of its stops names. */
		course: {
			fields: [
				'status',
				'vehicle_id',
				'driver_id',
				'origin_location',
				'destination_location',
				'planned_distance_km'
			]
		},
		/** What an arrival time still holds for. Only the status moves with a ping, so the write's read leaves that out. */
		assignment: {
			fields: ['status', 'vehicle_id', 'origin_location', 'destination_location', 'planned_arrival']
		},
		/** What an arrival time is worked out from, where its vehicle is included. */
		eta: {
			fields: [
				'route_number',
				'status',
				'origin_location',
				'destination_name',
				'destination_location',
				'planned_arrival',
				'eta_minutes'
			],
			vehicle_id: { fields: ['registration_no', 'last_location', 'current_speed_kmh'] }
		},
		/** An open route on the operations board: its place and progress, never its trail. */
		board: {
			fields: [
				'route_number',
				'title',
				'status',
				'origin_location',
				'destination_name',
				'destination_location',
				'planned_departure',
				'eta_minutes',
				'vehicle_id',
				'driver_id'
			],
			vehicle_id: { fields: ['registration_no', 'last_location'] },
			driver_id: { fields: ['full_name'] }
		}
	},
	create: {
		fields: { exclude: ['status', 'actual_arrival', 'planned_distance_km', 'actual_distance_km'] },
		transform: function* (changes, ctx) {
			const unassigned = changes.flatMap(({ after }) =>
				after.driver_id == null ? [after.vehicle_id] : []
			);
			const untimed = changes.flatMap(({ after }) =>
				after.eta_minutes == null ? [after.vehicle_id] : []
			);
			const { plates, positions } = yield* Effect.all(
				{
					plates: ctx.query.vehicles({
						name: 'plate',
						where: { id: { in: unassigned } },
						limit: Math.max(1, unassigned.length),
						as_of: 'write'
					}),
					positions: ctx.query.vehicles({
						name: 'position',
						where: { id: { in: untimed } },
						limit: Math.max(1, untimed.length),
						as_of: 'write'
					})
				},
				{ concurrency: 'unbounded' }
			);
			const driverOf = new Map(plates.rows.map((v) => [v.id, v.driver_id]));
			const positionOf = new Map(positions.rows.map((v) => [v.id, v]));

			return changes.map(({ set, after }) => {
				const driver = driverOf.get(after.vehicle_id);
				const vehicle = positionOf.get(after.vehicle_id);
				const plannedDistance = computeRouteDistanceKm(
					after.origin_location,
					after.destination_location
				);
				const etaOrigin = vehicle?.last_location ?? after.origin_location;
				const eta =
					after.eta_minutes ??
					estimateEtaMinutes(etaOrigin, after.destination_location, vehicle?.current_speed_kmh);
				return {
					...set,
					...(driver != null ? { driver_id: driver } : {}),
					planned_distance_km: plannedDistance,
					eta_minutes: eta
				};
			});
		},
		effect: function* (changes, ctx) {
			const opened = changes.flatMap(({ after }) =>
				after.kind === 'unscheduled_trip' ? [after.id] : []
			);
			if (opened.length === 0) return;
			const routes = yield* ctx.query.routes({
				name: 'row',
				where: { id: { in: opened }, status: { eq: 'planned' } },
				limit: opened.length
			});
			if (routes.rows.length === 0) return;
			yield* ctx.update.routes(
				routes.rows.map((target) => ({
					target,
					set: { status: 'en_route' as const }
				}))
			);
		}
	},
	update: {
		fields: { exclude: ['kind'] },
		transform: function* (changes, ctx) {
			// a vehicle's readings move with every ping, so only a change that draws on them reads them
			const vehicleIds = [
				...new Set(
					changes.flatMap((c) => {
						const active = isActive(c.after.status);
						const drawsOnVehicle =
							c.changed('status') ||
							(c.changed('vehicle_id', 'driver_id') && (active || isActive(c.before.status))) ||
							(c.changed('origin_location', 'destination_location') &&
								(active || c.set.eta_minutes === undefined));
						return drawsOnVehicle ? [c.before.vehicle_id, c.after.vehicle_id] : [];
					})
				)
			];
			const driverIds = [
				...new Set(
					changes
						.map((c) => c.after.driver_id)
						.filter((id): id is NonNullable<typeof id> => id != null)
				)
			];
			const vehicles = yield* ctx.query.vehicles({
				name: 'row',
				where: { id: { in: vehicleIds } },
				limit: vehicleIds.length + 10,
				as_of: 'write'
			});
			const vehicleById = new Map(vehicles.rows.map((v) => [v.id, v]));

			const driversRes =
				driverIds.length > 0
					? (yield* ctx.query.drivers({
							name: 'default',
							where: { id: { in: driverIds } },
							limit: driverIds.length + 10,
							as_of: 'write'
						})).rows
					: [];
			const driverById = new Map(driversRes.map((d) => [d.id, d]));

			for (const c of changes) {
				const enteringActive =
					c.after.kind === 'dispatched' &&
					isActive(c.after.status) &&
					(c.changed('status') || c.changed('vehicle_id') || c.changed('driver_id'));
				if (!enteringActive) continue;

				const vehicle = vehicleById.get(c.after.vehicle_id);
				if (!vehicle) continue;
				const driver = c.after.driver_id != null ? driverById.get(c.after.driver_id) : undefined;
				const verdict = checkDispatchCompliance({ vehicle, driver, today: ctx.today });
				if (!verdict.ok) {
					switch (verdict.messageKey) {
						case 'errors.dispatch_vehicle_maintenance':
							return yield* ctx.refuse('errors.dispatch_vehicle_maintenance', {
								field: verdict.field,
								values: verdict.values
							});
						case 'errors.dispatch_vehicle_expired':
							return yield* ctx.refuse('errors.dispatch_vehicle_expired', {
								field: verdict.field,
								values: verdict.values
							});
						case 'errors.dispatch_driver_inactive':
							return yield* ctx.refuse('errors.dispatch_driver_inactive', {
								field: verdict.field,
								values: verdict.values
							});
						case 'errors.dispatch_driver_license_expired':
							return yield* ctx.refuse('errors.dispatch_driver_license_expired', {
								field: verdict.field,
								values: verdict.values
							});
						case 'errors.dispatch_driver_license_mismatch':
							return yield* ctx.refuse('errors.dispatch_driver_license_mismatch', {
								field: verdict.field,
								values: verdict.values
							});
					}
				}
			}

			const needStopsIds = changes.flatMap(({ after, changed }) =>
				(changed('status') &&
					(after.status === 'dispatched' ||
						after.status === 'en_route' ||
						after.status === 'cancelled')) ||
				changed('origin_location', 'destination_location')
					? [after.id]
					: []
			);
			const stops =
				needStopsIds.length === 0
					? []
					: (yield* ctx.query.deliveries({
							name: 'stop',
							where: {
								route_id: { in: needStopsIds },
								status: { in: ['pending', 'en_route', 'arrived'] }
							},
							order_by: { stop_sequence: 'asc' },
							limit: 10_000,
							as_of: 'write'
						})).rows;

			const stopsByRoute = new Map<Id<'routes'>, (typeof stops)[number][]>();
			for (const stop of stops) {
				if (stop.route_id === null) continue;
				const list = stopsByRoute.get(stop.route_id) ?? [];
				list.push(stop);
				stopsByRoute.set(stop.route_id, list);
			}

			const stopUpdates = new Map<Id<'deliveries'>, WriteInput<'deliveries.update'>[number]>();
			const vehicleUpdates = new Map<
				Id<'vehicles'>,
				{
					readonly target: { readonly id: Id<'vehicles'>; readonly revision: number };
					readonly set: { readonly status: 'available' | 'en_route' };
				}
			>();

			const sets = changes.map((c) => {
				const vehicle = vehicleById.get(c.after.vehicle_id);
				const priorVehicle =
					c.before.vehicle_id !== c.after.vehicle_id
						? vehicleById.get(c.before.vehicle_id)
						: undefined;

				const routeStops = stopsByRoute.get(c.after.id) ?? [];
				const geometryChanged = c.changed('origin_location', 'destination_location');
				const plannedDistance =
					geometryChanged && !c.changed('planned_distance_km')
						? computeRouteDistanceKm(
								c.after.origin_location,
								c.after.destination_location,
								routeStops.map((s) => s.location)
							)
						: undefined;

				const statusChanged = c.changed('status');
				const actualDeparture =
					statusChanged && c.after.status === 'en_route' && c.after.actual_departure == null
						? ctx.now
						: undefined;
				const reachedDestination =
					statusChanged && (c.after.status === 'arrived' || c.after.status === 'completed');
				const actualArrival =
					reachedDestination && c.after.actual_arrival == null ? ctx.now : undefined;

				const startOdo =
					statusChanged &&
					c.after.status === 'en_route' &&
					c.after.start_odometer_km == null &&
					vehicle?.odometer_km != null
						? vehicle.odometer_km
						: undefined;
				const endOdo =
					reachedDestination && c.after.end_odometer_km == null && vehicle?.odometer_km != null
						? vehicle.odometer_km
						: undefined;

				const effStart = startOdo ?? c.after.start_odometer_km;
				const effEnd = endOdo ?? c.after.end_odometer_km;
				const derivedActualDist =
					!c.changed('actual_distance_km') &&
					(startOdo !== undefined ||
						endOdo !== undefined ||
						c.changed('start_odometer_km', 'end_odometer_km', 'track') ||
						reachedDestination)
						? (deriveActualDistanceKm({
								startOdometerKm: effStart,
								endOdometerKm: effEnd,
								track: c.after.track
							}) ?? undefined)
						: undefined;

				const nowActive = isActive(c.after.status);
				const wasActive = isActive(c.before.status);
				const becameActive = statusChanged && nowActive;

				const multiEta =
					!reachedDestination && (geometryChanged || becameActive)
						? computeMultiStopEtas({
								origin: vehicle?.last_location ?? c.after.origin_location,
								fallbackDestination: c.after.destination_location,
								stops: routeStops.map((s) => ({
									id: s.id,
									location: s.location,
									arrived: s.status === 'arrived'
								})),
								currentSpeedKmh: vehicle?.current_speed_kmh
							})
						: null;
				const etaByStopId =
					multiEta === null
						? null
						: new Map(multiEta.perStop.map((item) => [item.id, item.eta_minutes]));

				if (statusChanged && c.after.status === 'cancelled') {
					for (const stop of routeStops) {
						stopUpdates.set(stop.id, {
							target: { id: stop.id, revision: stop.revision },
							set: {
								route_id: null,
								status: 'pending' as const,
								eta_minutes: null,
								arrived_at: null
							}
						});
					}
				} else if (becameActive || (geometryChanged && nowActive)) {
					for (const stop of routeStops) {
						const moveEnRoute = becameActive && stop.status === 'pending';
						// a writer that brings the route's arrival time brings its stops' too
						const stopEta =
							moveEnRoute || c.set.eta_minutes === undefined
								? etaByStopId?.get(stop.id)
								: undefined;
						if (moveEnRoute || stopEta !== undefined) {
							stopUpdates.set(stop.id, {
								target: { id: stop.id, revision: stop.revision },
								set: {
									...(moveEnRoute ? { status: 'en_route' as const } : {}),
									...(stopEta !== undefined ? { eta_minutes: stopEta } : {})
								}
							});
						}
					}
				}

				const etaMinutes = reachedDestination
					? 0
					: multiEta !== null && c.set.eta_minutes === undefined
						? multiEta.routeEtaMinutes
						: undefined;

				if (priorVehicle !== undefined && wasActive && priorVehicle.status !== 'maintenance') {
					vehicleUpdates.set(priorVehicle.id, {
						target: { id: priorVehicle.id, revision: priorVehicle.revision },
						set: { status: 'available' }
					});
				}

				if (
					vehicle !== undefined &&
					c.after.kind === 'dispatched' &&
					vehicle.status !== 'maintenance'
				) {
					if (
						nowActive &&
						c.after.status === 'en_route' &&
						(statusChanged || c.changed('vehicle_id')) &&
						vehicle.status !== 'en_route'
					) {
						vehicleUpdates.set(vehicle.id, {
							target: { id: vehicle.id, revision: vehicle.revision },
							set: { status: 'en_route' }
						});
					} else if (
						statusChanged &&
						(c.after.status === 'completed' || c.after.status === 'cancelled') &&
						vehicle.status !== 'available'
					) {
						vehicleUpdates.set(vehicle.id, {
							target: { id: vehicle.id, revision: vehicle.revision },
							set: { status: 'available' }
						});
					}
				}

				return {
					...c.set,
					...(plannedDistance !== undefined ? { planned_distance_km: plannedDistance } : {}),
					...(actualDeparture !== undefined ? { actual_departure: actualDeparture } : {}),
					...(actualArrival !== undefined ? { actual_arrival: actualArrival } : {}),
					...(startOdo !== undefined ? { start_odometer_km: startOdo } : {}),
					...(endOdo !== undefined ? { end_odometer_km: endOdo } : {}),
					...(derivedActualDist !== undefined ? { actual_distance_km: derivedActualDist } : {}),
					...(etaMinutes !== undefined ? { eta_minutes: etaMinutes } : {})
				};
			});

			if (vehicleUpdates.size === 0 && stopUpdates.size === 0) return sets;
			return {
				sets,
				with: {
					vehicles: { update: [...vehicleUpdates.values()] },
					deliveries: { update: [...stopUpdates.values()] }
				}
			};
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			const activeVehicleIds = [
				...new Set(
					changes
						.filter(
							(c) =>
								c.before.kind === 'dispatched' &&
								(c.before.status === 'dispatched' ||
									c.before.status === 'en_route' ||
									c.before.status === 'arrived')
						)
						.map((c) => c.before.vehicle_id)
				)
			];
			const { vehicles, deliveries } = yield* Effect.all(
				{
					vehicles: ctx.query.vehicles({
						name: 'row',
						where: { id: { in: activeVehicleIds }, status: { ne: 'maintenance' } },
						limit: Math.max(1, activeVehicleIds.length),
						as_of: 'write'
					}),
					deliveries: ctx.query.deliveries({
						name: 'row',
						where: {
							route_id: { in: changes.map((c) => c.before.id) },
							status: { in: ['en_route', 'arrived'] }
						},
						limit: 1,
						as_of: 'write'
					})
				},
				{ concurrency: 'unbounded' }
			);
			if (deliveries.rows.length > 0) return yield* ctx.refuse('errors.route_stops_under_way');
			if (vehicles.rows.length === 0) return;

			return {
				with: {
					vehicles: {
						update: vehicles.rows.map((v) => ({
							target: { id: v.id, revision: v.revision },
							set: { status: 'available' as const }
						}))
					}
				}
			};
		}
	}
});
