// Pure zero-runtime-dep fleet dispatch compliance, route distance, and route transition planning service.
import {
	DECIMAL_ZERO,
	cmpDecimal,
	subDecimal,
	type Id,
	type Instant,
	type PlainDate
} from '@norbital-ai/fuselage/pure';
import {
	computeMultiStopEtas,
	computeRouteDistanceKm,
	computeTrackDistanceKm,
	driverSatisfiesLicense,
	formatScaledDecimal,
	toScaledDecimal,
	type GeoPoint,
	type LicenseClass,
	type TrackPoint,
	type VehicleStatus
} from '../geo/+service.ts';

export type DispatchVehicleInput = {
	readonly registration_no: string;
	readonly status: VehicleStatus;
	readonly required_license_class: LicenseClass;
	readonly insurance_expiry: PlainDate | null;
	readonly road_tax_expiry: PlainDate | null;
	readonly inspection_expiry: PlainDate | null;
};

export type DispatchDriverInput = {
	readonly full_name: string;
	readonly status: 'active' | 'on_leave' | 'suspended' | 'inactive';
	readonly license_class: LicenseClass;
	readonly license_expiry: PlainDate | null;
};

export type DispatchRefusal =
	| {
			readonly ok: false;
			readonly reason: 'vehicle_maintenance';
			readonly field: 'vehicle_id';
			readonly messageKey: 'errors.dispatch_vehicle_maintenance';
			readonly values: { readonly plate: string };
	  }
	| {
			readonly ok: false;
			readonly reason: 'vehicle_expired';
			readonly field: 'vehicle_id';
			readonly messageKey: 'errors.dispatch_vehicle_expired';
			readonly values: { readonly plate: string };
	  }
	| {
			readonly ok: false;
			readonly reason: 'driver_inactive';
			readonly field: 'driver_id';
			readonly messageKey: 'errors.dispatch_driver_inactive';
			readonly values: { readonly driver: string };
	  }
	| {
			readonly ok: false;
			readonly reason: 'driver_license_expired';
			readonly field: 'driver_id';
			readonly messageKey: 'errors.dispatch_driver_license_expired';
			readonly values: { readonly driver: string };
	  }
	| {
			readonly ok: false;
			readonly reason: 'driver_license_mismatch';
			readonly field: 'driver_id';
			readonly messageKey: 'errors.dispatch_driver_license_mismatch';
			readonly values: { readonly driver: string; readonly required: LicenseClass };
	  };

export type DispatchCheckResult = { readonly ok: true } | DispatchRefusal;

export type RouteStatus =
	'planned' | 'dispatched' | 'en_route' | 'arrived' | 'completed' | 'cancelled';

export const isRouteActive = (status: string): boolean =>
	status === 'dispatched' || status === 'en_route';

export function isVehicleDispatchable(vehicle: DispatchVehicleInput, today: PlainDate): boolean {
	if (vehicle.status === 'maintenance') return false;
	if (vehicle.insurance_expiry != null && vehicle.insurance_expiry < today) return false;
	if (vehicle.road_tax_expiry != null && vehicle.road_tax_expiry < today) return false;
	if (vehicle.inspection_expiry != null && vehicle.inspection_expiry < today) return false;
	return true;
}

export function isDriverDispatchable(
	driver: DispatchDriverInput,
	requiredClass: LicenseClass,
	today: PlainDate
): boolean {
	if (driver.status !== 'active') return false;
	if (driver.license_expiry != null && driver.license_expiry < today) return false;
	return driverSatisfiesLicense(driver.license_class, requiredClass);
}

export function checkDispatchCompliance(input: {
	readonly vehicle: DispatchVehicleInput;
	readonly driver?: DispatchDriverInput | null | undefined;
	readonly today: PlainDate;
}): DispatchCheckResult {
	const { vehicle, driver, today } = input;
	if (vehicle.status === 'maintenance') {
		return {
			ok: false,
			reason: 'vehicle_maintenance',
			field: 'vehicle_id',
			messageKey: 'errors.dispatch_vehicle_maintenance',
			values: { plate: vehicle.registration_no }
		};
	}
	if (
		(vehicle.insurance_expiry != null && vehicle.insurance_expiry < today) ||
		(vehicle.road_tax_expiry != null && vehicle.road_tax_expiry < today) ||
		(vehicle.inspection_expiry != null && vehicle.inspection_expiry < today)
	) {
		return {
			ok: false,
			reason: 'vehicle_expired',
			field: 'vehicle_id',
			messageKey: 'errors.dispatch_vehicle_expired',
			values: { plate: vehicle.registration_no }
		};
	}
	if (driver != null) {
		if (driver.status !== 'active') {
			return {
				ok: false,
				reason: 'driver_inactive',
				field: 'driver_id',
				messageKey: 'errors.dispatch_driver_inactive',
				values: { driver: driver.full_name }
			};
		}
		if (driver.license_expiry != null && driver.license_expiry < today) {
			return {
				ok: false,
				reason: 'driver_license_expired',
				field: 'driver_id',
				messageKey: 'errors.dispatch_driver_license_expired',
				values: { driver: driver.full_name }
			};
		}
		if (!driverSatisfiesLicense(driver.license_class, vehicle.required_license_class)) {
			return {
				ok: false,
				reason: 'driver_license_mismatch',
				field: 'driver_id',
				messageKey: 'errors.dispatch_driver_license_mismatch',
				values: { driver: driver.full_name, required: vehicle.required_license_class }
			};
		}
	}
	return { ok: true };
}

