import { BigDecimal } from 'effect';
import type { PlainDate } from '@norbital-ai/fuselage';
import {
	computeTrackDistanceKm,
	driverSatisfiesLicense,
	formatBigDecimal,
	toDecimal,
	type LicenseClass,
	type TrackPoint,
	type VehicleStatus
} from '../../../lib/geo.js';

const ZERO = BigDecimal.fromBigInt(0n);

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
		BigDecimal.isGreaterThanOrEqualTo(
			toDecimal(input.endOdometerKm, ZERO),
			toDecimal(input.startOdometerKm, ZERO)
		)
	) {
		return formatBigDecimal(
			BigDecimal.subtract(
				toDecimal(input.endOdometerKm, ZERO),
				toDecimal(input.startOdometerKm, ZERO)
			),
			2
		);
	}
	if (input.track && input.track.length >= 2) {
		return computeTrackDistanceKm(input.track);
	}
	return null;
}
