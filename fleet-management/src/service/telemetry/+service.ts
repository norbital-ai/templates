// Pure zero-runtime-dep GPS transponder folding, vehicle telemetry snapshot, and telemetry side-effect rules.
import {
	DECIMAL_ZERO,
	Instant,
	cmpDecimal,
	formatDecimalPlain,
	subDecimal,
	type Id,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import { deriveActualDistanceKm } from '../dispatch/+service.ts';
import {
	appendCompressedTrackPoint,
	computeMultiStopEtas,
	deriveVehicleStatus,
	formatScaledDecimal,
	haversineMeters,
	isInsideZone,
	normalizeTransponderPayload,
	parseInstantMs,
	serviceKmDue,
	toScaledDecimal,
	type GeoPoint,
	type NormalizedFix,
	type TrackPoint,
	type VehicleStatus
} from '../geo/+service.ts';

const CRITICAL_EXCESS_KMH: ScaledDecimal = { value: 15n, scale: 0 };
const MOVING_ROUTE_KMH: ScaledDecimal = { value: 3n, scale: 0 };
const DEFAULT_MAX_IDLE_MIN = 20;
const PARKED_FUEL_DROP_PCT: ScaledDecimal = { value: 12n, scale: 0 };
const PARKED_MAX_ODO_DELTA_KM: ScaledDecimal = { value: 2n, scale: 0 };
const UNSCHEDULED_MIN_SPEED_KMH: ScaledDecimal = { value: 10n, scale: 0 };
const DEFAULT_SPEED_LIMIT_KMH: ScaledDecimal = { value: 70n, scale: 0 };
export const STOP_ARRIVAL_RADIUS_M = 250;

const decNum = (d: ScaledDecimal): number => Number(formatDecimalPlain(d));
const cmpStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const MIN_MOVEMENT_M = 50;
const MIN_SPEED_DELTA_KMH = 3;
const MIN_ODO_DELTA_KM = 0.5;
const MIN_FUEL_DELTA_PCT = 1;
const HEARTBEAT_WRITE_MS = 15 * 60_000;

export function foldTransponderFixes(fixes: readonly NormalizedFix[]): {
	readonly byTransponder: ReadonlyMap<string, NormalizedFix>;
	readonly maxInstantMs: number | null;
} {
	const sorted = [...fixes].sort((a, b) => cmpStr(a.recorded_at, b.recorded_at));
	const byTransponder = new Map<string, NormalizedFix>();
	let maxInstantMs: number | null = null;

	for (const fix of sorted) {
		const fixMs = parseInstantMs(fix.recorded_at);
		if (fixMs !== null && (maxInstantMs === null || fixMs > maxInstantMs)) {
			maxInstantMs = fixMs;
		}
		const prev = byTransponder.get(fix.transponder_id);
		if (!prev) {
			byTransponder.set(fix.transponder_id, fix);
			continue;
		}
		const prevOdo =
			prev.odometer_km != null ? toScaledDecimal(prev.odometer_km, DECIMAL_ZERO) : null;
		const nextOdo = fix.odometer_km != null ? toScaledDecimal(fix.odometer_km, DECIMAL_ZERO) : null;
		const mergedOdo =
			prevOdo != null && nextOdo != null
				? cmpDecimal(prevOdo, nextOdo) > 0
					? prev.odometer_km
					: fix.odometer_km
				: (fix.odometer_km ?? prev.odometer_km);
		byTransponder.set(fix.transponder_id, {
			...fix,
			heading_deg: fix.heading_deg ?? prev.heading_deg,
			fuel_pct: fix.fuel_pct ?? prev.fuel_pct,
			odometer_km: mergedOdo
		});
	}
	return { byTransponder, maxInstantMs };
}

export function transponderPositionsStamp(payload: unknown, fallbackInstant: Instant): string {
	const fixes = normalizeTransponderPayload(payload, fallbackInstant);
	if (fixes.length === 0) return 'empty';
	const { byTransponder } = foldTransponderFixes(fixes);
	const keys = [...byTransponder.keys()].sort();
	return keys
		.map((id) => {
			const f = byTransponder.get(id);
			if (!f) return '';
			return [
				id,
				f.recorded_at,
				f.location.lat,
				f.location.lng,
				f.speed_kmh,
				f.ignition_on ? '1' : '0',
				f.odometer_km ?? '',
				f.fuel_pct ?? ''
			].join('|');
		})
		.join(';');
}

export function isMeaningfulTelemetryDelta(
	prev: {
		readonly last_location: GeoPoint | null;
		readonly last_ping_at: Instant | null;
		readonly current_speed_kmh: string;
		readonly ignition_on: boolean;
		readonly odometer_km: string;
		readonly fuel_pct: string | null;
	},
	fix: NormalizedFix
): boolean {
	const prevMs = parseInstantMs(prev.last_ping_at);
	const fixMs = parseInstantMs(fix.recorded_at);
	if (prevMs !== null && fixMs !== null && fixMs <= prevMs) {
		return false;
	}
	if (prev.last_location === null || prevMs === null || fixMs === null) {
		return true;
	}
	const movedM = haversineMeters(prev.last_location, fix.location);
	const speedDelta = Math.abs(
		decNum(toScaledDecimal(fix.speed_kmh, DECIMAL_ZERO)) -
			decNum(toScaledDecimal(prev.current_speed_kmh, DECIMAL_ZERO))
	);
	const odoDelta =
		fix.odometer_km !== null
			? Math.abs(
					decNum(toScaledDecimal(fix.odometer_km, DECIMAL_ZERO)) -
						decNum(toScaledDecimal(prev.odometer_km, DECIMAL_ZERO))
				)
			: 0;
	const fuelDelta =
		fix.fuel_pct !== null && prev.fuel_pct !== null
			? Math.abs(
					decNum(toScaledDecimal(fix.fuel_pct, DECIMAL_ZERO)) -
						decNum(toScaledDecimal(prev.fuel_pct, DECIMAL_ZERO))
				)
			: 0;
	const elapsedMs = fixMs - prevMs;
	const meaningfulChange =
		movedM >= MIN_MOVEMENT_M ||
		speedDelta >= MIN_SPEED_DELTA_KMH ||
		fix.ignition_on !== prev.ignition_on ||
		odoDelta >= MIN_ODO_DELTA_KM ||
		fuelDelta >= MIN_FUEL_DELTA_PCT;
	const needsActiveHeartbeat = fix.ignition_on && elapsedMs >= HEARTBEAT_WRITE_MS;
	return meaningfulChange || needsActiveHeartbeat;
}

export type ActiveZoneGeometry = {
	readonly id: Id<'geofences'>;
	readonly shape: 'circle' | 'polygon';
	readonly center: GeoPoint;
	readonly radius_m: number;
	readonly boundary: readonly GeoPoint[] | null;
};

export type VehicleSnapshotFields = {
	readonly last_ping_at: Instant | null;
	readonly last_location: GeoPoint | null;
	readonly current_speed_kmh: string;
	readonly heading_deg: string | null;
	readonly ignition_on: boolean;
	readonly odometer_km: string;
	readonly fuel_pct: string | null;
	readonly status: VehicleStatus;
	readonly idle_since: Instant | null;
	readonly active_geofences: readonly Id<'geofences'>[] | null;
	readonly next_service_km: string | null;
};

export function applyVehicleTelemetrySnapshot(args: {
	readonly before: VehicleSnapshotFields;
	readonly after: VehicleSnapshotFields;
	readonly activeZones: readonly ActiveZoneGeometry[];
	readonly now: Instant;
}): {
	readonly stale: boolean;
	readonly patch: {
		readonly last_ping_at?: Instant | null;
		readonly last_location?: GeoPoint | null;
		readonly current_speed_kmh?: string;
		readonly heading_deg: string | null;
		readonly ignition_on?: boolean;
		readonly odometer_km: string;
		readonly fuel_pct: string | null;
		readonly status: VehicleStatus;
		readonly idle_since: Instant | null;
		readonly active_geofences: readonly Id<'geofences'>[];
		readonly service_due: boolean;
	};
} {
	const { before, after, activeZones, now } = args;
	const beforeZones = before.active_geofences ?? [];
	const beforeMs = parseInstantMs(before.last_ping_at);
	const afterMs = parseInstantMs(after.last_ping_at);
	if (beforeMs !== null && afterMs !== null && afterMs < beforeMs) {
		return {
			stale: true,
			patch: {
				last_ping_at: before.last_ping_at,
				last_location: before.last_location,
				current_speed_kmh: before.current_speed_kmh,
				heading_deg: before.heading_deg,
				ignition_on: before.ignition_on,
				odometer_km: before.odometer_km,
				fuel_pct: before.fuel_pct,
				status: before.status,
				idle_since: before.idle_since,
				active_geofences: [...beforeZones],
				service_due: serviceKmDue(before.odometer_km, after.next_service_km)
			}
		};
	}

	const headingDeg = after.heading_deg ?? before.heading_deg;
	const fuelPct = after.fuel_pct ?? before.fuel_pct;
	const prevOdo = toScaledDecimal(before.odometer_km, DECIMAL_ZERO);
	const nextOdo = toScaledDecimal(after.odometer_km, DECIMAL_ZERO);
	const odometerKm = cmpDecimal(prevOdo, nextOdo) > 0 ? before.odometer_km : after.odometer_km;

	const speedDec = toScaledDecimal(after.current_speed_kmh, DECIMAL_ZERO);
	const derivedStatus = deriveVehicleStatus(before.status, decNum(speedDec), after.ignition_on);
	const idleSince =
		derivedStatus === 'idle' ? (before.idle_since ?? after.last_ping_at ?? now) : null;

	const currentLoc = after.last_location;
	const occupiedIds =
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
					.map((z) => z.id)
					.sort()
			: [...beforeZones];

	return {
		stale: false,
		patch: {
			heading_deg: headingDeg,
			fuel_pct: fuelPct,
			odometer_km: odometerKm,
			status: derivedStatus,
			idle_since: idleSince,
			active_geofences: occupiedIds,
			service_due: serviceKmDue(odometerKm, after.next_service_km)
		}
	};
}

export type TelemetryZoneRule = {
	readonly id: Id<'geofences'>;
	readonly code: string;
	readonly name: string;
	readonly speed_limit_kmh: string | null;
	readonly max_idle_minutes: number | null;
	readonly alert_on_enter: boolean;
	readonly alert_on_exit: boolean;
};

export type TelemetryRouteRow = {
	readonly id: Id<'routes'>;
	readonly revision: number;
	readonly vehicle_id: Id<'vehicles'>;
	readonly driver_id: Id<'drivers'> | null;
	readonly kind: 'dispatched' | 'unscheduled_trip';
	readonly status: 'planned' | 'dispatched' | 'en_route' | 'arrived' | 'completed' | 'cancelled';
	readonly planned_departure: Instant;
	readonly origin_location: GeoPoint;
	readonly destination_location: GeoPoint;
	readonly track: readonly TrackPoint[] | null;
	readonly start_odometer_km: string | null;
	readonly end_odometer_km: string | null;
	readonly idle_minutes: number;
	readonly max_speed_recorded_kmh: string | null;
	readonly eta_minutes: number | null;
};

export type TelemetryDeliveryRow = {
	readonly id: Id<'deliveries'>;
	readonly revision: number;
	readonly route_id: Id<'routes'> | null;
	readonly stop_sequence: number;
	readonly status: 'pending' | 'en_route' | 'arrived';
	readonly location: GeoPoint;
	readonly eta_minutes: number | null;
	readonly arrived_at: Instant | null;
};

export type TelemetryAlertRow = {
	readonly id: Id<'fleet_alerts'>;
	readonly revision: number;
	readonly vehicle_id: Id<'vehicles'> | null;
	readonly alert_type: string;
	readonly severity: 'info' | 'warning' | 'critical';
	readonly measured_speed_kmh: string | null;
	readonly occurrence_count: number;
	readonly recorded_at: Instant;
	readonly geofence_id: Id<'geofences'> | null;
};

export type TelemetryVehicleChange = {
	readonly before: {
		readonly status: VehicleStatus;
		readonly last_location: GeoPoint | null;
		readonly last_ping_at: Instant | null;
		readonly current_speed_kmh: string;
		readonly odometer_km: string;
		readonly fuel_pct: string | null;
		readonly active_geofences: readonly Id<'geofences'>[] | null;
	};
	readonly after: {
		readonly id: Id<'vehicles'>;
		readonly registration_no: string;
		readonly driver_id: Id<'drivers'> | null;
		readonly status: VehicleStatus;
		readonly last_location: GeoPoint;
		readonly last_ping_at: Instant;
		readonly current_speed_kmh: string;
		readonly speed_limit_kmh: string;
		readonly ignition_on: boolean;
		readonly odometer_km: string;
		readonly fuel_pct: string | null;
		readonly idle_since: Instant | null;
		readonly active_geofences: readonly Id<'geofences'>[] | null;
	};
};

export type TelemetryRouteUpdate = {
	readonly target: { readonly id: Id<'routes'>; readonly revision: number };
	readonly set: {
		readonly status?: 'en_route' | 'completed';
		readonly track?: readonly TrackPoint[];
		readonly start_odometer_km?: string | null;
		readonly end_odometer_km?: string | null;
		readonly actual_distance_km?: string | null;
		readonly idle_minutes?: number;
		readonly max_speed_recorded_kmh?: string;
		readonly eta_minutes?: number;
	};
};

export type TelemetryDeliveryUpdate = {
	readonly target: { readonly id: Id<'deliveries'>; readonly revision: number };
	readonly set: {
		readonly status?: 'en_route' | 'arrived';
		readonly arrived_at?: Instant;
		readonly eta_minutes?: number;
	};
};

export type TelemetryUnscheduledCreate = {
	readonly title: string;
	readonly kind: 'unscheduled_trip';
	readonly vehicle_id: Id<'vehicles'>;
	readonly driver_id?: Id<'drivers'>;
	readonly origin_name: string;
	readonly origin_location: GeoPoint;
	readonly destination_name: string;
	readonly destination_location: GeoPoint;
	readonly planned_departure: Instant;
	readonly planned_arrival: Instant;
	readonly actual_departure: Instant;
	readonly start_odometer_km?: string | null;
	readonly end_odometer_km?: string | null;
	readonly track: readonly TrackPoint[];
	readonly max_speed_recorded_kmh: string;
};

export type TelemetryAlertCreate = {
	readonly vehicle_id: Id<'vehicles'>;
	readonly driver_id?: Id<'drivers'>;
	readonly route_id?: Id<'routes'> | null;
	readonly geofence_id?: Id<'geofences'> | null;
	readonly alert_type:
		'overspeed' | 'geofence_enter' | 'geofence_exit' | 'excessive_idle' | 'fuel_anomaly';
	readonly severity: 'info' | 'warning' | 'critical';
	readonly recorded_at: Instant;
	readonly ended_at?: Instant;
	readonly location: GeoPoint;
	readonly measured_speed_kmh?: string;
	readonly limit_kmh?: string;
	readonly summary: string;
};

export type TelemetryAlertUpdate = {
	readonly target: { readonly id: Id<'fleet_alerts'>; readonly revision: number };
	readonly set: {
		readonly severity?: 'info' | 'warning' | 'critical';
		readonly ended_at: Instant;
		readonly occurrence_count: number;
		readonly measured_speed_kmh?: string;
		readonly summary: string;
	};
};

export const telemetryAlertKey = (
	vehicle: string | null,
	type: string,
	zone: string | null
): string =>
	type === 'geofence_enter' || type === 'geofence_exit'
		? `${vehicle}:${type}:${zone}`
		: `${vehicle}:${type}`;

export function evaluateTelemetryEffects(args: {
	readonly changes: readonly TelemetryVehicleChange[];
	readonly routes: readonly TelemetryRouteRow[];
	readonly deliveries: readonly TelemetryDeliveryRow[];
	readonly zones: readonly TelemetryZoneRule[];
	readonly openAlerts: readonly TelemetryAlertRow[];
}): {
	readonly routeUpdates: readonly TelemetryRouteUpdate[];
	readonly deliveryUpdates: readonly TelemetryDeliveryUpdate[];
	readonly newUnscheduledRoutes: readonly TelemetryUnscheduledCreate[];
	readonly alertsToCreate: readonly TelemetryAlertCreate[];
	readonly alertsToUpdate: readonly TelemetryAlertUpdate[];
} {
	const zoneById = new Map(args.zones.map((z) => [z.id, z]));
	const departures = new Map<Id<'vehicles'>, Instant>();
	for (const c of args.changes) {
		const at = c.before.last_ping_at ?? c.after.last_ping_at;
		if (!departures.has(c.after.id)) departures.set(c.after.id, at);
	}

	const routeByVehicle = new Map<Id<'vehicles'>, TelemetryRouteRow>();
	const tripEnded = new Set<Id<'vehicles'>>();
	const epoch = (at: Instant | undefined) => parseInstantMs(at);
	for (const r of args.routes) {
		if (r.status === 'arrived' || r.status === 'completed' || r.status === 'cancelled') {
			if (epoch(r.planned_departure) === epoch(departures.get(r.vehicle_id))) {
				tripEnded.add(r.vehicle_id);
			}
		} else if (!routeByVehicle.has(r.vehicle_id)) {
			routeByVehicle.set(r.vehicle_id, r);
		}
	}

	const deliveriesByRoute = new Map<Id<'routes'>, TelemetryDeliveryRow[]>();
	for (const d of args.deliveries) {
		if (d.route_id === null) continue;
		const list = deliveriesByRoute.get(d.route_id) ?? [];
		list.push(d);
		deliveriesByRoute.set(d.route_id, list);
	}
	for (const list of deliveriesByRoute.values()) {
		list.sort((a, b) => a.stop_sequence - b.stop_sequence);
	}

	const openAlertsByKey = new Map<string, TelemetryAlertRow>();
	for (const a of args.openAlerts) {
		const k = telemetryAlertKey(a.vehicle_id, a.alert_type, a.geofence_id);
		if (!openAlertsByKey.has(k)) openAlertsByKey.set(k, a);
	}

	const routeUpdatesById = new Map<Id<'routes'>, TelemetryRouteUpdate>();
	const deliveryUpdatesById = new Map<Id<'deliveries'>, TelemetryDeliveryUpdate>();
	const newUnscheduledByVehicle = new Map<Id<'vehicles'>, TelemetryUnscheduledCreate>();
	const createdAlertsByKey = new Map<string, TelemetryAlertCreate>();
	const updatedAlertsById = new Map<Id<'fleet_alerts'>, TelemetryAlertUpdate>();

	for (const c of args.changes) {
		const veh = c.after;
		const loc = veh.last_location;
		const pingAt = veh.last_ping_at;
		const speedDec = toScaledDecimal(veh.current_speed_kmh, DECIMAL_ZERO);
		const speedNum = decNum(speedDec);
		const route = routeByVehicle.get(veh.id);

		if (route !== undefined) {
			const prevUpdate = routeUpdatesById.get(route.id);
			const baseTrack = prevUpdate?.set.track ?? route.track;
			const baseMax = prevUpdate?.set.max_speed_recorded_kmh ?? route.max_speed_recorded_kmh;
			const baseIdle = prevUpdate?.set.idle_minutes ?? route.idle_minutes;
			const baseStatus = prevUpdate?.set.status ?? route.status;

			const nextTrack = appendCompressedTrackPoint(baseTrack, {
				lat: loc.lat,
				lng: loc.lng,
				at: pingAt,
				speed_kmh: speedNum
			});
			const prevMax = toScaledDecimal(baseMax, DECIMAL_ZERO);
			const nextMax =
				cmpDecimal(speedDec, prevMax) > 0
					? formatScaledDecimal(speedDec, 1)
					: (baseMax ?? formatScaledDecimal(speedDec, 1));
			const startOdo = route.start_odometer_km ?? veh.odometer_km;
			const endOdo = veh.odometer_km;
			const actualDistance = deriveActualDistanceKm({
				startOdometerKm: startOdo,
				endOdometerKm: endOdo,
				track: nextTrack
			});

			let idleMinutes = baseIdle;
			if (c.before.status === 'idle' && veh.status === 'idle' && c.before.last_ping_at != null) {
				const prevMs = parseInstantMs(c.before.last_ping_at);
				const currMs = parseInstantMs(pingAt);
				if (prevMs !== null && currMs !== null) {
					const deltaMin = Math.max(0, Math.round((currMs - prevMs) / 60_000));
					idleMinutes += deltaMin;
				}
			}

			const isMoving = cmpDecimal(speedDec, MOVING_ROUTE_KMH) > 0;
			const shouldCloseUnscheduled =
				route.kind === 'unscheduled_trip' &&
				(baseStatus === 'en_route' || baseStatus === 'planned') &&
				!veh.ignition_on &&
				speedNum <= 3;
			const shouldStartDispatched =
				!shouldCloseUnscheduled &&
				((route.kind === 'dispatched' && baseStatus === 'dispatched' && isMoving) ||
					(route.kind === 'unscheduled_trip' && baseStatus === 'planned' && isMoving));
			const nextStatus = shouldCloseUnscheduled
				? ('completed' as const)
				: shouldStartDispatched
					? ('en_route' as const)
					: undefined;

			const routeStops = deliveriesByRoute.get(route.id) ?? [];
			const arrivedNow = new Set<Id<'deliveries'>>();
			for (const stop of routeStops) {
				const alreadyArrived =
					stop.status === 'arrived' || deliveryUpdatesById.get(stop.id)?.set.status === 'arrived';
				if (!alreadyArrived && haversineMeters(loc, stop.location) <= STOP_ARRIVAL_RADIUS_M) {
					arrivedNow.add(stop.id);
				}
			}

			const { perStop, routeEtaMinutes } = shouldCloseUnscheduled
				? { perStop: [], routeEtaMinutes: 0 }
				: computeMultiStopEtas({
						origin: loc,
						fallbackDestination: route.destination_location,
						stops: routeStops.map((stop) => ({
							id: stop.id,
							location: stop.location,
							arrived:
								stop.status === 'arrived' ||
								arrivedNow.has(stop.id) ||
								deliveryUpdatesById.get(stop.id)?.set.status === 'arrived'
						})),
						currentSpeedKmh: veh.current_speed_kmh
					});
			const etaByStopId = new Map(perStop.map((item) => [item.id, item.eta_minutes]));

			for (const stop of routeStops) {
				const justArrived = arrivedNow.has(stop.id);
				const nextStopEta = shouldCloseUnscheduled ? 0 : etaByStopId.get(stop.id);
				const prevDelPatch = deliveryUpdatesById.get(stop.id)?.set;
				const etaChanged = nextStopEta !== undefined && nextStopEta !== stop.eta_minutes;
				const setsOff = nextStatus === 'en_route' && stop.status === 'pending';
				if (justArrived || setsOff || etaChanged) {
					deliveryUpdatesById.set(stop.id, {
						target: { id: stop.id, revision: stop.revision },
						set: {
							...(setsOff ? { status: 'en_route' as const } : {}),
							...prevDelPatch,
							...(justArrived ? { status: 'arrived' as const, arrived_at: pingAt } : {}),
							...(nextStopEta !== undefined ? { eta_minutes: nextStopEta } : {})
						}
					});
				}
			}

			routeUpdatesById.set(route.id, {
				target: { id: route.id, revision: route.revision },
				set: {
					...(nextStatus !== undefined ? { status: nextStatus } : {}),
					track: nextTrack,
					start_odometer_km: startOdo,
					end_odometer_km: endOdo,
					...(actualDistance !== null ? { actual_distance_km: actualDistance } : {}),
					idle_minutes: idleMinutes,
					max_speed_recorded_kmh: nextMax,
					eta_minutes: routeEtaMinutes
				}
			});
		} else if (
			!tripEnded.has(veh.id) &&
			!newUnscheduledByVehicle.has(veh.id) &&
			cmpDecimal(speedDec, UNSCHEDULED_MIN_SPEED_KMH) > 0 &&
			c.before.last_location != null &&
			haversineMeters(c.before.last_location, loc) >= 1500
		) {
			const departed = departures.get(veh.id) ?? pingAt;
			const startMs = parseInstantMs(departed);
			const plannedEnd = startMs !== null ? Instant.fromEpochMillis(startMs + 3_600_000) : pingAt;
			newUnscheduledByVehicle.set(veh.id, {
				title: `Unscheduled Trip - ${veh.registration_no}`,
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
						speed_kmh: decNum(toScaledDecimal(c.before.current_speed_kmh, DECIMAL_ZERO))
					},
					{ lat: loc.lat, lng: loc.lng, at: pingAt, speed_kmh: speedNum }
				],
				max_speed_recorded_kmh: formatScaledDecimal(speedDec, 1)
			});
		}

		const prevSet = new Set(c.before.active_geofences ?? []);
		const currSet = new Set(veh.active_geofences ?? []);
		const occupiedZones = [...currSet]
			.map((id) => zoneById.get(id))
			.filter((z): z is TelemetryZoneRule => z !== undefined);

		for (const zoneId of currSet) {
			if (prevSet.has(zoneId)) continue;
			const zone = zoneById.get(zoneId);
			const key = telemetryAlertKey(veh.id, 'geofence_enter', zoneId);
			if (zone?.alert_on_enter && !openAlertsByKey.has(key) && !createdAlertsByKey.has(key)) {
				createdAlertsByKey.set(key, {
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
		for (const zoneId of prevSet) {
			if (currSet.has(zoneId)) continue;
			const zone = zoneById.get(zoneId);
			const key = telemetryAlertKey(veh.id, 'geofence_exit', zoneId);
			if (zone?.alert_on_exit && !openAlertsByKey.has(key) && !createdAlertsByKey.has(key)) {
				createdAlertsByKey.set(key, {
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

		let effectiveLimit = toScaledDecimal(veh.speed_limit_kmh, DEFAULT_SPEED_LIMIT_KMH);
		let limitZoneId: Id<'geofences'> | null = null;
		for (const z of occupiedZones) {
			if (z.speed_limit_kmh != null) {
				const zLim = toScaledDecimal(z.speed_limit_kmh, effectiveLimit);
				if (cmpDecimal(zLim, effectiveLimit) < 0) {
					effectiveLimit = zLim;
					limitZoneId = z.id;
				}
			}
		}
		if (cmpDecimal(speedDec, effectiveLimit) > 0) {
			const excess = subDecimal(speedDec, effectiveLimit);
			const severity =
				cmpDecimal(excess, CRITICAL_EXCESS_KMH) >= 0 ? ('critical' as const) : ('warning' as const);
			const limitText = formatScaledDecimal(effectiveLimit, 1);
			const key = telemetryAlertKey(veh.id, 'overspeed', null);
			const existing = openAlertsByKey.get(key);
			if (existing !== undefined) {
				const priorUpdate = updatedAlertsById.get(existing.id);
				const prevCount = priorUpdate?.set.occurrence_count ?? existing.occurrence_count;
				const prevPeakStr = priorUpdate?.set.measured_speed_kmh ?? existing.measured_speed_kmh;
				const prevPeak = toScaledDecimal(prevPeakStr, DECIMAL_ZERO);
				const nextPeak =
					cmpDecimal(speedDec, prevPeak) > 0
						? formatScaledDecimal(speedDec, 1)
						: (prevPeakStr ?? formatScaledDecimal(speedDec, 1));
				const prevSev = priorUpdate?.set.severity ?? existing.severity;
				const nextSeverity =
					prevSev === 'critical' || severity === 'critical'
						? ('critical' as const)
						: ('warning' as const);
				const nextCount = prevCount + 1;
				updatedAlertsById.set(existing.id, {
					target: { id: existing.id, revision: existing.revision },
					set: {
						severity: nextSeverity,
						ended_at: pingAt,
						occurrence_count: nextCount,
						measured_speed_kmh: nextPeak,
						summary: `${veh.registration_no} peak ${nextPeak} km/h (limit ${limitText} km/h, ${nextCount}x).`
					}
				});
			} else if (!createdAlertsByKey.has(key)) {
				createdAlertsByKey.set(key, {
					vehicle_id: veh.id,
					...(veh.driver_id != null ? { driver_id: veh.driver_id } : {}),
					...(route != null ? { route_id: route.id } : {}),
					...(limitZoneId != null ? { geofence_id: limitZoneId } : {}),
					alert_type: 'overspeed',
					severity,
					recorded_at: pingAt,
					ended_at: pingAt,
					location: loc,
					measured_speed_kmh: formatScaledDecimal(speedDec, 1),
					limit_kmh: limitText,
					summary: `${veh.registration_no} recorded ${formatScaledDecimal(speedDec, 1)} km/h (limit ${limitText} km/h).`
				});
			}
		}

		if (veh.status === 'idle' && veh.idle_since != null) {
			const idleStartMs = parseInstantMs(veh.idle_since);
			const pingMs = parseInstantMs(pingAt);
			let maxIdle = DEFAULT_MAX_IDLE_MIN;
			for (const z of occupiedZones) {
				if (z.max_idle_minutes != null && z.max_idle_minutes < maxIdle) {
					maxIdle = z.max_idle_minutes;
				}
			}
			if (idleStartMs !== null && pingMs !== null) {
				const idleMin = Math.floor((pingMs - idleStartMs) / 60_000);
				if (idleMin >= maxIdle) {
					const key = telemetryAlertKey(veh.id, 'excessive_idle', null);
					const existing = openAlertsByKey.get(key);
					if (existing !== undefined) {
						const priorUpdate = updatedAlertsById.get(existing.id);
						const nextCount = (priorUpdate?.set.occurrence_count ?? existing.occurrence_count) + 1;
						updatedAlertsById.set(existing.id, {
							target: { id: existing.id, revision: existing.revision },
							set: {
								ended_at: pingAt,
								occurrence_count: nextCount,
								summary: `${veh.registration_no} idling for ${idleMin} min (threshold ${maxIdle} min).`
							}
						});
					} else if (!createdAlertsByKey.has(key)) {
						createdAlertsByKey.set(key, {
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

		if (c.before.fuel_pct != null && veh.fuel_pct != null) {
			const fuelDrop = subDecimal(
				toScaledDecimal(c.before.fuel_pct, DECIMAL_ZERO),
				toScaledDecimal(veh.fuel_pct, DECIMAL_ZERO)
			);
			const odoDelta = subDecimal(
				toScaledDecimal(veh.odometer_km, DECIMAL_ZERO),
				toScaledDecimal(c.before.odometer_km, DECIMAL_ZERO)
			);
			const key = telemetryAlertKey(veh.id, 'fuel_anomaly', null);
			if (
				cmpDecimal(fuelDrop, PARKED_FUEL_DROP_PCT) >= 0 &&
				cmpDecimal(odoDelta, PARKED_MAX_ODO_DELTA_KM) < 0 &&
				!openAlertsByKey.has(key) &&
				!createdAlertsByKey.has(key)
			) {
				createdAlertsByKey.set(key, {
					vehicle_id: veh.id,
					...(veh.driver_id != null ? { driver_id: veh.driver_id } : {}),
					alert_type: 'fuel_anomaly',
					severity: 'critical',
					recorded_at: pingAt,
					location: loc,
					summary: `${veh.registration_no} fuel dropped ${formatScaledDecimal(fuelDrop, 1)}% while parked (${c.before.fuel_pct}% -> ${veh.fuel_pct}%).`
				});
			}
		}
	}

	return {
		routeUpdates: [...routeUpdatesById.values()],
		deliveryUpdates: [...deliveryUpdatesById.values()],
		newUnscheduledRoutes: [...newUnscheduledByVehicle.values()],
		alertsToCreate: [...createdAlertsByKey.values()],
		alertsToUpdate: [...updatedAlertsById.values()]
	};
}
