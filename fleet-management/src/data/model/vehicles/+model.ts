import { BigDecimal, DateTime } from 'effect';
import { Instant, model } from '@norbital-ai/fuselage';
import {
	appendCompressedTrackPoint,
	computeTrackDistanceKm,
	deriveVehicleStatus,
	estimateEtaMinutes,
	formatBigDecimal,
	haversineMeters,
	isInsideZone,
	parseInstant,
	parsePlainTime,
	serviceKmDue,
	toDecimal
} from '../../../lib/geo.js';

const ZERO = BigDecimal.fromBigInt(0n);
const CRITICAL_EXCESS_KMH = BigDecimal.fromBigInt(15n);
const DEFAULT_MAX_IDLE_MIN = 20;
const PARKED_FUEL_DROP_PCT = BigDecimal.fromBigInt(12n);
const PARKED_MAX_ODO_DELTA_KM = BigDecimal.fromBigInt(2n);
const UNSCHEDULED_MIN_SPEED_KMH = BigDecimal.fromBigInt(10n);
const MAX_ACTIVE_GEOFENCES = 1000;

/**
 * Tracked fleet vehicles carrying live GPS telemetry snapshots, active geofence membership,
 * compliance expiries, and preventive maintenance intervals — eliminating raw ping log bloat.
 */
