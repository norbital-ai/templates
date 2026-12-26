import { BigDecimal, DateTime } from 'effect';
import type { Id, Instant, PlainDate } from '@norbital-ai/fuselage';
import {
	formatBigDecimal,
	haversineMeters,
	parseInstant,
	toDecimal,
	type GeoPoint,
	type VehicleStatus
} from '../../../../lib/geo.js';

const ZERO = BigDecimal.fromBigInt(0n);
export const FUEL_STATION_MAX_DIST_M = 1000;
export const TANK_OVERFILL_FACTOR = 1.05;

export type LogKind = 'inspection' | 'maintenance' | 'fuel' | 'incident';
export type LogStatus = 'open' | 'in_progress' | 'completed' | 'waived';

export type LogBlockerInput = {
	readonly id: string;
	readonly vehicle_id: string;
	readonly kind: LogKind;
	readonly status: LogStatus;
	readonly inspection_result?: 'pass' | 'minor_defect' | 'critical_defect' | null;
};

export function isMaintenanceBlocker(log: LogBlockerInput): boolean {
	if (log.kind === 'maintenance') {
		return log.status === 'in_progress';
	}
	if (log.kind === 'inspection') {
		return (
			(log.status === 'open' || log.status === 'in_progress') &&
			log.inspection_result === 'critical_defect'
		);
	}
	return false;
}

export function reconcileVehicleGrounding(args: {
	readonly currentStatus: VehicleStatus;
	readonly openBlockers: readonly LogBlockerInput[];
}): 'maintenance' | 'available' | undefined {
	const hasBlocker = args.openBlockers.some(isMaintenanceBlocker);
	if (hasBlocker) {
		return args.currentStatus === 'maintenance' ? undefined : 'maintenance';
	}
	return args.currentStatus === 'maintenance' ? 'available' : undefined;
}

export type VehicleLogPatch = {
	readonly status?: 'available' | 'maintenance';
	readonly odometer_km?: string;
	readonly next_service_km?: string | null;
	readonly next_service_date?: PlainDate | null;
};

export function mergeVehiclePatches(a: VehicleLogPatch, b: VehicleLogPatch): VehicleLogPatch {
	const status =
		a.status === 'maintenance' || b.status === 'maintenance'
			? ('maintenance' as const)
			: (b.status ?? a.status);

	const odometer_km =
		a.odometer_km !== undefined && b.odometer_km !== undefined
			? BigDecimal.isGreaterThan(toDecimal(b.odometer_km, ZERO), toDecimal(a.odometer_km, ZERO))
				? b.odometer_km
				: a.odometer_km
			: (b.odometer_km ?? a.odometer_km);

	const next_service_km =
		a.next_service_km != null && b.next_service_km != null
			? BigDecimal.isGreaterThan(
					toDecimal(b.next_service_km, ZERO),
					toDecimal(a.next_service_km, ZERO)
				)
				? b.next_service_km
				: a.next_service_km
			: (a.next_service_km ??
				b.next_service_km ??
				(a.next_service_km === null || b.next_service_km === null ? null : undefined));
	const next_service_date =
		a.next_service_date != null && b.next_service_date != null
			? b.next_service_date > a.next_service_date
				? b.next_service_date
				: a.next_service_date
			: (a.next_service_date ??
				b.next_service_date ??
				(a.next_service_date === null || b.next_service_date === null ? null : undefined));

	return {
		...(status !== undefined ? { status } : {}),
		...(odometer_km !== undefined ? { odometer_km } : {}),
		...(next_service_km !== undefined ? { next_service_km } : {}),
		...(next_service_date !== undefined ? { next_service_date } : {})
	};
}

export function computeNextServiceKm(args: {
	readonly explicitNextServiceKm?: number | null | undefined;
	readonly logOdometerKm?: string | null | undefined;
	readonly vehicleOdometerKm: string;
	readonly serviceIntervalKm?: number | null | undefined;
}): string {
	if (args.explicitNextServiceKm != null) {
		return formatBigDecimal(toDecimal(args.explicitNextServiceKm, ZERO), 1);
	}
	const interval = args.serviceIntervalKm ?? 15000;
	const baseOdo = args.logOdometerKm ?? args.vehicleOdometerKm;
	return formatBigDecimal(
		BigDecimal.sum(toDecimal(baseOdo, ZERO), BigDecimal.fromBigInt(BigInt(interval))),
		1
	);
}

export type FuelLogEntry = {
	readonly id: string;
	readonly occurred_at: Instant;
	readonly odometer_km: string | null;
	readonly fuel_liters: number | null | undefined;
};

