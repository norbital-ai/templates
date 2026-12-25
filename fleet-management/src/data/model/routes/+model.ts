import { BigDecimal, Effect } from 'effect';
import { model, type WriteInput } from '@norbital-ai/fuselage';
import {
	computeRouteDistanceKm,
	computeTrackDistanceKm,
	driverSatisfiesLicense,
	estimateEtaMinutes,
	formatBigDecimal,
	toDecimal
} from '../../../lib/geo.js';

const ZERO = BigDecimal.fromBigInt(0n);

/**
 * Dispatched routes and auto-captured unscheduled trips holding compressed GPS tracks,
 * odometer distance deltas, dispatch compliance guardrails, and linked delivery stops.
 */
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
				planned: { to: ['dispatched', 'en_route', 'cancelled'] },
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
		waypoints: { kind: 'custom', of: 'route_waypoints', optional: true },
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
		crew: { fields: ['status', 'vehicle_id', 'driver_id'] },
		/** What an arrival time is worked out from: its trail grows while Google is asked, which would stop the write. */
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
			const vehicleIds = [...new Set(changes.map((c) => c.after.vehicle_id))];
			const explicitDriverIds = [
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

			const allDriverIds = [
				...new Set([
					...explicitDriverIds,
					...vehicles.rows
						.map((v) => v.driver_id)
						.filter((id): id is NonNullable<typeof id> => id != null)
				])
			];
			const driversRes =
				allDriverIds.length > 0
					? (yield* ctx.query.drivers({
							name: 'default',
							where: { id: { in: allDriverIds } },
							limit: allDriverIds.length + 10,
							as_of: 'write'
						})).rows
					: [];
			const driverById = new Map(driversRes.map((d) => [d.id, d]));

			for (const { after } of changes) {
				if (
					after.kind === 'dispatched' &&
					(after.status === 'dispatched' || after.status === 'en_route')
				) {
					const vehicle = vehicleById.get(after.vehicle_id);
					if (vehicle) {
						if (vehicle.status === 'maintenance') {
							return yield* ctx.refuse('errors.dispatch_vehicle_maintenance', {
								field: 'vehicle_id',
								values: { plate: vehicle.registration_no }
							});
						}
						if (
							(vehicle.insurance_expiry != null && vehicle.insurance_expiry < ctx.today) ||
							(vehicle.road_tax_expiry != null && vehicle.road_tax_expiry < ctx.today) ||
							(vehicle.inspection_expiry != null && vehicle.inspection_expiry < ctx.today)
						) {
							return yield* ctx.refuse('errors.dispatch_vehicle_expired', {
								field: 'vehicle_id',
								values: { plate: vehicle.registration_no }
							});
						}
						const resolvedDriverId = after.driver_id ?? vehicle.driver_id;
						const driver = resolvedDriverId != null ? driverById.get(resolvedDriverId) : undefined;
						if (driver) {
							if (driver.status !== 'active') {
								return yield* ctx.refuse('errors.dispatch_driver_inactive', {
									field: 'driver_id',
									values: { driver: driver.full_name }
								});
							}
							if (driver.license_expiry != null && driver.license_expiry < ctx.today) {
								return yield* ctx.refuse('errors.dispatch_driver_license_expired', {
									field: 'driver_id',
									values: { driver: driver.full_name }
								});
							}
							if (!driverSatisfiesLicense(driver.license_class, vehicle.required_license_class)) {
								return yield* ctx.refuse('errors.dispatch_driver_license_mismatch', {
									field: 'driver_id',
									values: {
										driver: driver.full_name,
										required: vehicle.required_license_class
									}
								});
							}
						}
					}
				}
			}

			return changes.map(({ set, after }) => {
				const vehicle = vehicleById.get(after.vehicle_id);
				const plannedDistance = computeRouteDistanceKm(
					after.origin_location,
					after.destination_location,
					after.waypoints
				);
				const etaOrigin = vehicle?.last_location ?? after.origin_location;
				const eta =
					after.eta_minutes ??
					estimateEtaMinutes(etaOrigin, after.destination_location, vehicle?.current_speed_kmh);
				const startOdo =
					after.start_odometer_km ??
					(after.status === 'en_route' ? (vehicle?.odometer_km ?? null) : null);
				return {
					...set,
					...(after.driver_id == null && vehicle?.driver_id != null
						? { driver_id: vehicle.driver_id }
						: {}),
					...(startOdo != null ? { start_odometer_km: startOdo } : {}),
					planned_distance_km: plannedDistance,
					eta_minutes: eta
				};
			});
		},
		// a trip is opened for a vehicle already on the road; like any route it starts planned, and departs by its own move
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
		fields: { exclude: ['kind', 'planned_distance_km'] },
		transform: function* (changes, ctx) {
			const vehicleIds = [
				...new Set(changes.flatMap((c) => [c.before.vehicle_id, c.after.vehicle_id]))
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
					(c.after.status === 'dispatched' || c.after.status === 'en_route') &&
					(c.changed('status') || c.changed('vehicle_id') || c.changed('driver_id'));
				if (!enteringActive) continue;

				const vehicle = vehicleById.get(c.after.vehicle_id);
				if (vehicle) {
					if (vehicle.status === 'maintenance') {
						return yield* ctx.refuse('errors.dispatch_vehicle_maintenance', {
							field: 'vehicle_id',
							values: { plate: vehicle.registration_no }
						});
					}
					if (
						(vehicle.insurance_expiry != null && vehicle.insurance_expiry < ctx.today) ||
						(vehicle.road_tax_expiry != null && vehicle.road_tax_expiry < ctx.today) ||
						(vehicle.inspection_expiry != null && vehicle.inspection_expiry < ctx.today)
					) {
						return yield* ctx.refuse('errors.dispatch_vehicle_expired', {
							field: 'vehicle_id',
							values: { plate: vehicle.registration_no }
						});
					}
					const driver = c.after.driver_id != null ? driverById.get(c.after.driver_id) : undefined;
					if (driver) {
						if (driver.status !== 'active') {
							return yield* ctx.refuse('errors.dispatch_driver_inactive', {
								field: 'driver_id',
								values: { driver: driver.full_name }
							});
						}
						if (driver.license_expiry != null && driver.license_expiry < ctx.today) {
							return yield* ctx.refuse('errors.dispatch_driver_license_expired', {
								field: 'driver_id',
								values: { driver: driver.full_name }
							});
						}
						if (!driverSatisfiesLicense(driver.license_class, vehicle.required_license_class)) {
							return yield* ctx.refuse('errors.dispatch_driver_license_mismatch', {
								field: 'driver_id',
								values: {
									driver: driver.full_name,
									required: vehicle.required_license_class
								}
							});
						}
					}
				}
			}

			// a route's stops set out with it, and go back to the unrouted queue when it is called off
			const movedIds = changes.flatMap(({ after, changed }) =>
				changed('status') &&
				(after.status === 'dispatched' ||
					after.status === 'en_route' ||
					after.status === 'cancelled')
					? [after.id]
					: []
			);
			const statusById = new Map(changes.map(({ after }) => [after.id, after.status]));
			const stops =
				movedIds.length === 0
					? []
					: (yield* ctx.query.deliveries({
							name: 'stop',
							where: {
								route_id: { in: movedIds },
								status: { in: ['pending', 'en_route', 'arrived'] }
							},
							limit: 10_000,
							as_of: 'write'
						})).rows;
			const stopUpdates = stops.flatMap((stop): WriteInput<'deliveries.update'>[number][] => {
				const { id, revision, route_id, status } = stop;
				if (route_id === null) return [];
				const target = { id, revision };
				if (statusById.get(route_id) === 'cancelled')
					return [{ target, set: { route_id: null, status: 'pending' as const } }];
				return status === 'pending' ? [{ target, set: { status: 'en_route' as const } }] : [];
			});

			const vehicleUpdates = new Map<
				(typeof vehicleIds)[number],
				{
					readonly target: { readonly id: (typeof vehicleIds)[number]; readonly revision: number };
					readonly set: { readonly status: 'available' | 'en_route' };
				}
			>();

			const sets = changes.map((c) => {
				const vehicle = vehicleById.get(c.after.vehicle_id);
				const priorVehicle =
					c.before.vehicle_id !== c.after.vehicle_id
						? vehicleById.get(c.before.vehicle_id)
						: undefined;

				const geometryChanged = c.changed('origin_location', 'destination_location', 'waypoints');
				const plannedDistance = geometryChanged
					? computeRouteDistanceKm(
							c.after.origin_location,
							c.after.destination_location,
							c.after.waypoints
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
						? effStart != null &&
							effEnd != null &&
							BigDecimal.isGreaterThanOrEqualTo(toDecimal(effEnd, ZERO), toDecimal(effStart, ZERO))
							? formatBigDecimal(
									BigDecimal.subtract(toDecimal(effEnd, ZERO), toDecimal(effStart, ZERO)),
									2
								)
							: c.after.track && c.after.track.length >= 2
								? computeTrackDistanceKm(c.after.track)
								: undefined
						: undefined;

				const etaMinutes = reachedDestination
					? 0
					: geometryChanged && !c.changed('eta_minutes')
						? estimateEtaMinutes(
								vehicle?.last_location ?? c.after.origin_location,
								c.after.destination_location,
								vehicle?.current_speed_kmh
							)
						: undefined;

				const isActive = c.after.status === 'dispatched' || c.after.status === 'en_route';
				const wasActive = c.before.status === 'dispatched' || c.before.status === 'en_route';

				// a vehicle's destination is its active route's: only its status follows the route here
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
						isActive &&
						c.after.status === 'en_route' &&
						(statusChanged || c.changed('vehicle_id'))
					) {
						vehicleUpdates.set(vehicle.id, {
							target: { id: vehicle.id, revision: vehicle.revision },
							set: { status: 'en_route' }
						});
					} else if (
						statusChanged &&
						(c.after.status === 'completed' || c.after.status === 'cancelled')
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

			if (vehicleUpdates.size === 0 && stopUpdates.length === 0) return sets;
			return {
				sets,
				with: {
					vehicles: { update: [...vehicleUpdates.values()] },
					deliveries: { update: stopUpdates }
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
			// deleting would leave these on the road with no route; calling the route off returns them to the queue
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
