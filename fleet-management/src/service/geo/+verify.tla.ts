// Direct-import formal verification of Fleet Management status, license hierarchy, and geofence service (`./+service.ts`).
// Proves sticky maintenance status across telemetry streams, license hierarchy isolation, and symmetric geometry.
import {
	deriveVehicleStatus,
	driverSatisfiesLicense,
	haversineKm,
	haversineMeters,
	isInsideZone,
	polygonCentroid,
	roundCoord,
	type LicenseClass,
	type VehicleStatus
} from './+service.ts';

const P1 = { lat: 1.35, lng: 103.82 } as const;
const P2 = { lat: 1.37, lng: 103.85 } as const;
const POLY = [
	{ lat: 1.34, lng: 103.81 },
	{ lat: 1.34, lng: 103.83 },
	{ lat: 1.36, lng: 103.83 },
	{ lat: 1.36, lng: 103.81 }
] as const;

let status: VehicleStatus = 'stopped';
let enteredMaintenance = false;
let driverLic: LicenseClass = 'class_3';
let requiredLic: LicenseClass = 'class_3';

export function receiveTelemetry(speed: 0 | 3 | 10, ignition: boolean) {
	status = deriveVehicleStatus(status, speed, ignition);
}

export function sendToMaintenance() {
	status = 'maintenance';
	enteredMaintenance = true;
}

export function checkLicensePair(driver: LicenseClass, required: LicenseClass) {
	driverLic = driver;
	requiredLic = required;
}

/** Maintenance status is strictly absorbing under telemetry updates until explicitly cleared outside telemetry. */
export function maintenanceStatusStickyAcrossTelemetry() {
	return !enteredMaintenance || status === 'maintenance';
}

/** License hierarchy, symmetric Haversine distance, and polygon/circle containment hold in every state. */
export function licenseHierarchyAndGeofenceSound() {
	const ok = driverSatisfiesLicense(driverLic, requiredLic);
	if (driverLic === requiredLic && !ok) return false;
	if (
		(driverLic === 'class_3' || driverLic === 'class_4' || driverLic === 'class_5') &&
		(requiredLic === 'hazmat' || requiredLic === 'crane') &&
		ok
	) {
		return false;
	}
	if (driverLic === 'class_3' && requiredLic === 'class_5' && ok) return false;
	if (driverLic === 'class_5' && requiredLic === 'class_3' && !ok) return false;
	if (haversineKm(P1, P1) !== 0 || Math.abs(haversineKm(P1, P2) - haversineKm(P2, P1)) > 1e-9) {
		return false;
	}
	if (Math.abs(haversineMeters(P1, P2) - haversineKm(P1, P2) * 1000) > 1e-6) return false;
	if (!isInsideZone(P1, { shape: 'circle', center: P1, radius_m: 100 })) return false;
	const centroid = polygonCentroid(POLY);
	return (
		centroid !== null &&
		roundCoord(centroid.lat) === centroid.lat &&
		isInsideZone(centroid, { shape: 'polygon', boundary: POLY })
	);
}
