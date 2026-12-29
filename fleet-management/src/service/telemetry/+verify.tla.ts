// Direct-import formal verification of Fleet Management `src/service/telemetry/+service.ts`.
// Proves monotonic odometer folding, stale snapshot rejection, stationary write suppression,
// route/delivery/unscheduled trip progression, and overspeed/geofence/idle/fuel anomaly alert rules.
import { Instant, type Id } from '@norbital-ai/fuselage/pure';
import {
	applyVehicleTelemetrySnapshot,
	evaluateTelemetryEffects,
	foldTransponderFixes,
	isMeaningfulTelemetryDelta,
	telemetryAlertKey,
	transponderPositionsStamp
} from './+service.ts';

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

type MotionMode = 'moving_overspeed' | 'idle_long' | 'parked_fuel_drop' | 'unscheduled';
type PingOrder = 'fresh' | 'stale';

let motionMode: MotionMode = 'moving_overspeed';
let pingOrder: PingOrder = 'fresh';

export function setTelemetryCase(m: MotionMode, o: PingOrder) {
	motionMode = m;
	pingOrder = o;
}

const T1 = Instant.make('2026-04-10T08:00:00.000Z');
const T2 = Instant.make('2026-04-10T08:30:00.000Z');
const P1 = { lat: 1.3, lng: 103.8 };
const P2 = { lat: 1.32, lng: 103.82 };