export function computeFuelLogEfficiencies(
	logs: readonly FuelLogEntry[]
): ReadonlyMap<string, number | null> {
	const ordered = [...logs].sort(
		(a, b) => a.occurred_at.localeCompare(b.occurred_at) || a.id.localeCompare(b.id)
	);
	const out = new Map<string, number | null>();
	let prevOdo: BigDecimal.BigDecimal | null = null;

	for (const log of ordered) {
		if (log.odometer_km == null) {
			out.set(log.id, null);
			continue;
		}
		const currOdo = toDecimal(log.odometer_km, ZERO);
		let kml: number | null = null;
		if (
			prevOdo !== null &&
			BigDecimal.isGreaterThan(currOdo, prevOdo) &&
			log.fuel_liters != null &&
			log.fuel_liters > 0
		) {
			const deltaKm = BigDecimal.subtract(currOdo, prevOdo);
			const litersDec = toDecimal(log.fuel_liters, ZERO);
			if (BigDecimal.isGreaterThan(litersDec, ZERO)) {
				kml = Number(formatBigDecimal(BigDecimal.divideUnsafe(deltaKm, litersDec), 2));
			}
		}
		out.set(log.id, kml);
		if (prevOdo === null || BigDecimal.isGreaterThan(currOdo, prevOdo)) {
			prevOdo = currOdo;
		}
	}
	return out;
}

export type RouteWindow = {
	readonly id: Id<'routes'>;
	readonly vehicle_id: Id<'vehicles'>;
	readonly driver_id: Id<'drivers'> | null;
	readonly planned_departure: Instant;
	readonly planned_arrival: Instant;
	readonly actual_departure: Instant | null;
	readonly actual_arrival: Instant | null;
};

export function findCoveringRoute(
	routes: readonly RouteWindow[],
	vehicleId: Id<'vehicles'>,
	occurredAt: Instant
): RouteWindow | null {
	const occDt = parseInstant(occurredAt);
	if (!occDt) return null;
	return (
		routes.find((r) => {
			if (r.vehicle_id !== vehicleId || r.driver_id == null) return false;
			const startDt = parseInstant(r.actual_departure ?? r.planned_departure);
			const endDt = parseInstant(r.actual_arrival ?? r.planned_arrival);
			if (!startDt || !endDt) return false;
			return (
				DateTime.isGreaterThanOrEqualTo(occDt, startDt) &&
				DateTime.isLessThanOrEqualTo(occDt, endDt)
			);
		}) ?? null
	);
}

export function evaluateFuelAnomalies(args: {
	readonly registrationNo: string;
	readonly logNumber: string;
	readonly fuelLiters: number | null | undefined;
	readonly tankCapacityL: string | null;
	readonly occurredAt: Instant;
	readonly logLocation: GeoPoint | null;
	readonly vehicleLastLocation: GeoPoint | null;
	readonly vehicleLastPingAt: Instant | null;
}): readonly {
	readonly severity: 'warning' | 'critical';
	readonly location?: GeoPoint;
	readonly summary: string;
}[] {
	const findings: {
		readonly severity: 'warning' | 'critical';
		readonly location?: GeoPoint;
		readonly summary: string;
	}[] = [];

	if (args.fuelLiters == null) return findings;

	if (args.tankCapacityL != null) {
		const cap = BigDecimal.toNumberUnsafe(toDecimal(args.tankCapacityL, ZERO));
		if (cap > 0 && args.fuelLiters > cap * TANK_OVERFILL_FACTOR) {
			findings.push({
				severity: 'critical',
				...(args.logLocation != null ? { location: args.logLocation } : {}),
				summary: `${args.registrationNo} fueled ${args.fuelLiters} L exceeding ${args.tankCapacityL} L tank capacity (${args.logNumber}).`
			});
		}
	}

	if (
		args.logLocation != null &&
		args.vehicleLastLocation != null &&
		args.vehicleLastPingAt != null
	) {
		const occDt = parseInstant(args.occurredAt);
		const pingDt = parseInstant(args.vehicleLastPingAt);
		const within30m =
			occDt != null &&
			pingDt != null &&
			Math.abs(DateTime.toEpochMillis(occDt) - DateTime.toEpochMillis(pingDt)) <= 30 * 60_000;
		const distM = Math.round(haversineMeters(args.logLocation, args.vehicleLastLocation));
		if (within30m && distM > FUEL_STATION_MAX_DIST_M) {
			findings.push({
				severity: 'warning',
				location: args.logLocation,
				summary: `${args.registrationNo} fuel receipt (${args.logNumber}) is ${distM} m away from vehicle GPS.`
			});
		}
	}
	return findings;
}
