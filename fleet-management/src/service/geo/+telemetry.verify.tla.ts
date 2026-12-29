// Direct-import formal verification of Fleet Management track compression, ETA, service threshold, and transponder normalization.
import { Instant } from '@norbital-ai/fuselage/pure';
import {
	appendCompressedTrackPoint,
	computeMultiStopEtas,
	computeRouteDistanceKm,
	computeTrackDistanceKm,
	estimateEtaMinutes,
	formatDecimal,
	formatScaledDecimal,
	normalizeTransponderPayload,
	parseInstantMs,
	serviceKmDue,
	toScaledDecimal,
	type TrackPoint
} from './+service.ts';

const T0 = Instant.make('2026-06-01T08:00:00.000Z');
const T1 = Instant.make('2026-06-01T08:15:00.000Z');
const T2 = Instant.make('2026-06-01T08:30:00.000Z');
const P1 = { lat: 1.35, lng: 103.82 } as const;
const P2 = { lat: 1.37, lng: 103.85 } as const;
const P3 = { lat: 1.39, lng: 103.88 } as const;

let odoKm: 9400 | 9500 = 9400;
let trackSteps: 0 | 1 | 2 = 0;
let moving = false;

export function advanceOdometer(nextOdo: 9400 | 9500) {
	if (nextOdo >= odoKm) odoKm = nextOdo;
}

export function stepTrack(isMoving: boolean) {
	moving = isMoving;
	trackSteps = trackSteps === 0 ? 1 : 2;
}

/** Track ordering, distance conservation, multi-stop ETA monotonicity, service thresholds, and transponder parsing hold. */
export function telemetryTrackAndEtaSound() {
	const due = serviceKmDue(String(odoKm), '10000.0');
	if (odoKm >= 9500 && !due) return false;
	if (odoKm < 9500 && due) return false;

	const decVal = toScaledDecimal(odoKm);
	if (formatScaledDecimal(decVal, 1) !== formatDecimal(odoKm, 1)) return false;

	const t0Ms = parseInstantMs(T0);
	const t1Ms = parseInstantMs(T1);
	if (t0Ms === null || t1Ms === null || t1Ms <= t0Ms) return false;
	if (parseInstantMs('2026-02-30T00:00:00Z') !== null) return false;

	let track: readonly TrackPoint[] = appendCompressedTrackPoint([], {
		lat: P1.lat,
		lng: P1.lng,
		at: T0,
		speed_kmh: 40
	});
	if (trackSteps >= 1) {
		track = appendCompressedTrackPoint(track, {
			lat: P2.lat,
			lng: P2.lng,
			at: T1,
			speed_kmh: 45
		});
	}
	if (trackSteps >= 2) {
		track = appendCompressedTrackPoint(track, {
			lat: P3.lat,
			lng: P3.lng,
			at: T2,
			speed_kmh: 50
		});
	}
	const staleLen = appendCompressedTrackPoint(track, {
		lat: P3.lat,
		lng: P3.lng,
		at: T0,
		speed_kmh: 10
	}).length;
	if (trackSteps >= 1 && staleLen !== track.length) return false;

	const trackDist = Number(computeTrackDistanceKm(track));
	if (trackSteps === 0 && trackDist !== 0) return false;
	if (trackSteps >= 1 && trackDist <= 0) return false;
	if (Number(computeRouteDistanceKm(P1, P3, [P2])) <= 0) return false;
	if (estimateEtaMinutes(P1, P2, moving ? 42 : 0) < 1) return false;

	const multi = computeMultiStopEtas({
		origin: P1,
		fallbackDestination: P3,
		stops: [
			{ id: 's1', location: P2 },
			{ id: 's2', location: P3 }
		],
		currentSpeedKmh: moving ? 42 : 0
	});
	const eta0 = multi.perStop[0]?.eta_minutes ?? 0;
	const eta1 = multi.perStop[1]?.eta_minutes ?? 0;
	if (eta0 < 1 || eta1 < eta0 || multi.routeEtaMinutes !== eta1) return false;

	const fixes = normalizeTransponderPayload(
		{
			transponder_id: 'TRK-1',
			lat: P1.lat,
			lng: P1.lng,
			speed_kmh: moving ? 40 : 0,
			odometer_km: odoKm,
			recorded_at: T1
		},
		T0
	);
	return fixes.length === 1 && fixes[0]?.transponder_id === 'TRK-1';
}
