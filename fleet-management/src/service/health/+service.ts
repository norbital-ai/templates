// Pure zero-runtime-dep fleet health evaluation service (heartbeat silence, compliance, maintenance).
import {
	DECIMAL_ZERO,
	cmpDecimal,
	type Id,
	type Instant,
	type PlainDate,
	type Point
} from '@norbital-ai/fuselage/pure';
import { parseInstantMs, serviceKmDue, toScaledDecimal } from '../geo/+service.ts';

export const OFFLINE_THRESHOLD_MINUTES = 30;
export const OFFLINE_THRESHOLD_MS = OFFLINE_THRESHOLD_MINUTES * 60_000;
export const EXPIRY_LEAD_DAYS = 30;
export const SERVICE_LEAD_DAYS = 14;

export type VehicleOfflineUpdate = {
	readonly target: { readonly id: Id<'vehicles'>; readonly revision: number };
	readonly set: { readonly status: 'offline'; readonly current_speed_kmh: string };
};

export type FleetAlertCreate = {
	readonly vehicle_id?: Id<'vehicles'>;
	readonly driver_id?: Id<'drivers'>;
	readonly alert_type: 'offline' | 'compliance_expiry' | 'maintenance_due';
	readonly severity: 'warning' | 'critical';
	readonly recorded_at: Instant;
	readonly location?: Point;
	readonly summary: string;
};

export type HeartbeatVehicle = {
	readonly id: Id<'vehicles'>;
	readonly revision: number;
	readonly registration_no: string;
	readonly transponder_id: string;
	readonly status: string;
	readonly driver_id: Id<'drivers'> | null;
	readonly last_location: Point | null;
	readonly last_ping_at: Instant | null;
};

export type ComplianceVehicle = {
	readonly id: Id<'vehicles'>;
	readonly registration_no: string;
	readonly insurance_expiry: PlainDate | null;
	readonly road_tax_expiry: PlainDate | null;
	readonly inspection_expiry: PlainDate | null;
};

export type MaintenanceVehicle = {
	readonly id: Id<'vehicles'>;
	readonly registration_no: string;
	/** Null while no service by distance is near. */
	readonly odometer_km: string | null;
	readonly next_service_km: string | null;
	readonly next_service_date: PlainDate | null;
};

export type DriverComplianceRow = {
	readonly id: Id<'drivers'>;
	readonly employee_code: string;
	readonly full_name: string;
	readonly license_expiry: PlainDate | null;
};

export function evaluateHeartbeats(
	vehicles: readonly HeartbeatVehicle[],
	openOffline: ReadonlySet<Id<'vehicles'>>,
	nowMs: number,
	now: Instant
): {
	readonly vehicleUpdates: readonly VehicleOfflineUpdate[];
	readonly offlineAlerts: readonly FleetAlertCreate[];
	readonly invalidPings: readonly HeartbeatVehicle[];
} {
	const vehicleUpdates: VehicleOfflineUpdate[] = [];
	const offlineAlerts: FleetAlertCreate[] = [];
	const invalidPings: HeartbeatVehicle[] = [];

	for (const vehicle of vehicles) {
		if (
			(vehicle.status !== 'en_route' && vehicle.status !== 'idle') ||
			vehicle.last_ping_at === null
		) {
			continue;
		}
		const pingMs = parseInstantMs(vehicle.last_ping_at);
		if (pingMs === null) {
			invalidPings.push(vehicle);
			continue;
		}
		if (pingMs + OFFLINE_THRESHOLD_MS > nowMs) continue;

		const staleMinutes = Math.round(Math.abs(nowMs - pingMs) / 60_000);
		vehicleUpdates.push({
			target: { id: vehicle.id, revision: vehicle.revision },
			set: { status: 'offline', current_speed_kmh: '0.0' }
		});
		if (!openOffline.has(vehicle.id)) {
			offlineAlerts.push({
				vehicle_id: vehicle.id,
				...(vehicle.driver_id !== null ? { driver_id: vehicle.driver_id } : {}),
				alert_type: 'offline',
				severity: staleMinutes >= 90 ? 'critical' : 'warning',
				recorded_at: now,
				...(vehicle.last_location !== null ? { location: vehicle.last_location } : {}),
				summary: `${vehicle.registration_no} (${vehicle.transponder_id}) lost GPS signal for ${staleMinutes} min.`
			});
		}
	}

	return { vehicleUpdates, offlineAlerts, invalidPings };
}