export function deriveActualDistanceKm(input: {
	readonly startOdometerKm: string | null | undefined;
	readonly endOdometerKm: string | null | undefined;
	readonly track: readonly TrackPoint[] | null | undefined;
}): string | null {
	if (
		input.startOdometerKm != null &&
		input.endOdometerKm != null &&
		cmpDecimal(
			toScaledDecimal(input.endOdometerKm, DECIMAL_ZERO),
			toScaledDecimal(input.startOdometerKm, DECIMAL_ZERO)
		) >= 0
	) {
		return formatScaledDecimal(
			subDecimal(
				toScaledDecimal(input.endOdometerKm, DECIMAL_ZERO),
				toScaledDecimal(input.startOdometerKm, DECIMAL_ZERO)
			),
			2
		);
	}
	if (input.track && input.track.length >= 2) {
		return computeTrackDistanceKm(input.track);
	}
	return null;
}

export type RouteUpdateChangeInput<
	TSet extends { readonly eta_minutes?: number | null | undefined } = {
		readonly eta_minutes?: number | null | undefined;
	}
> = {
	readonly before: {
		readonly status: RouteStatus;
		readonly vehicle_id: Id<'vehicles'>;
	};
	readonly after: {
		readonly id: Id<'routes'>;
		readonly kind: 'dispatched' | 'unscheduled_trip';
		readonly status: RouteStatus;
		readonly vehicle_id: Id<'vehicles'>;
		readonly driver_id: Id<'drivers'> | null;
		readonly origin_location: GeoPoint;
		readonly destination_location: GeoPoint;
		readonly actual_departure: Instant | null;
		readonly actual_arrival: Instant | null;
		readonly start_odometer_km: string | null;
		readonly end_odometer_km: string | null;
		readonly track: readonly TrackPoint[] | null;
	};
	readonly set: TSet;
	readonly changedStatus: boolean;
	readonly changedVehicle: boolean;
	readonly changedDriver: boolean;
	readonly changedGeometry: boolean;
	readonly changedPlannedDistance: boolean;
	readonly changedActualDistance: boolean;
	readonly changedOdoOrTrack: boolean;
};

export type RouteUpdateVehicleRow = DispatchVehicleInput & {
	readonly id: Id<'vehicles'>;
	readonly revision: number;
	readonly odometer_km: string | null;
	readonly last_location: GeoPoint | null;
	readonly current_speed_kmh: string | null;
};

export type RouteUpdateStopRow = {
	readonly id: Id<'deliveries'>;
	readonly revision: number;
	readonly route_id: Id<'routes'> | null;
	readonly status: string;
	readonly location: GeoPoint;
};

export type RouteStopUpdate = {
	readonly target: { readonly id: Id<'deliveries'>; readonly revision: number };
	readonly set: {
		readonly route_id?: null;
		readonly status?: 'pending' | 'en_route';
		readonly eta_minutes?: number | null;
		readonly arrived_at?: null;
	};
};

export type RouteVehicleUpdate = {
	readonly target: { readonly id: Id<'vehicles'>; readonly revision: number };
	readonly set: { readonly status: 'available' | 'en_route' };
};

export function collectRouteUpdateLookups(changes: readonly RouteUpdateChangeInput[]): {
	readonly vehicleIds: readonly Id<'vehicles'>[];
	readonly driverIds: readonly Id<'drivers'>[];
	readonly needStopsIds: readonly Id<'routes'>[];
} {
	const vehicleIds = [
		...new Set(
			changes.flatMap((c) => {
				const active = isRouteActive(c.after.status);
				const drawsOnVehicle =
					c.changedStatus ||
					((c.changedVehicle || c.changedDriver) && (active || isRouteActive(c.before.status))) ||
					(c.changedGeometry && (active || c.set.eta_minutes === undefined));
				return drawsOnVehicle ? [c.before.vehicle_id, c.after.vehicle_id] : [];
			})
		)
	];
	const driverIds = [
		...new Set(
			changes.map((c) => c.after.driver_id).filter((id): id is Id<'drivers'> => id != null)
		)
	];
	const needStopsIds = changes.flatMap((c) =>
		(c.changedStatus &&
			(c.after.status === 'dispatched' ||
				c.after.status === 'en_route' ||
				c.after.status === 'cancelled')) ||
		c.changedGeometry
			? [c.after.id]
			: []
	);
	return { vehicleIds, driverIds, needStopsIds };
}

