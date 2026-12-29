// Direct-import formal verification of Fleet Management `src/service/vehicle_logs/+service.ts`.
// Proves grounding convergence, commutative max-preserving patch merges, service interval math,
// ordered fuel efficiency derivation, route window attribution, and fuel anomaly checks.
import { Instant, PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import {
	computeFuelLogEfficiencies,
	computeNextServiceKm,
	evaluateFuelAnomalies,
	findCoveringRoute,
	isMaintenanceBlocker,
	mergeVehiclePatches,
	reconcileVehicleGrounding,
	type LogStatus
} from './+service.ts';

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

type VehicleState = 'available' | 'maintenance';
type FuelMode = 'normal' | 'overfill' | 'far_station';

let vehState: VehicleState = 'available';
let logStatus: LogStatus = 'open';
let fuelMode: FuelMode = 'normal';

export function setVehicleLogCase(v: VehicleState, s: LogStatus, f: FuelMode) {
	vehState = v;
	logStatus = s;
	fuelMode = f;
}

const T1 = Instant.make('2026-04-10T08:00:00.000Z');
const T2 = Instant.make('2026-04-10T09:00:00.000Z');
const T3 = Instant.make('2026-04-10T10:00:00.000Z');
const P1 = { lat: 1.3, lng: 103.8 };
const PFAR = { lat: 1.33, lng: 103.83 };

/** Maintenance grounding, commutative patch merges, fuel efficiency, and fuel anomalies stay sound. */
export function vehicleLogRulesSound() {
	const defectLog = {
		id: 'l1',
		vehicle_id: 'v1',
		kind: 'inspection' as const,
		status: logStatus,
		inspection_result: 'critical_defect' as const
	};
	const activeBlocker = logStatus === 'open' || logStatus === 'in_progress';
	if (isMaintenanceBlocker(defectLog) !== activeBlocker) return false;

	const nextStatus = reconcileVehicleGrounding({
		currentStatus: vehState,
		openBlockers: [defectLog]
	});
	if (activeBlocker && vehState === 'available' && nextStatus !== 'maintenance') return false;
	if (activeBlocker && vehState === 'maintenance' && nextStatus !== undefined) return false;
	if (!activeBlocker && vehState === 'maintenance' && nextStatus !== 'available') return false;
	if (!activeBlocker && vehState === 'available' && nextStatus !== undefined) return false;

	const pa = {
		status: 'available' as const,
		odometer_km: '1200.0',
		next_service_km: '15000.0',
		next_service_date: PlainDate.make('2026-06-01')
	};
	const pb = {
		status: 'maintenance' as const,
		odometer_km: '1300.0',
		next_service_km: '16000.0',
		next_service_date: PlainDate.make('2026-07-01')
	};
	const mAB = mergeVehiclePatches(pa, pb);
	const mBA = mergeVehiclePatches(pb, pa);
	if (
		mAB.status !== 'maintenance' ||
		mBA.status !== 'maintenance' ||
		mAB.odometer_km !== '1300.0' ||
		mBA.odometer_km !== '1300.0' ||
		mAB.next_service_km !== mBA.next_service_km ||
		mAB.next_service_date !== mBA.next_service_date
	) {
		return false;
	}

	const nextKm = computeNextServiceKm({
		logOdometerKm: '10000.0',
		vehicleOdometerKm: '9500.0',
		serviceIntervalKm: 15000
	});
	if (nextKm !== '25000.0') return false;

	const eff = computeFuelLogEfficiencies([
		{ id: 'f2', occurred_at: T2, odometer_km: '1500.0', fuel_liters: 50 },
		{ id: 'f1', occurred_at: T1, odometer_km: '1000.0', fuel_liters: 40 }
	]);
	if (eff.get('f1') !== null || eff.get('f2') !== 10) return false;

	const rteId = testId<'routes'>('r1');
	const vehId = testId<'vehicles'>('v1');
	const drvId = testId<'drivers'>('d1');
	const covered = findCoveringRoute(
		[
			{
				id: rteId,
				vehicle_id: vehId,
				driver_id: drvId,
				planned_departure: T1,
				planned_arrival: T3,
				actual_departure: null,
				actual_arrival: null
			}
		],
		vehId,
		T2
	);
	if (covered?.id !== rteId) return false;

	const anomalies = evaluateFuelAnomalies({
		registrationNo: 'SGX1',
		logNumber: 'LOG-1',
		fuelLiters: fuelMode === 'overfill' ? 120 : 50,
		tankCapacityL: '100.0',
		occurredAt: T2,
		logLocation: fuelMode === 'far_station' ? PFAR : P1,
		vehicleLastLocation: P1,
		vehicleLastPingAt: T2
	});
	if (fuelMode === 'normal') return anomalies.length === 0;
	if (fuelMode === 'overfill') return anomalies.some((a) => a.severity === 'critical');
	return anomalies.some((a) => a.severity === 'warning');
}