export function evaluateVehicleCompliance(
	vehicles: readonly ComplianceVehicle[],
	openComplianceVeh: ReadonlySet<Id<'vehicles'>>,
	today: PlainDate,
	expiryHorizon: PlainDate,
	now: Instant
): readonly FleetAlertCreate[] {
	const alerts: FleetAlertCreate[] = [];
	for (const vehicle of vehicles) {
		if (openComplianceVeh.has(vehicle.id)) continue;
		const expiring: string[] = [];
		let anyExpired = false;
		const checkDoc = (label: string, date: PlainDate | null) => {
			if (date === null) return;
			if (date < today) {
				anyExpired = true;
				expiring.push(`${label} expired ${date}`);
			} else if (date <= expiryHorizon) {
				expiring.push(`${label} due ${date}`);
			}
		};
		checkDoc('Insurance', vehicle.insurance_expiry);
		checkDoc('Road tax', vehicle.road_tax_expiry);
		checkDoc('Inspection', vehicle.inspection_expiry);

		if (expiring.length > 0) {
			alerts.push({
				vehicle_id: vehicle.id,
				alert_type: 'compliance_expiry',
				severity: anyExpired ? 'critical' : 'warning',
				recorded_at: now,
				summary: `${vehicle.registration_no} compliance: ${expiring.join('; ')}.`
			});
		}
	}
	return alerts;
}

export function evaluateVehicleMaintenance(
	vehicles: readonly MaintenanceVehicle[],
	openMaintenance: ReadonlySet<Id<'vehicles'>>,
	today: PlainDate,
	serviceHorizon: PlainDate,
	now: Instant
): readonly FleetAlertCreate[] {
	const alerts: FleetAlertCreate[] = [];
	for (const vehicle of vehicles) {
		if (openMaintenance.has(vehicle.id)) continue;
		const kmDue =
			vehicle.odometer_km !== null && serviceKmDue(vehicle.odometer_km, vehicle.next_service_km);
		const dateDue =
			vehicle.next_service_date !== null && vehicle.next_service_date <= serviceHorizon;
		if (!kmDue && !dateDue) continue;

		const overdue =
			(vehicle.odometer_km !== null &&
				vehicle.next_service_km !== null &&
				cmpDecimal(
					toScaledDecimal(vehicle.odometer_km, DECIMAL_ZERO),
					toScaledDecimal(vehicle.next_service_km, DECIMAL_ZERO)
				) >= 0) ||
			(vehicle.next_service_date !== null && vehicle.next_service_date < today);
		const reasons = [
			...(kmDue ? [`odo ${vehicle.odometer_km}/${vehicle.next_service_km} km`] : []),
			...(dateDue ? [`service date ${vehicle.next_service_date}`] : [])
		];
		alerts.push({
			vehicle_id: vehicle.id,
			alert_type: 'maintenance_due',
			severity: overdue ? 'critical' : 'warning',
			recorded_at: now,
			summary: `${vehicle.registration_no} preventive service due (${reasons.join(', ')}).`
		});
	}
	return alerts;
}

export function evaluateDriverCompliance(
	drivers: readonly DriverComplianceRow[],
	openComplianceDrv: ReadonlySet<Id<'drivers'>>,
	today: PlainDate,
	expiryHorizon: PlainDate,
	now: Instant
): readonly FleetAlertCreate[] {
	const alerts: FleetAlertCreate[] = [];
	for (const drv of drivers) {
		if (drv.license_expiry === null || openComplianceDrv.has(drv.id)) continue;
		if (drv.license_expiry > expiryHorizon) continue;
		const expired = drv.license_expiry < today;
		alerts.push({
			driver_id: drv.id,
			alert_type: 'compliance_expiry',
			severity: expired ? 'critical' : 'warning',
			recorded_at: now,
			summary: `Driver ${drv.full_name} (${drv.employee_code}) license ${expired ? 'expired' : 'expiring'} ${drv.license_expiry}.`
		});
	}
	return alerts;
}