export default model('vehicles', {
	description:
		'Fleet vehicles with live GPS telemetry snapshots, active geofences, compliance dates, and preventive maintenance intervals.',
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
		/**
		 * Due for service by distance (`serviceKmDue`): the write transforms store it from the odometer and the next service
		 * odometer on every write (a value written directly is overwritten), so the health check fires the moment a
		 * vehicle comes due, once.
		 */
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
		active_geofences: { kind: 'text', many: true, default: [] },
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
	outputs: {
		default: {
			fields: 'all',
			driver_id: { fields: ['employee_code', 'full_name', 'phone'] }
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
				? (yield* ctx.query({
						geofences: {
							where: { active: { eq: true } },
							fields: ['code', 'shape', 'center', 'radius_m', 'boundary'],
							limit: MAX_ACTIVE_GEOFENCES,
							as_of: 'act'
						}
					})).geofences
				: null;
			// membership is tested against every active zone: past the cap a zone would silently never match
			if (zonesRead !== null && zonesRead.next !== null)
				return yield* ctx.refuse('errors.too_many_active_geofences', {
					values: { max: MAX_ACTIVE_GEOFENCES }
				});
			const activeZones = zonesRead?.rows ?? [];

			return changes.map((c) => {
				const isTelemetryUpdate =
					c.changed('last_ping_at') || (c.changed('last_location') && c.after.last_ping_at != null);
				if (!isTelemetryUpdate)
					return {
						...c.set,
						service_due: serviceKmDue(c.after.odometer_km, c.after.next_service_km)
					};

				// Reject stale out-of-order telemetry from overwriting a newer live snapshot.
				const beforeDt = parseInstant(c.before.last_ping_at);
				const afterDt = parseInstant(c.after.last_ping_at);
				if (beforeDt !== null && afterDt !== null && DateTime.isLessThan(afterDt, beforeDt)) {
					return {
						...c.set,
						last_ping_at: c.before.last_ping_at,
						last_location: c.before.last_location,
						current_speed_kmh: c.before.current_speed_kmh,
						heading_deg: c.before.heading_deg,
						ignition_on: c.before.ignition_on,
						odometer_km: c.before.odometer_km,
						fuel_pct: c.before.fuel_pct,
						status: c.before.status,
						idle_since: c.before.idle_since,
						active_geofences: [...c.before.active_geofences],
						service_due: serviceKmDue(c.before.odometer_km, c.after.next_service_km)
					};
				}

				// Preserve prior non-null heading/fuel and enforce monotonic odometer on telemetry fixes.
				const headingDeg = c.after.heading_deg ?? c.before.heading_deg;
				const fuelPct = c.after.fuel_pct ?? c.before.fuel_pct;
				const prevOdo = toDecimal(c.before.odometer_km, ZERO);
				const nextOdo = toDecimal(c.after.odometer_km, ZERO);
				const odometerKm = BigDecimal.isGreaterThan(prevOdo, nextOdo)
					? c.before.odometer_km
					: c.after.odometer_km;

				const speedDec = toDecimal(c.after.current_speed_kmh, ZERO);
				const derivedStatus = c.changed('status')
					? c.after.status
					: deriveVehicleStatus(c.before.status, speedDec, c.after.ignition_on);

				// Track continuous idle duration (ignition on while stationary).
				const idleSince =
					derivedStatus === 'idle'
						? (c.before.idle_since ?? c.after.last_ping_at ?? ctx.now)
						: null;

				// Recompute occupied geofence codes (both circular and polygon boundaries).
				const currentLoc = c.after.last_location;
				const occupiedCodes =
					currentLoc != null
						? activeZones
								.filter((z) =>
									isInsideZone(
										currentLoc,
										z.shape === 'polygon'
											? { shape: 'polygon', boundary: z.boundary ?? [] }
											: { shape: 'circle', center: z.center, radius_m: z.radius_m }
									)
								)
								.map((z) => z.code)
								.sort()
						: [...c.before.active_geofences];

				return {
					...c.set,
					heading_deg: headingDeg,
					fuel_pct: fuelPct,
					odometer_km: odometerKm,
					status: derivedStatus,
					idle_since: idleSince,
					active_geofences: occupiedCodes,
					service_due: serviceKmDue(odometerKm, c.after.next_service_km)
				};
			});
		},
		effect: function* (changes, ctx) {
			// Process only forward-moving telemetry updates with a location fix.
			const telemetryChanges = changes.filter((c) => {
				if (c.after.last_location == null || c.after.last_ping_at == null) return false;
				if (!c.changed('last_ping_at') && !c.changed('last_location')) return false;
				const beforeDt = parseInstant(c.before.last_ping_at);
				const afterDt = parseInstant(c.after.last_ping_at);
				return beforeDt === null || afterDt === null || !DateTime.isLessThan(afterDt, beforeDt);
			});
			if (telemetryChanges.length === 0) return;

			const vehicleIds = [...new Set(telemetryChanges.map((c) => c.after.id))];
			// only the zones this batch's vehicles were or now are inside: the transform already tested every active zone
			const zoneCodes = [
				...new Set(
					telemetryChanges.flatMap((c) => [
						...c.before.active_geofences,
						...c.after.active_geofences
					])
				)
			];
			// a trip opened now departed when its vehicle was last seen: how a ping handled again knows the trip it opened
			const departures = new Map(
				telemetryChanges.flatMap((c) => {
					const at = c.before.last_ping_at ?? c.after.last_ping_at;
					return at == null ? [] : [[c.after.id, at] as const];
				})
			);
			const { routes, geofences, fleet_alerts } = yield* ctx.query({
				routes: {
					where: {
						vehicle_id: { in: vehicleIds },
						or: [
							{ status: { in: ['dispatched', 'en_route'] } },
							// a trip opened and yet to depart, and the one these pings opened if they are handled again
							{ kind: { eq: 'unscheduled_trip' }, status: { eq: 'planned' } },
							{
								kind: { eq: 'unscheduled_trip' },
								planned_departure: { in: [...departures.values()] }
							}
						]
					},
					fields: [
						'revision',
						'vehicle_id',
						'driver_id',
						'kind',
						'status',
						'planned_departure',
						'origin_location',
						'destination_location',
						'waypoints',
						'track',
						'start_odometer_km',
						'end_odometer_km',
						'idle_minutes',
						'max_speed_recorded_kmh'
					],
					limit: vehicleIds.length * 6
				},
				geofences: {
					where: { code: { in: zoneCodes }, active: { eq: true } },
					fields: [
						'code',
						'name',
						'shape',
						'center',
						'radius_m',
						'boundary',
						'speed_limit_kmh',
						'max_idle_minutes',
						'alert_on_enter',
						'alert_on_exit'
					],
					limit: Math.max(zoneCodes.length, 1)
				},
				// the open alerts this ping may find again: one per vehicle of each type, a zone's per vehicle and zone
				fleet_alerts: {
					where: {
						vehicle_id: { in: vehicleIds },
						status: { in: ['open', 'acknowledged'] },
						or: [
							{ alert_type: { in: ['overspeed', 'excessive_idle', 'fuel_anomaly'] } },
							{
								alert_type: { in: ['geofence_enter', 'geofence_exit'] },
								geofence_id: { is: { code: { in: zoneCodes } } }
							}
						]
					},
					fields: [
						'revision',
						'vehicle_id',
						'alert_type',
						'severity',
						'measured_speed_kmh',
						'occurrence_count',
						'recorded_at',
						'geofence_id'
					],
					limit: vehicleIds.length * (3 + 2 * zoneCodes.length)
				}
			});

			const zoneByCode = new Map(geofences.rows.map((z) => [z.code, z]));
			const routeByVehicle = new Map<(typeof vehicleIds)[number], (typeof routes.rows)[number]>();
			// the vehicles whose trip these pings opened before, and that has ended since
			const tripEnded = new Set<(typeof vehicleIds)[number]>();
			const epoch = (at: string | undefined) => {
				const parsed = parseInstant(at);
				return parsed === null ? null : DateTime.toEpochMillis(parsed);
			};
			for (const r of routes.rows) {
				if (r.status === 'arrived' || r.status === 'completed' || r.status === 'cancelled') {
					if (epoch(r.planned_departure) === epoch(departures.get(r.vehicle_id)))
						tripEnded.add(r.vehicle_id);
				} else if (!routeByVehicle.has(r.vehicle_id)) routeByVehicle.set(r.vehicle_id, r);
			}

			// a geofence enter/exit alert is open per vehicle and zone; every other type per vehicle
			const alertKey = (vehicle: string | null, type: string, zone: string | null): string =>
				type === 'geofence_enter' || type === 'geofence_exit'
					? `${vehicle}:${type}:${zone}`
					: `${vehicle}:${type}`;
			const openAlertsByKey = new Map<string, (typeof fleet_alerts.rows)[number]>();
			for (const a of fleet_alerts.rows) {
				const k = alertKey(a.vehicle_id, a.alert_type, a.geofence_id);
				if (!openAlertsByKey.has(k)) openAlertsByKey.set(k, a);
			}

			const routeUpdates: Array<{
				readonly target: {
					readonly id: (typeof routes.rows)[number]['id'];
					readonly revision: number;
				};
				readonly set: {
					readonly status?: 'en_route' | 'completed';
					readonly track?: readonly {
						readonly lat: number;
						readonly lng: number;
						readonly at: Instant;
						readonly speed_kmh: number;
					}[];
					readonly start_odometer_km?: string | null;
					readonly end_odometer_km?: string | null;
					readonly actual_distance_km?: string | null;
					readonly idle_minutes?: number;
					readonly max_speed_recorded_kmh?: string;
					readonly eta_minutes?: number;
					readonly waypoints?: (typeof routes.rows)[number]['waypoints'];
				};
			}> = [];
			const newUnscheduledRoutes: Array<{
				readonly title: string;
				readonly kind: 'unscheduled_trip';
				readonly vehicle_id: (typeof vehicleIds)[number];
				readonly driver_id?: (typeof telemetryChanges)[number]['after']['driver_id'];
				readonly origin_name: string;
				readonly origin_location: { readonly lat: number; readonly lng: number };
				readonly destination_name: string;
				readonly destination_location: { readonly lat: number; readonly lng: number };
				readonly planned_departure: Instant;
				readonly planned_arrival: Instant;
				readonly actual_departure: Instant;
				readonly start_odometer_km?: string | null;
				readonly end_odometer_km?: string | null;
				readonly track: readonly {
					readonly lat: number;
					readonly lng: number;
					readonly at: Instant;
					readonly speed_kmh: number;
				}[];
				readonly max_speed_recorded_kmh: string;
			}> = [];
			const alertsToCreate: Array<{
				readonly vehicle_id: (typeof vehicleIds)[number];
				readonly driver_id?: (typeof telemetryChanges)[number]['after']['driver_id'];
				readonly route_id?: (typeof routes.rows)[number]['id'] | null;
				readonly geofence_id?: (typeof geofences.rows)[number]['id'] | null;
				readonly alert_type:
					'overspeed' | 'geofence_enter' | 'geofence_exit' | 'excessive_idle' | 'fuel_anomaly';
				readonly severity: 'info' | 'warning' | 'critical';
				readonly recorded_at: Instant;
				readonly ended_at?: Instant;
				readonly location: { readonly lat: number; readonly lng: number };
				readonly measured_speed_kmh?: string;
				readonly limit_kmh?: string;
				readonly summary: string;
			}> = [];
			const alertsToUpdate: Array<{
				readonly target: {
					readonly id: (typeof fleet_alerts.rows)[number]['id'];
					readonly revision: number;
				};
				readonly set: {
					readonly severity?: 'info' | 'warning' | 'critical';
					readonly ended_at: Instant;
					readonly occurrence_count: number;
					readonly measured_speed_kmh?: string;
					readonly summary: string;
				};
			}> = [];

			for (const c of telemetryChanges) {
				const veh = c.after;
				const loc = veh.last_location;
				const pingAt = veh.last_ping_at;
				if (loc == null || pingAt == null) continue;
				const speedDec = toDecimal(veh.current_speed_kmh, ZERO);
				const speedNum = BigDecimal.toNumberUnsafe(speedDec);
				const route = routeByVehicle.get(veh.id);

				// 1. Update active route compressed track, odometer distance, peak speed, idle minutes, ETA & waypoints
				if (route !== undefined) {
					const nextTrack = appendCompressedTrackPoint(route.track, {
						lat: loc.lat,
						lng: loc.lng,
						at: pingAt,
						speed_kmh: speedNum
					});
					const prevMax = toDecimal(route.max_speed_recorded_kmh, ZERO);
					const nextMax = BigDecimal.isGreaterThan(speedDec, prevMax)
						? formatBigDecimal(speedDec, 1)
						: (route.max_speed_recorded_kmh ?? formatBigDecimal(speedDec, 1));
					const startOdo = route.start_odometer_km ?? veh.odometer_km;
					const endOdo = veh.odometer_km;
					const actualDistance =
						startOdo != null &&
						BigDecimal.isGreaterThanOrEqualTo(toDecimal(endOdo, ZERO), toDecimal(startOdo, ZERO))
							? formatBigDecimal(
									BigDecimal.subtract(toDecimal(endOdo, ZERO), toDecimal(startOdo, ZERO)),
									2
								)
							: nextTrack.length >= 2
								? computeTrackDistanceKm(nextTrack)
								: null;

					let idleMinutes = route.idle_minutes;
					if (
						c.before.status === 'idle' &&
						veh.status === 'idle' &&
						c.before.last_ping_at != null
					) {
						const prevDt = parseInstant(c.before.last_ping_at);
						const currDt = parseInstant(pingAt);
						if (prevDt && currDt) {
							const deltaMin = Math.max(
								0,
								Math.round(
									(DateTime.toEpochMillis(currDt) - DateTime.toEpochMillis(prevDt)) / 60_000
								)
							);
							idleMinutes += deltaMin;
						}
					}

					let waypointsUpdated = false;
					// the waypoint's arrival as a wall-clock time in the workspace zone, not UTC
					const pingParts = DateTime.toParts(
						DateTime.makeZonedUnsafe(pingAt, { timeZone: ctx.tz })
					);
					const arrivedTime = parsePlainTime(
						`${String(pingParts.hour).padStart(2, '0')}:${String(pingParts.minute).padStart(2, '0')}`
					);
					const nextWaypoints = route.waypoints?.map((wp) => {
						if (
							wp.status !== 'arrived' &&
							haversineMeters(loc, { lat: wp.lat, lng: wp.lng }) <= 250
						) {
							waypointsUpdated = true;
							return {
								name: wp.name,
								lat: wp.lat,
								lng: wp.lng,
								...(wp.eta != null ? { eta: wp.eta } : {}),
								status: 'arrived' as const,
								...(arrivedTime != null ? { arrived_at: arrivedTime } : {})
							};
						}
						return wp;
					});

					const shouldCloseUnscheduled =
						route.kind === 'unscheduled_trip' &&
						route.status === 'en_route' &&
						!veh.ignition_on &&
						speedNum <= 3;

					routeUpdates.push({
						target: { id: route.id, revision: route.revision },
						set: {
							...(shouldCloseUnscheduled ? { status: 'completed' as const } : {}),
							track: nextTrack,
							start_odometer_km: startOdo,
							end_odometer_km: endOdo,
							...(actualDistance !== null ? { actual_distance_km: actualDistance } : {}),
							idle_minutes: idleMinutes,
							max_speed_recorded_kmh: nextMax,
							eta_minutes: shouldCloseUnscheduled
								? 0
								: estimateEtaMinutes(loc, route.destination_location, veh.current_speed_kmh),
							...(waypointsUpdated && nextWaypoints ? { waypoints: nextWaypoints } : {})
						}
					});
				} else if (
					!tripEnded.has(veh.id) &&
					BigDecimal.isGreaterThan(speedDec, UNSCHEDULED_MIN_SPEED_KMH) &&
					c.before.last_location != null &&
					haversineMeters(c.before.last_location, loc) >= 1500
				) {
					const departed = departures.get(veh.id) ?? pingAt;
					const startDt = parseInstant(departed);
					const plannedEnd = startDt
						? Instant.unsafe(DateTime.formatIso(DateTime.add(startDt, { hours: 1 })))
						: pingAt;
					newUnscheduledRoutes.push({
						title: `Unscheduled Trip — ${veh.registration_no}`,
						kind: 'unscheduled_trip',
						vehicle_id: veh.id,
						...(veh.driver_id != null ? { driver_id: veh.driver_id } : {}),
						origin_name: 'Unscheduled Origin',
						origin_location: c.before.last_location,
						destination_name: 'In Progress',
						destination_location: loc,
						planned_departure: departed,
						planned_arrival: plannedEnd,
						actual_departure: departed,
						start_odometer_km: c.before.odometer_km,
						end_odometer_km: veh.odometer_km,
						track: [
							{
								lat: c.before.last_location.lat,
								lng: c.before.last_location.lng,
								at: departed,
								speed_kmh: BigDecimal.toNumberUnsafe(toDecimal(c.before.current_speed_kmh, ZERO))
							},
							{ lat: loc.lat, lng: loc.lng, at: pingAt, speed_kmh: speedNum }
						],
						max_speed_recorded_kmh: formatBigDecimal(speedDec, 1)
					});
				}

				// 2. Geofence enter / exit transitions (circle + polygon)
				const prevSet = new Set(c.before.active_geofences);
				const currSet = new Set(veh.active_geofences);
				const occupiedZones = [...currSet]
					.map((code) => zoneByCode.get(code))
					.filter((z): z is NonNullable<typeof z> => z !== undefined);

				for (const code of currSet) {
					if (prevSet.has(code)) continue;
					const zone = zoneByCode.get(code);
					if (
						zone?.alert_on_enter &&
						!openAlertsByKey.has(alertKey(veh.id, 'geofence_enter', zone.id))
					) {
						alertsToCreate.push({
							vehicle_id: veh.id,
							...(veh.driver_id != null ? { driver_id: veh.driver_id } : {}),
							...(route != null ? { route_id: route.id } : {}),
							geofence_id: zone.id,
							alert_type: 'geofence_enter',
							severity: 'info',
							recorded_at: pingAt,
							location: loc,
							measured_speed_kmh: veh.current_speed_kmh,
							summary: `${veh.registration_no} entered ${zone.name} (${zone.code}).`
						});
					}
				}
				for (const code of prevSet) {
					if (currSet.has(code)) continue;
					const zone = zoneByCode.get(code);
					if (
						zone?.alert_on_exit &&
						!openAlertsByKey.has(alertKey(veh.id, 'geofence_exit', zone.id))
					) {
						alertsToCreate.push({
							vehicle_id: veh.id,
							...(veh.driver_id != null ? { driver_id: veh.driver_id } : {}),
							...(route != null ? { route_id: route.id } : {}),
							geofence_id: zone.id,
							alert_type: 'geofence_exit',
							severity: 'info',
							recorded_at: pingAt,
							location: loc,
							measured_speed_kmh: veh.current_speed_kmh,
							summary: `${veh.registration_no} exited ${zone.name} (${zone.code}).`
						});
					}
				}

				// 3. Deduplicated overspeed alert
				let effectiveLimit = toDecimal(veh.speed_limit_kmh, BigDecimal.fromBigInt(70n));
				let limitZoneId: (typeof geofences.rows)[number]['id'] | null = null;
				for (const z of occupiedZones) {
					if (z.speed_limit_kmh != null) {
						const zLim = toDecimal(z.speed_limit_kmh, effectiveLimit);
						if (BigDecimal.isLessThan(zLim, effectiveLimit)) {
							effectiveLimit = zLim;
							limitZoneId = z.id;
						}
					}
				}
				if (BigDecimal.isGreaterThan(speedDec, effectiveLimit)) {
					const excess = BigDecimal.subtract(speedDec, effectiveLimit);
					const severity = BigDecimal.isGreaterThanOrEqualTo(excess, CRITICAL_EXCESS_KMH)
						? ('critical' as const)
						: ('warning' as const);
					const limitText = formatBigDecimal(effectiveLimit, 1);
					const existing = openAlertsByKey.get(`${veh.id}:overspeed`);
					if (existing !== undefined) {
						const prevPeak = toDecimal(existing.measured_speed_kmh, ZERO);
						const nextPeak = BigDecimal.isGreaterThan(speedDec, prevPeak)
							? formatBigDecimal(speedDec, 1)
							: (existing.measured_speed_kmh ?? formatBigDecimal(speedDec, 1));
						const nextSeverity =
							existing.severity === 'critical' || severity === 'critical'
								? ('critical' as const)
								: ('warning' as const);
						alertsToUpdate.push({
							target: { id: existing.id, revision: existing.revision },
							set: {
								severity: nextSeverity,
								ended_at: pingAt,
								occurrence_count: existing.occurrence_count + 1,
								measured_speed_kmh: nextPeak,
								summary: `${veh.registration_no} peak ${nextPeak} km/h (limit ${limitText} km/h, ${existing.occurrence_count + 1}x).`
							}
						});
					} else {
						alertsToCreate.push({
							vehicle_id: veh.id,
							...(veh.driver_id != null ? { driver_id: veh.driver_id } : {}),
							...(route != null ? { route_id: route.id } : {}),
							...(limitZoneId != null ? { geofence_id: limitZoneId } : {}),
							alert_type: 'overspeed',
							severity,
							recorded_at: pingAt,
							ended_at: pingAt,
							location: loc,
							measured_speed_kmh: formatBigDecimal(speedDec, 1),
							limit_kmh: limitText,
							summary: `${veh.registration_no} recorded ${formatBigDecimal(speedDec, 1)} km/h (limit ${limitText} km/h).`
						});
					}
				}

				// 4. Deduplicated excessive idle alert
				if (veh.status === 'idle' && veh.idle_since != null) {
					const idleStart = parseInstant(veh.idle_since);
					const pingDt = parseInstant(pingAt);
					let maxIdle = DEFAULT_MAX_IDLE_MIN;
					for (const z of occupiedZones) {
						if (z.max_idle_minutes != null && z.max_idle_minutes < maxIdle) {
							maxIdle = z.max_idle_minutes;
						}
					}
					if (idleStart && pingDt) {
						const idleMin = Math.floor(
							(DateTime.toEpochMillis(pingDt) - DateTime.toEpochMillis(idleStart)) / 60_000
						);
						if (idleMin >= maxIdle) {
							const existing = openAlertsByKey.get(`${veh.id}:excessive_idle`);
							if (existing !== undefined) {
								alertsToUpdate.push({
									target: { id: existing.id, revision: existing.revision },
									set: {
										ended_at: pingAt,
										occurrence_count: existing.occurrence_count + 1,
										summary: `${veh.registration_no} idling for ${idleMin} min (threshold ${maxIdle} min).`
									}
								});
							} else {
								alertsToCreate.push({
									vehicle_id: veh.id,
									...(veh.driver_id != null ? { driver_id: veh.driver_id } : {}),
									...(route != null ? { route_id: route.id } : {}),
									alert_type: 'excessive_idle',
									severity: idleMin >= maxIdle * 2 ? 'critical' : 'warning',
									recorded_at: pingAt,
									ended_at: pingAt,
									location: loc,
									summary: `${veh.registration_no} idling for ${idleMin} min (threshold ${maxIdle} min).`
								});
							}
						}
					}
				}

				// 5. Sudden parked fuel drop anomaly (>= 12% drop with < 2 km odometer movement)
				if (c.before.fuel_pct != null && veh.fuel_pct != null) {
					const fuelDrop = BigDecimal.subtract(
						toDecimal(c.before.fuel_pct, ZERO),
						toDecimal(veh.fuel_pct, ZERO)
					);
					const odoDelta = BigDecimal.subtract(
						toDecimal(veh.odometer_km, ZERO),
						toDecimal(c.before.odometer_km, ZERO)
					);
					if (
						BigDecimal.isGreaterThanOrEqualTo(fuelDrop, PARKED_FUEL_DROP_PCT) &&
						BigDecimal.isLessThan(odoDelta, PARKED_MAX_ODO_DELTA_KM) &&
						!openAlertsByKey.has(`${veh.id}:fuel_anomaly`)
					) {
						alertsToCreate.push({
							vehicle_id: veh.id,
							...(veh.driver_id != null ? { driver_id: veh.driver_id } : {}),
							alert_type: 'fuel_anomaly',
							severity: 'critical',
							recorded_at: pingAt,
							location: loc,
							summary: `${veh.registration_no} fuel dropped ${formatBigDecimal(fuelDrop, 1)}% while parked (${c.before.fuel_pct}% → ${veh.fuel_pct}%).`
						});
					}
				}
			}

			if (
				routeUpdates.length > 0 ||
				newUnscheduledRoutes.length > 0 ||
				alertsToCreate.length > 0 ||
				alertsToUpdate.length > 0
			) {
				yield* ctx.act({
					...(routeUpdates.length > 0 ? { 'routes.update': routeUpdates } : {}),
					...(newUnscheduledRoutes.length > 0 ? { 'routes.create': newUnscheduledRoutes } : {}),
					...(alertsToCreate.length > 0 ? { 'fleet_alerts.create': alertsToCreate } : {}),
					...(alertsToUpdate.length > 0 ? { 'fleet_alerts.update': alertsToUpdate } : {})
				});
			}
		}
	},
	delete: {}
});