export function checkRouteBatchDispatchCompliance(args: {
	readonly changes: readonly RouteUpdateChangeInput[];
	readonly vehicleById: ReadonlyMap<Id<'vehicles'>, DispatchVehicleInput>;
	readonly driverById: ReadonlyMap<Id<'drivers'>, DispatchDriverInput>;
	readonly today: PlainDate;
}): DispatchCheckResult {
	for (const c of args.changes) {
		const enteringActive =
			c.after.kind === 'dispatched' &&
			isRouteActive(c.after.status) &&
			(c.changedStatus || c.changedVehicle || c.changedDriver);
		if (!enteringActive) continue;

		const vehicle = args.vehicleById.get(c.after.vehicle_id);
		if (!vehicle) continue;
		const driver = c.after.driver_id != null ? args.driverById.get(c.after.driver_id) : undefined;
		const verdict = checkDispatchCompliance({ vehicle, driver, today: args.today });
		if (!verdict.ok) return verdict;
	}
	return { ok: true };
}

export type RoutePatchFields = {
	readonly planned_distance_km?: string;
	readonly actual_departure?: Instant;
	readonly actual_arrival?: Instant;
	readonly start_odometer_km?: string;
	readonly end_odometer_km?: string;
	readonly actual_distance_km?: string;
	readonly eta_minutes?: number;
};

export function planRouteUpdates<
	TSet extends { readonly eta_minutes?: number | null | undefined }
>(args: {
	readonly changes: readonly RouteUpdateChangeInput<TSet>[];
	readonly vehicleById: ReadonlyMap<Id<'vehicles'>, RouteUpdateVehicleRow>;
	readonly stops: readonly RouteUpdateStopRow[];
	readonly now: Instant;
}): {
	readonly sets: readonly (TSet & RoutePatchFields)[];
	readonly vehicleUpdates: readonly RouteVehicleUpdate[];
	readonly stopUpdates: readonly RouteStopUpdate[];
} {
	const stopsByRoute = new Map<Id<'routes'>, RouteUpdateStopRow[]>();
	for (const stop of args.stops) {
		if (stop.route_id === null) continue;
		const list = stopsByRoute.get(stop.route_id) ?? [];
		list.push(stop);
		stopsByRoute.set(stop.route_id, list);
	}

	const stopUpdates = new Map<Id<'deliveries'>, RouteStopUpdate>();
	const vehicleUpdates = new Map<Id<'vehicles'>, RouteVehicleUpdate>();

	const sets = args.changes.map((c) => {
		const vehicle = args.vehicleById.get(c.after.vehicle_id);
		const priorVehicle =
			c.before.vehicle_id !== c.after.vehicle_id
				? args.vehicleById.get(c.before.vehicle_id)
				: undefined;

		const routeStops = stopsByRoute.get(c.after.id) ?? [];
		const plannedDistance =
			c.changedGeometry && !c.changedPlannedDistance
				? computeRouteDistanceKm(
						c.after.origin_location,
						c.after.destination_location,
						routeStops.map((s) => s.location)
					)
				: undefined;

		const actualDeparture =
			c.changedStatus && c.after.status === 'en_route' && c.after.actual_departure == null
				? args.now
				: undefined;
		const reachedDestination =
			c.changedStatus && (c.after.status === 'arrived' || c.after.status === 'completed');
		const actualArrival =
			reachedDestination && c.after.actual_arrival == null ? args.now : undefined;

		const startOdo =
			c.changedStatus &&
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
			!c.changedActualDistance &&
			(startOdo !== undefined || endOdo !== undefined || c.changedOdoOrTrack || reachedDestination)
				? (deriveActualDistanceKm({
						startOdometerKm: effStart,
						endOdometerKm: effEnd,
						track: c.after.track
					}) ?? undefined)
				: undefined;

		const nowActive = isRouteActive(c.after.status);
		const wasActive = isRouteActive(c.before.status);
		const becameActive = c.changedStatus && nowActive;

		const multiEta =
			!reachedDestination && (c.changedGeometry || becameActive)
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

		if (c.changedStatus && c.after.status === 'cancelled') {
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
		} else if (becameActive || (c.changedGeometry && nowActive)) {
			for (const stop of routeStops) {
				const moveEnRoute = becameActive && stop.status === 'pending';
				const stopEta =
					moveEnRoute || c.set.eta_minutes === undefined ? etaByStopId?.get(stop.id) : undefined;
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
				(c.changedStatus || c.changedVehicle) &&
				vehicle.status !== 'en_route'
			) {
				vehicleUpdates.set(vehicle.id, {
					target: { id: vehicle.id, revision: vehicle.revision },
					set: { status: 'en_route' }
				});
			} else if (
				c.changedStatus &&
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

	return {
		sets,
		vehicleUpdates: [...vehicleUpdates.values()],
		stopUpdates: [...stopUpdates.values()]
	};
}
