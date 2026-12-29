import { Effect } from 'effect';
import { model, type WriteCtx } from '@norbital-ai/fuselage';
import { computeRouteDistanceKm, estimateEtaMinutes } from '../../../service/geo/+service.ts';
import {
	checkRouteBatchDispatchCompliance,
	collectRouteUpdateLookups,
	planRouteUpdates,
	type DispatchRefusal,
	type RouteUpdateChangeInput
} from '../../../service/dispatch/+service.ts';

const refuseDispatch = (verdict: DispatchRefusal, ctx: Pick<WriteCtx<'routes'>, 'refuse'>) => {
	switch (verdict.messageKey) {
		case 'errors.dispatch_vehicle_maintenance':
			return ctx.refuse('errors.dispatch_vehicle_maintenance', {
				field: verdict.field,
				values: verdict.values
			});
		case 'errors.dispatch_vehicle_expired':
			return ctx.refuse('errors.dispatch_vehicle_expired', {
				field: verdict.field,
				values: verdict.values
			});
		case 'errors.dispatch_driver_inactive':
			return ctx.refuse('errors.dispatch_driver_inactive', {
				field: verdict.field,
				values: verdict.values
			});
		case 'errors.dispatch_driver_license_expired':
			return ctx.refuse('errors.dispatch_driver_license_expired', {
				field: verdict.field,
				values: verdict.values
			});
		case 'errors.dispatch_driver_license_mismatch':
			return ctx.refuse('errors.dispatch_driver_license_mismatch', {
				field: verdict.field,
				values: verdict.values
			});
	}
};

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
			const inputs: RouteUpdateChangeInput<(typeof changes)[number]['set']>[] = changes.map(
				(c) => ({
					before: c.before,
					after: c.after,
					set: c.set,
					changedStatus: c.changed('status'),
					changedVehicle: c.changed('vehicle_id'),
					changedDriver: c.changed('driver_id'),
					changedGeometry: c.changed('origin_location', 'destination_location'),
					changedPlannedDistance: c.changed('planned_distance_km'),
					changedActualDistance: c.changed('actual_distance_km'),
					changedOdoOrTrack: c.changed('start_odometer_km', 'end_odometer_km', 'track')
				})
			);

			const { vehicleIds, driverIds, needStopsIds } = collectRouteUpdateLookups(inputs);
			const { vehicles, drivers, stops } = yield* Effect.all(
				{
					vehicles: ctx.query.vehicles({
						name: 'row',
						where: { id: { in: vehicleIds } },
						limit: vehicleIds.length + 10,
						as_of: 'write'
					}),
					drivers:
						driverIds.length > 0
							? ctx.query.drivers({
									name: 'default',
									where: { id: { in: driverIds } },
									limit: driverIds.length + 10,
									as_of: 'write'
								})
							: Effect.succeed({ rows: [] }),
					stops:
						needStopsIds.length > 0
							? ctx.query.deliveries({
									name: 'stop',
									where: {
										route_id: { in: needStopsIds },
										status: { in: ['pending', 'en_route', 'arrived'] }
									},
									order_by: { stop_sequence: 'asc' },
									limit: 10_000,
									as_of: 'write'
								})
							: Effect.succeed({ rows: [] })
				},
				{ concurrency: 'unbounded' }
			);

			const vehicleById = new Map(vehicles.rows.map((v) => [v.id, v]));
			const driverById = new Map(drivers.rows.map((d) => [d.id, d]));

			const verdict = checkRouteBatchDispatchCompliance({
				changes: inputs,
				vehicleById,
				driverById,
				today: ctx.today
			});
			if (!verdict.ok) return yield* refuseDispatch(verdict, ctx);

			const { sets, vehicleUpdates, stopUpdates } = planRouteUpdates({
				changes: inputs,
				vehicleById,
				stops: stops.rows,
				now: ctx.now
			});

			if (vehicleUpdates.length === 0 && stopUpdates.length === 0) return sets;
			return {
				sets,
				with: {
					vehicles: { update: vehicleUpdates },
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
