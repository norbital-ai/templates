import { Effect } from 'effect';
import { model } from '@norbital-ai/fuselage';
import { parseInstantMs, serviceKmDue } from '../../../service/geo/+service.ts';
import {
	applyVehicleTelemetrySnapshot,
	evaluateTelemetryEffects,
	type TelemetryVehicleChange
} from '../../../service/telemetry/+service.ts';

const MAX_ACTIVE_GEOFENCES = 1000;

export default model('vehicles', {
	description: 'models.vehicles.description',
	icon: 'lucide:truck',
	record_label: "record.registration_no + ' · ' + record.vehicle_name",
	fields: {
		registration_no: { kind: 'text' },
		vehicle_name: { kind: 'text' },
		vehicle_type: {
			kind: 'enum',
			values: ['van', 'lorry', 'tipper', 'crane_truck', 'trailer', 'pickup', 'tanker', 'car'],
			default: 'lorry'
		},
		transponder_id: { kind: 'text' },
		status: {
			kind: 'enum',
			values: ['available', 'en_route', 'idle', 'stopped', 'maintenance', 'offline'],
			default: 'available'
		},
		driver_id: {
			kind: 'ref',
			to: 'drivers',
			inverse: 'vehicles',
			optional: true,
			on_delete: 'set_null'
		},
		required_license_class: {
			kind: 'enum',
			values: ['class_3', 'class_4', 'class_5', 'hazmat', 'crane'],
			default: 'class_3'
		},
		tank_capacity_l: { kind: 'decimal', scale: 1, optional: true },
		insurance_expiry: { kind: 'date', optional: true },
		road_tax_expiry: { kind: 'date', optional: true },
		inspection_expiry: { kind: 'date', optional: true },
		service_interval_km: { kind: 'int', min: 1, default: 15000, optional: true },
		next_service_km: { kind: 'decimal', scale: 1, optional: true },
		next_service_date: { kind: 'date', optional: true },
		service_due: { kind: 'bool', default: false, hidden: true },
		last_location: { kind: 'point', optional: true },
		current_speed_kmh: { kind: 'decimal', scale: 1, default: 0 },
		speed_limit_kmh: { kind: 'decimal', scale: 1, default: 70 },
		heading_deg: { kind: 'decimal', scale: 1, optional: true },
		ignition_on: { kind: 'bool', default: false },
		odometer_km: { kind: 'decimal', scale: 1, default: 0 },
		fuel_pct: { kind: 'decimal', scale: 1, optional: true },
		last_ping_at: { kind: 'instant', optional: true },
		idle_since: { kind: 'instant', optional: true },
		active_geofences: { kind: 'ref', to: 'geofences', many: true, optional: true },
		notes: { kind: 'text', format: 'markdown', optional: true },
		is_overspeed: {
			kind: 'bool',
			computed: 'current_speed_kmh > speed_limit_kmh'
		}
	},
	constraints: {
		registration_no: { unique: ['registration_no'] },
		transponder_id: { unique: ['transponder_id'], import_key: true },
		valid_speed: { check: { current_speed_kmh: { gte: 0 }, speed_limit_kmh: { gt: 0 } } },
		valid_odometer: { check: { odometer_km: { gte: 0 } } },
		valid_fuel: {
			check: {
				or: [{ fuel_pct: { is_null: true } }, { fuel_pct: { gte: 0, lte: 100 } }]
			}
		},
		valid_tank: {
			check: {
				or: [{ tank_capacity_l: { is_null: true } }, { tank_capacity_l: { gt: 0 } }]
			}
		},
		valid_next_service: {
			check: {
				or: [{ next_service_km: { is_null: true } }, { next_service_km: { gte: 0 } }]
			}
		}
	},
	indexes: {
		by_status: { on: ['status'] },
		by_driver: { on: ['driver_id'] },
		find: { text: ['registration_no', 'vehicle_name', 'transponder_id'] }
	},
	queries: {
		default: {
			fields: 'all',
			driver_id: { fields: ['employee_code', 'full_name', 'phone'] }
		},
		row: { fields: 'all' },
		/** What a message names a vehicle by. */
		plate: { fields: ['registration_no', 'driver_id'] },
		/** The geofences a vehicle is inside. */
		zones: { fields: ['active_geofences'] },
		/** What tells a vehicle gone silent, asked only for those already silent: every ping moves it. */
		signal: {
			fields: [
				'registration_no',
				'transponder_id',
				'status',
				'driver_id',
				'last_location',
				'last_ping_at'
			]
		},
		/** The papers a vehicle needs on the road. No ping moves them. */
		documents: {
			fields: ['registration_no', 'insurance_expiry', 'road_tax_expiry', 'inspection_expiry']
		},
		/** When a vehicle's next service falls. No ping moves it. */
		service: { fields: ['registration_no', 'next_service_km', 'next_service_date'] },
		/** How far a vehicle near its service has driven: every ping moves it. */
		odometer: { fields: ['odometer_km', 'service_due'] },
		/** Where a vehicle is and what it is doing: every ping moves it. */
		position: { fields: ['status', 'last_location', 'current_speed_kmh'] },
		/** What a plan picks a vehicle by. Only its status moves with a ping, so a plan's read leaves that out. */
		crew: {
			fields: [
				'registration_no',
				'status',
				'driver_id',
				'required_license_class',
				'insurance_expiry',
				'road_tax_expiry',
				'inspection_expiry'
			]
		}
	},
	create: {
		fields: 'all',
		transform: function* (changes) {
			return changes.map((c) => ({
				...c.set,
				service_due: serviceKmDue(c.after.odometer_km, c.after.next_service_km)
			}));
		}
	},
	update: {
		fields: 'all',
		transform: function* (changes, ctx) {
			const hasLocationChange = changes.some(
				(c) => c.changed('last_location') || c.changed('last_ping_at')
			);
			const zonesRead = hasLocationChange
				? yield* ctx.query.geofences({
						name: 'default',
						where: { active: { eq: true } },
						limit: MAX_ACTIVE_GEOFENCES,
						as_of: 'write'
					})
				: null;
			if (zonesRead !== null && zonesRead.next !== null) {
				return yield* ctx.refuse('errors.too_many_active_geofences', {
					values: { max: MAX_ACTIVE_GEOFENCES }
				});
			}
			const activeZones = zonesRead?.rows ?? [];

			return changes.map((c) => {
				const isTelemetryUpdate =
					c.changed('last_ping_at') || (c.changed('last_location') && c.after.last_ping_at != null);
				if (!isTelemetryUpdate) {
					return {
						...c.set,
						service_due: serviceKmDue(c.after.odometer_km, c.after.next_service_km)
					};
				}
				const { patch } = applyVehicleTelemetrySnapshot({
					before: c.before,
					after: c.after,
					activeZones,
					now: ctx.now
				});
				return { ...c.set, ...patch };
			});
		},
		effect: function* (changes, ctx) {
			const telemetryChanges: TelemetryVehicleChange[] = [];
			for (const c of changes) {
				if (c.after.last_location == null || c.after.last_ping_at == null) continue;
				if (!c.changed('last_ping_at') && !c.changed('last_location')) continue;
				const beforeMs = parseInstantMs(c.before.last_ping_at);
				const afterMs = parseInstantMs(c.after.last_ping_at);
				if (beforeMs !== null && afterMs !== null && afterMs < beforeMs) {
					continue;
				}
				telemetryChanges.push({
					before: c.before,
					after: {
						...c.after,
						last_location: c.after.last_location,
						last_ping_at: c.after.last_ping_at
					}
				});
			}
			if (telemetryChanges.length === 0) return;

			const vehicleIds = [...new Set(telemetryChanges.map((c) => c.after.id))];
			const zoneIds = [
				...new Set(
					telemetryChanges.flatMap((c) => [
						...(c.before.active_geofences ?? []),
						...(c.after.active_geofences ?? [])
					])
				)
			];
			const departures = [
				...new Set(telemetryChanges.map((c) => c.before.last_ping_at ?? c.after.last_ping_at))
			];

			const { routes, geofences, fleet_alerts } = yield* Effect.all(
				{
					routes: ctx.query.routes({
						name: 'row',
						where: {
							vehicle_id: { in: vehicleIds },
							or: [
								{ status: { in: ['dispatched', 'en_route'] } },
								{ kind: { eq: 'unscheduled_trip' }, status: { eq: 'planned' } },
								{
									kind: { eq: 'unscheduled_trip' },
									planned_departure: { in: departures }
								}
							]
						},
						limit: vehicleIds.length * 6
					}),
					geofences: ctx.query.geofences({
						name: 'default',
						where: { id: { in: zoneIds } },
						limit: Math.max(zoneIds.length, 1)
					}),
					fleet_alerts: ctx.query.fleet_alerts({
						name: 'row',
						where: {
							vehicle_id: { in: vehicleIds },
							status: { in: ['open', 'acknowledged'] },
							or: [
								{ alert_type: { in: ['overspeed', 'excessive_idle', 'fuel_anomaly'] } },
								{
									alert_type: { in: ['geofence_enter', 'geofence_exit'] },
									geofence_id: { in: zoneIds }
								}
							]
						},
						limit: Math.max(1, vehicleIds.length * (3 + 2 * zoneIds.length))
					})
				},
				{ concurrency: 'unbounded' }
			);

			const activeRouteIds = routes.rows
				.filter((r) => r.status === 'dispatched' || r.status === 'en_route')
				.map((r) => r.id);
			const routeDeliveries =
				activeRouteIds.length === 0
					? []
					: (yield* ctx.query.deliveries({
							name: 'arrivals',
							where: {
								route_id: { in: activeRouteIds },
								status: { in: ['pending', 'en_route', 'arrived'] }
							},
							order_by: { stop_sequence: 'asc' },
							limit: activeRouteIds.length * 100
						})).rows;

			const {
				routeUpdates,
				deliveryUpdates,
				newUnscheduledRoutes,
				alertsToCreate,
				alertsToUpdate
			} = evaluateTelemetryEffects({
				changes: telemetryChanges,
				routes: routes.rows,
				deliveries: routeDeliveries.flatMap((d) =>
					d.status === 'pending' || d.status === 'en_route' || d.status === 'arrived'
						? [{ ...d, status: d.status }]
						: []
				),
				zones: geofences.rows,
				openAlerts: fleet_alerts.rows
			});

			if (
				routeUpdates.length > 0 ||
				deliveryUpdates.length > 0 ||
				newUnscheduledRoutes.length > 0 ||
				alertsToCreate.length > 0 ||
				alertsToUpdate.length > 0
			) {
				yield* ctx.transaction([
					...(deliveryUpdates.length > 0 ? [ctx.update.deliveries(deliveryUpdates)] : []),
					...(routeUpdates.length > 0 ? [ctx.update.routes(routeUpdates)] : []),
					...(newUnscheduledRoutes.length > 0 ? [ctx.create.routes(newUnscheduledRoutes)] : []),
					...(alertsToCreate.length > 0 ? [ctx.create.fleet_alerts(alertsToCreate)] : []),
					...(alertsToUpdate.length > 0 ? [ctx.update.fleet_alerts(alertsToUpdate)] : [])
				]);
			}
		}
	},
	delete: {}
});