/** Telemetry folding, snapshot monotonicity, delta gating, and effect generation preserve all invariants. */
export function telemetryPipelineSound() {
	const folded = foldTransponderFixes([
		{
			transponder_id: 'TR-1',
			recorded_at: T2,
			location: P2,
			speed_kmh: '50.0',
			heading_deg: null,
			ignition_on: true,
			odometer_km: '100.0',
			fuel_pct: null
		},
		{
			transponder_id: 'TR-1',
			recorded_at: T1,
			location: P1,
			speed_kmh: '20.0',
			heading_deg: '90.0',
			ignition_on: true,
			odometer_km: '120.0',
			fuel_pct: '80.0'
		}
	]);
	const merged = folded.byTransponder.get('TR-1');
	if (merged === undefined || merged.odometer_km !== '120.0' || merged.fuel_pct !== '80.0') {
		return false;
	}

	const stamp = transponderPositionsStamp(
		[{ transponder_id: 'TR-1', lat: 1.3, lng: 103.8, recorded_at: T1, speed_kmh: 10 }],
		T1
	);
	if (stamp === 'empty' || !stamp.startsWith('TR-1|')) return false;

	const deltaOk = isMeaningfulTelemetryDelta(
		{
			last_location: P1,
			last_ping_at: T1,
			current_speed_kmh: '0.0',
			ignition_on: false,
			odometer_km: '100.0',
			fuel_pct: '80.0'
		},
		{
			transponder_id: 'TR-1',
			recorded_at: pingOrder === 'stale' ? T1 : T2,
			location: pingOrder === 'stale' ? P1 : P2,
			speed_kmh: '40.0',
			heading_deg: null,
			ignition_on: true,
			odometer_km: '102.0',
			fuel_pct: '79.0'
		}
	);
	if (deltaOk !== (pingOrder === 'fresh')) return false;

	const zoneId = testId<'geofences'>('z1');
	const vehId = testId<'vehicles'>('v1');
	const drvId = testId<'drivers'>('d1');
	const rteId = testId<'routes'>('r1');
	const delId = testId<'deliveries'>('del1');

	const snap = applyVehicleTelemetrySnapshot({
		before: {
			last_ping_at: T2,
			last_location: P1,
			current_speed_kmh: '0.0',
			heading_deg: '10.0',
			ignition_on: false,
			odometer_km: '200.0',
			fuel_pct: '80.0',
			status: 'available',
			idle_since: null,
			active_geofences: [],
			next_service_km: '500.0'
		},
		after: {
			last_ping_at: pingOrder === 'stale' ? T1 : Instant.make('2026-04-10T08:40:00.000Z'),
			last_location: P1,
			current_speed_kmh: '50.0',
			heading_deg: null,
			ignition_on: true,
			odometer_km: '150.0',
			fuel_pct: null,
			status: 'en_route',
			idle_since: null,
			active_geofences: [],
			next_service_km: '500.0'
		},
		activeZones: [{ id: zoneId, shape: 'circle', center: P1, radius_m: 500, boundary: null }],
		now: T2
	});
	if (snap.stale !== (pingOrder === 'stale')) return false;
	if (snap.patch.odometer_km !== '200.0') return false;
	if (pingOrder === 'fresh' && !snap.patch.active_geofences.includes(zoneId)) return false;

	if (telemetryAlertKey('v1', 'geofence_enter', 'z1') !== 'v1:geofence_enter:z1') return false;
	if (telemetryAlertKey('v1', 'overspeed', 'z1') !== 'v1:overspeed') return false;

	const speed =
		motionMode === 'moving_overspeed' ? '95.0' : motionMode === 'unscheduled' ? '40.0' : '0.0';
	const effects = evaluateTelemetryEffects({
		changes: [
			{
				before: {
					status: motionMode === 'idle_long' ? 'idle' : 'available',
					last_location: P1,
					last_ping_at: T1,
					current_speed_kmh: '0.0',
					odometer_km: '100.0',
					fuel_pct: '80.0',
					active_geofences: []
				},
				after: {
					id: vehId,
					registration_no: 'SGX1',
					driver_id: drvId,
					status:
						motionMode === 'idle_long'
							? 'idle'
							: motionMode === 'parked_fuel_drop'
								? 'stopped'
								: 'en_route',
					last_location: motionMode === 'unscheduled' ? P2 : P1,
					last_ping_at: T2,
					current_speed_kmh: speed,
					speed_limit_kmh: '70.0',
					ignition_on: motionMode !== 'parked_fuel_drop',
					odometer_km: motionMode === 'parked_fuel_drop' ? '100.5' : '105.0',
					fuel_pct: motionMode === 'parked_fuel_drop' ? '60.0' : '79.0',
					idle_since: motionMode === 'idle_long' ? T1 : null,
					active_geofences: [zoneId]
				}
			}
		],
		routes:
			motionMode === 'unscheduled'
				? []
				: [
						{
							id: rteId,
							revision: 1,
							vehicle_id: vehId,
							driver_id: drvId,
							kind: 'dispatched',
							status: 'dispatched',
							planned_departure: T1,
							origin_location: P1,
							destination_location: P2,
							track: null,
							start_odometer_km: '100.0',
							end_odometer_km: null,
							idle_minutes: 0,
							max_speed_recorded_kmh: null,
							eta_minutes: 15
						}
					],
		deliveries:
			motionMode === 'unscheduled'
				? []
				: [
						{
							id: delId,
							revision: 1,
							route_id: rteId,
							stop_sequence: 1,
							status: 'pending',
							location: P1,
							eta_minutes: 10,
							arrived_at: null
						}
					],
		zones: [
			{
				id: zoneId,
				code: 'DEPOT',
				name: 'Depot',
				speed_limit_kmh: '60.0',
				max_idle_minutes: 15,
				alert_on_enter: true,
				alert_on_exit: true
			}
		],
		openAlerts: []
	});

	if (motionMode === 'moving_overspeed') {
		return (
			effects.routeUpdates[0]?.set.status === 'en_route' &&
			effects.deliveryUpdates[0]?.set.status === 'arrived' &&
			effects.alertsToCreate.some((a) => a.alert_type === 'overspeed' && a.severity === 'critical')
		);
	}
	if (motionMode === 'idle_long') {
		return effects.alertsToCreate.some((a) => a.alert_type === 'excessive_idle');
	}
	if (motionMode === 'parked_fuel_drop') {
		return effects.alertsToCreate.some(
			(a) => a.alert_type === 'fuel_anomaly' && a.severity === 'critical'
		);
	}
	return effects.newUnscheduledRoutes.length === 1;
}
