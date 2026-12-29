// Direct-import formal verification of Fleet Management `src/service/dispatch/+service.ts`.
// Proves vehicle/driver dispatch compliance gating, odometer vs track distance derivation,
// lookup selection, and route lifecycle transition planning (stop requeue, ETA, vehicle status).
import { Instant, PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import {
	checkDispatchCompliance,
	checkRouteBatchDispatchCompliance,
	collectRouteUpdateLookups,
	deriveActualDistanceKm,
	isDriverDispatchable,
	isRouteActive,
	isVehicleDispatchable,
	planRouteUpdates,
	type DispatchDriverInput,
	type RouteStatus,
	type RouteUpdateChangeInput,
	type RouteUpdateVehicleRow
} from './+service.ts';

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

type VehicleCond = 'ok' | 'maintenance' | 'expired';
type DriverCond = 'ok' | 'inactive' | 'expired' | 'mismatch';
type TransitionMode = 'start' | 'complete' | 'cancel';

let vehCond: VehicleCond = 'ok';
let drvCond: DriverCond = 'ok';
let transition: TransitionMode = 'start';

export function setDispatchCase(v: VehicleCond, d: DriverCond, t: TransitionMode) {
	vehCond = v;
	drvCond = d;
	transition = t;
}

const TODAY = PlainDate.make('2026-04-10');
const PAST = PlainDate.make('2026-04-01');
const FUTURE = PlainDate.make('2026-06-01');
const NOW = Instant.make('2026-04-10T08:00:00.000Z');
const ORIGIN = { lat: 1.3, lng: 103.8 };
const DEST = { lat: 1.35, lng: 103.9 };

/** Dispatch compliance refuses non-compliant crews and route transitions keep stops/vehicles consistent. */
export function dispatchComplianceAndTransitionsSound() {
	const vehId = testId<'vehicles'>('veh-1');
	const drvId = testId<'drivers'>('drv-1');
	const rteId = testId<'routes'>('rte-1');
	const delId = testId<'deliveries'>('del-1');
	const vehicle: RouteUpdateVehicleRow = {
		id: vehId,
		revision: 1,
		registration_no: 'SGX1234A',
		status: vehCond === 'maintenance' ? 'maintenance' : 'available',
		required_license_class: 'class_4',
		insurance_expiry: vehCond === 'expired' ? PAST : FUTURE,
		road_tax_expiry: FUTURE,
		inspection_expiry: FUTURE,
		odometer_km: '1250.0',
		last_location: ORIGIN,
		current_speed_kmh: '40.0'
	};
	const driver: DispatchDriverInput = {
		full_name: 'Alex Tan',
		status: drvCond === 'inactive' ? 'on_leave' : 'active',
		license_class: drvCond === 'mismatch' ? 'class_3' : 'class_4',
		license_expiry: drvCond === 'expired' ? PAST : FUTURE
	};

	const vOk = isVehicleDispatchable(vehicle, TODAY);
	const dOk = isDriverDispatchable(driver, vehicle.required_license_class, TODAY);
	if (vOk !== (vehCond === 'ok')) return false;
	if (dOk !== (drvCond === 'ok')) return false;

	const verdict = checkDispatchCompliance({ vehicle, driver, today: TODAY });
	if (vehCond === 'maintenance') {
		if (verdict.ok || verdict.reason !== 'vehicle_maintenance') return false;
	} else if (vehCond === 'expired') {
		if (verdict.ok || verdict.reason !== 'vehicle_expired') return false;
	} else if (drvCond === 'inactive') {
		if (verdict.ok || verdict.reason !== 'driver_inactive') return false;
	} else if (drvCond === 'expired') {
		if (verdict.ok || verdict.reason !== 'driver_license_expired') return false;
	} else if (drvCond === 'mismatch') {
		if (verdict.ok || verdict.reason !== 'driver_license_mismatch') return false;
	} else if (!verdict.ok) {
		return false;
	}

	const distOdo = deriveActualDistanceKm({
		startOdometerKm: '100.0',
		endOdometerKm: '125.5',
		track: null
	});
	const distTrack = deriveActualDistanceKm({
		startOdometerKm: '200.0',
		endOdometerKm: '100.0',
		track: [
			{ lat: 1.3, lng: 103.8, at: NOW, speed_kmh: 30 },
			{ lat: 1.31, lng: 103.81, at: NOW, speed_kmh: 30 }
		]
	});
	if (distOdo !== '25.50' || distTrack === null || Number(distTrack) <= 0) return false;

	const beforeStatus: RouteStatus = transition === 'start' ? 'dispatched' : 'en_route';
	const afterStatus: RouteStatus =
		transition === 'start' ? 'en_route' : transition === 'complete' ? 'completed' : 'cancelled';
	if (isRouteActive('en_route') !== true || isRouteActive('completed') !== false) return false;

	const change: RouteUpdateChangeInput = {
		before: { status: beforeStatus, vehicle_id: vehicle.id },
		after: {
			id: rteId,
			kind: 'dispatched',
			status: afterStatus,
			vehicle_id: vehicle.id,
			driver_id: drvId,
			origin_location: ORIGIN,
			destination_location: DEST,
			actual_departure: transition === 'start' ? null : NOW,
			actual_arrival: null,
			start_odometer_km: transition === 'start' ? null : '1200.0',
			end_odometer_km: null,
			track: null
		},
		set: {},
		changedStatus: true,
		changedVehicle: false,
		changedDriver: false,
		changedGeometry: false,
		changedPlannedDistance: false,
		changedActualDistance: false,
		changedOdoOrTrack: false
	};

	const lookups = collectRouteUpdateLookups([change]);
	if (!lookups.vehicleIds.includes(vehicle.id)) return false;

	const batchVerdict = checkRouteBatchDispatchCompliance({
		changes: [change],
		vehicleById: new Map([[vehicle.id, vehicle]]),
		driverById: new Map([[drvId, driver]]),
		today: TODAY
	});
	if (transition === 'start' && batchVerdict.ok !== verdict.ok) return false;

	const planned = planRouteUpdates({
		changes: [change],
		vehicleById: new Map([[vehicle.id, vehicle]]),
		stops: [
			{
				id: delId,
				revision: 1,
				route_id: rteId,
				status: 'pending',
				location: DEST
			}
		],
		now: NOW
	});
	const patched = planned.sets[0];
	if (patched === undefined) return false;

	if (transition === 'start') {
		if (patched.actual_departure !== NOW || patched.start_odometer_km !== '1250.0') return false;
		if (planned.stopUpdates[0]?.set.status !== 'en_route') return false;
		if (vehCond !== 'maintenance' && planned.vehicleUpdates[0]?.set.status !== 'en_route') {
			return false;
		}
	} else if (transition === 'complete') {
		if (
			patched.actual_arrival !== NOW ||
			patched.eta_minutes !== 0 ||
			patched.actual_distance_km !== '50.00'
		) {
			return false;
		}
	} else if (transition === 'cancel') {
		if (
			planned.stopUpdates[0]?.set.route_id !== null ||
			planned.stopUpdates[0]?.set.status !== 'pending'
		) {
			return false;
		}
	}
	return true;
}
