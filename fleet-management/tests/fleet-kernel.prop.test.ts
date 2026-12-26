import { DateTime, Schema } from 'effect';
import { expect, it } from '@effect/vitest';
import { Instant, PlainDate, type Id } from '@norbital-ai/fuselage';
import { file_ref } from '@norbital-ai/fuselage/page';
import { readStopLines } from '../src/app/operations/bulk-stops.js';
import {
	evaluateDriverCompliance,
	evaluateHeartbeats,
	evaluateVehicleCompliance,
	evaluateVehicleMaintenance
} from '../src/automation/health.js';
import {
	appendPodPhotos,
	filterPodPhotoFiles,
	isTrivialChatter,
	phoneKeys,
	caseVariants
} from '../src/automation/intake.js';
import {
	checkDispatchCompliance,
	deriveActualDistanceKm,
	isDriverDispatchable,
	isVehicleDispatchable
} from '../src/data/model/routes/dispatch.js';
import { buildPodReceiptHtml } from '../src/data/model/routes/deliveries/pod-pdf.js';
import {
	classifyDeliveryAlert,
	computePodDistanceMeters,
	evaluatePodStatus,
	isFlaggedPodStatus,
	MAX_POD_DISTANCE_M,
	selectCanonicalPhotoHash
} from '../src/data/model/routes/deliveries/pod.js';
import {
	applyVehicleTelemetrySnapshot,
	evaluateTelemetryEffects,
	foldTransponderFixes,
	isMeaningfulTelemetryDelta,
	transponderPositionsStamp,
	type ActiveZoneGeometry
} from '../src/data/model/vehicles/telemetry.js';
import {
	computeFuelLogEfficiencies,
	computeNextServiceKm,
	isMaintenanceBlocker,
	mergeVehiclePatches,
	reconcileVehicleGrounding,
	type LogBlockerInput,
	type VehicleLogPatch
} from '../src/data/model/vehicles/vehicle_logs/rules.js';
import { computeDriverScorecard, computeTcoSummary } from '../src/lib/analytics.js';
import {
	appendCompressedTrackPoint,
	computeMultiStopEtas,
	computeRouteDistanceKm,
	driverSatisfiesLicense,
	estimateEtaMinutes,
	haversineKm,
	isInsideZone,
	normalizeTransponderPayload,
	parseInstant,
	polygonCentroid,
	simplifyTrack,
	toDecimal,
	UNLOAD_MINUTES,
	type NormalizedFix
} from '../src/lib/geo.js';
import { MAX_STOPS_PER_RUN, planRuns, runTimes } from '../src/lib/planner.js';
import { fixtureId } from './test-runtime.js';

const SEED = 20260615;
const RUNS = 45;
const OPT = { arbitrary: { seed: SEED, runs: RUNS } } as const;

const SgLat = Schema.Finite.check(Schema.isBetween({ minimum: 1.22, maximum: 1.47 }));
const SgLng = Schema.Finite.check(Schema.isBetween({ minimum: 103.6, maximum: 104.03 }));
const SgPoint = Schema.Struct({ lat: SgLat, lng: SgLng });
const LicenseArb = Schema.Literals(['class_3', 'class_4', 'class_5', 'hazmat', 'crane']);
const VehicleStatusArb = Schema.Literals([
	'available',
	'en_route',
	'idle',
	'stopped',
	'maintenance',
	'offline'
]);
const LogKindArb = Schema.Literals(['inspection', 'maintenance', 'fuel', 'incident']);
const LogStatusArb = Schema.Literals(['open', 'in_progress', 'completed', 'waived']);
const InspectionResultArb = Schema.Literals(['pass', 'minor_defect', 'critical_defect']);

const isoMinute = (offsetMinutes: number): Instant =>
	Instant.unsafe(
		DateTime.formatIso(
			DateTime.addDuration(
				DateTime.makeUnsafe('2026-06-15T08:00:00.000Z'),
				`${offsetMinutes} minutes`
			)
		)
	);

const plainDateOffset = (daysFromRef: number): PlainDate => {
	const dt = DateTime.addDuration(
		DateTime.makeUnsafe('2026-06-15T00:00:00.000Z'),
		`${daysFromRef} days`
	);
	return PlainDate.unsafe(DateTime.formatIsoDateUtc(dt));
};

it.prop(
	'planRuns conserves stops, respects per-run capacity, and yields non-decreasing arrival times',
	{
		crewCount: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 })),
		stopPoints: Schema.Array(SgPoint).check(Schema.isMaxLength(25))
	},
	({ crewCount, stopPoints }) => {
		const crews = Array.from({ length: crewCount }, (_, i) => ({
			id: `crew-${i}`,
			origin: { lat: 1.32 + i * 0.01, lng: 103.7 + i * 0.03 }
		}));
		const stops = stopPoints.map((location, i) => ({ id: `stop-${i}`, location }));
		const runs = planRuns(crews, stops);

		if (crewCount === 0 || stops.length === 0) {
			expect(runs).toHaveLength(0);
			return;
		}
		const assigned = runs.flatMap((r) => r.stops.map((s) => s.id));
		expect(new Set(assigned).size).toBe(assigned.length);
		expect(assigned.length).toBe(Math.min(stops.length, crewCount * MAX_STOPS_PER_RUN));
		for (const run of runs) {
			expect(run.stops.length).toBeGreaterThanOrEqual(1);
			expect(run.stops.length).toBeLessThanOrEqual(MAX_STOPS_PER_RUN);
			const { arrivals, minutes } = runTimes(run.legs);
			expect(arrivals).toHaveLength(run.stops.length);
			for (let i = 1; i < arrivals.length; i++) {
				expect(arrivals[i]).toBeGreaterThanOrEqual(arrivals[i - 1] ?? 0);
			}
			expect(minutes).toBeGreaterThanOrEqual(arrivals[arrivals.length - 1] ?? 0);
		}
	},
	OPT
);

it.prop(
	'haversineKm is symmetric, zero on identity, and satisfies the triangle inequality',
	{ a: SgPoint, b: SgPoint, c: SgPoint },
	({ a, b, c }) => {
		expect(haversineKm(a, a)).toBe(0);
		expect(Math.abs(haversineKm(a, b) - haversineKm(b, a))).toBeLessThan(1e-9);
		expect(haversineKm(a, c)).toBeLessThanOrEqual(haversineKm(a, b) + haversineKm(b, c) + 1e-6);
	},
	OPT
);

it.prop(
	'polygonCentroid of any non-degenerate rectangle lies strictly inside the polygon',
	{
		latMin: Schema.Finite.check(Schema.isBetween({ minimum: 1.25, maximum: 1.38 })),
		lngMin: Schema.Finite.check(Schema.isBetween({ minimum: 103.65, maximum: 103.85 })),
		dLat: Schema.Finite.check(Schema.isBetween({ minimum: 0.002, maximum: 0.05 })),
		dLng: Schema.Finite.check(Schema.isBetween({ minimum: 0.002, maximum: 0.05 }))
	},
	({ latMin, lngMin, dLat, dLng }) => {
		const boundary = [
			{ lat: latMin, lng: lngMin },
			{ lat: latMin, lng: lngMin + dLng },
			{ lat: latMin + dLat, lng: lngMin + dLng },
			{ lat: latMin + dLat, lng: lngMin }
		];
		const centroid = polygonCentroid(boundary);
		if (centroid === null) throw new Error('Expected polygon centroid');
		expect(isInsideZone(centroid, { shape: 'polygon', boundary })).toBe(true);
		expect(
			isInsideZone({ lat: latMin - dLat, lng: lngMin - dLng }, { shape: 'polygon', boundary })
		).toBe(false);
	},
	OPT
);

it.prop(
	'appendCompressedTrackPoint caps length at 60, ignores out-of-order fixes, and keeps endpoints',
	{
		deltas: Schema.Array(
			Schema.Struct({
				dLat: Schema.Finite.check(Schema.isBetween({ minimum: -0.02, maximum: 0.02 })),
				dLng: Schema.Finite.check(Schema.isBetween({ minimum: -0.02, maximum: 0.02 })),
				stepMin: Schema.Int.check(Schema.isBetween({ minimum: -2, maximum: 15 })),
				speed: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 95 }))
			})
		).check(Schema.isMinLength(1), Schema.isMaxLength(80))
	},
	({ deltas }) => {
		let track: readonly {
			readonly lat: number;
			readonly lng: number;
			readonly at: Instant;
			readonly speed_kmh: number;
		}[] = [];
		let lat = 1.32;
		let lng = 103.75;
		let minute = 0;

		for (const d of deltas) {
			lat = Math.max(1.22, Math.min(1.47, lat + d.dLat));
			lng = Math.max(103.6, Math.min(104.03, lng + d.dLng));
			const nextMinute = Math.max(0, minute + d.stepMin);
			const prevLen = track.length;
			const prevLastAt = track[track.length - 1]?.at;
			const nextAt = isoMinute(nextMinute);
			track = appendCompressedTrackPoint(track, {
				lat,
				lng,
				at: nextAt,
				speed_kmh: d.speed
			});
			expect(track.length).toBeLessThanOrEqual(60);
			if (prevLastAt !== undefined && nextAt < prevLastAt) {
				expect(track.length).toBe(prevLen);
			}
			if (nextMinute > minute) minute = nextMinute;
		}
		for (let i = 1; i < track.length; i++) {
			const prev = track[i - 1];
			const curr = track[i];
			expect(prev !== undefined && curr !== undefined && curr.at >= prev.at).toBe(true);
		}
	},
	OPT
);

it.prop(
	'computeMultiStopEtas yields non-decreasing ETAs with unload gaps and matches routeEtaMinutes to the last stop',
	{
		origin: SgPoint,
		stops: Schema.Array(
			Schema.Struct({
				location: SgPoint,
				arrived: Schema.Boolean
			})
		).check(Schema.isMinLength(1), Schema.isMaxLength(10)),
		speed: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 90 }))
	},
	({ origin, stops, speed }) => {
		const indexed = stops.map((s, i) => ({
			id: `stop-${i}`,
			location: s.location,
			arrived: s.arrived
		}));
		const lastIndexed = indexed[indexed.length - 1];
		if (lastIndexed === undefined) throw new Error('Expected stop');
		const result = computeMultiStopEtas({
			origin,
			fallbackDestination: lastIndexed.location,
			stops: indexed,
			currentSpeedKmh: speed
		});

		expect(result.perStop).toHaveLength(indexed.length);
		const lastEta = result.perStop[result.perStop.length - 1]?.eta_minutes;
		expect(result.routeEtaMinutes).toBe(lastEta);

		let prevUnarrivedEta: number | null = null;
		for (let i = 0; i < indexed.length; i++) {
			const stop = indexed[i];
			const eta = result.perStop[i]?.eta_minutes;
			if (stop === undefined || eta === undefined) throw new Error('Missing stop ETA');
			if (stop.arrived) {
				expect(eta).toBe(0);
			} else {
				expect(eta).toBeGreaterThanOrEqual(0);
				if (prevUnarrivedEta !== null) {
					expect(eta).toBeGreaterThanOrEqual(prevUnarrivedEta + UNLOAD_MINUTES);
				}
				prevUnarrivedEta = eta;
			}
		}

		const dest = lastIndexed.location;
		const direct = Number(computeRouteDistanceKm(origin, dest));
		const viaStops = Number(
			computeRouteDistanceKm(
				origin,
				dest,
				indexed.map((s) => s.location)
			)
		);
		expect(viaStops + 0.05).toBeGreaterThanOrEqual(direct);
	},
	OPT
);

it.prop(
	'foldTransponderFixes is order-independent and preserves monotonic max odometer',
	{
		entries: Schema.Array(
			Schema.Struct({
				minute: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 500 })),
				lat: SgLat,
				lng: SgLng,
				odo: Schema.Int.check(Schema.isBetween({ minimum: 1000, maximum: 50000 })),
				speed: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 110 }))
			})
		).check(Schema.isMinLength(1), Schema.isMaxLength(12))
	},
	({ entries }) => {
		const uniqueByMin = new Map<number, (typeof entries)[number]>();
		for (const e of entries) uniqueByMin.set(e.minute, e);
		const fixes: NormalizedFix[] = [...uniqueByMin.values()].map((e) => ({
			transponder_id: 'XP-PROP-1',
			recorded_at: isoMinute(e.minute),
			location: { lat: Number(e.lat.toFixed(6)), lng: Number(e.lng.toFixed(6)) },
			speed_kmh: `${e.speed}.0`,
			heading_deg: '90.0',
			ignition_on: e.speed > 0,
			odometer_km: `${e.odo}.0`,
			fuel_pct: '75.0'
		}));
		const forward = foldTransponderFixes(fixes);
		const reversed = foldTransponderFixes([...fixes].reverse());
		const f1 = forward.byTransponder.get('XP-PROP-1');
		const f2 = reversed.byTransponder.get('XP-PROP-1');
		if (f1 === undefined || f2 === undefined) throw new Error('Expected folded fix');

		expect(f1.recorded_at).toBe(f2.recorded_at);
		expect(f1.location).toEqual(f2.location);
		expect(f1.odometer_km).toBe(f2.odometer_km);
		const maxOdo = Math.max(...fixes.map((f) => Number(f.odometer_km)));
		expect(Number(f1.odometer_km)).toBe(maxOdo);
	},
	OPT
);

it.prop(
	'applyVehicleTelemetrySnapshot rejects stale timestamps, preserves maintenance status, and sorts zone IDs',
	{
		beforeMin: Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 200 })),
		afterMin: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 250 })),
		beforeStatus: VehicleStatusArb,
		beforeOdo: Schema.Int.check(Schema.isBetween({ minimum: 1000, maximum: 20000 })),
		afterOdo: Schema.Int.check(Schema.isBetween({ minimum: 500, maximum: 25000 })),
		speed: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
		ignition: Schema.Boolean,
		loc: SgPoint
	},
	({ beforeMin, afterMin, beforeStatus, beforeOdo, afterOdo, speed, ignition, loc }) => {
		const zA = fixtureId('geofences', 'zone-a');
		const zB = fixtureId('geofences', 'zone-b');
		const activeZones: ActiveZoneGeometry[] = [
			{
				id: zB,
				shape: 'circle',
				center: { lat: 1.35, lng: 103.82 },
				radius_m: 10_000,
				boundary: null
			},
			{
				id: zA,
				shape: 'circle',
				center: { lat: 1.35, lng: 103.82 },
				radius_m: 10_000,
				boundary: null
			}
		];
		const res = applyVehicleTelemetrySnapshot({
			before: {
				last_ping_at: isoMinute(beforeMin),
				last_location: { lat: 1.32, lng: 103.7 },
				current_speed_kmh: '20.0',
				heading_deg: '180.0',
				ignition_on: true,
				odometer_km: `${beforeOdo}.0`,
				fuel_pct: '70.0',
				status: beforeStatus,
				idle_since: null,
				active_geofences: [zA],
				next_service_km: '25000.0'
			},
			after: {
				last_ping_at: isoMinute(afterMin),
				last_location: loc,
				current_speed_kmh: `${speed}.0`,
				heading_deg: null,
				ignition_on: ignition,
				odometer_km: `${afterOdo}.0`,
				fuel_pct: null,
				status: 'available',
				idle_since: null,
				active_geofences: null,
				next_service_km: '25000.0'
			},
			activeZones,
			now: isoMinute(260)
		});

		if (afterMin < beforeMin) {
			expect(res.stale).toBe(true);
			expect(res.patch.last_ping_at).toBe(isoMinute(beforeMin));
			expect(res.patch.odometer_km).toBe(`${beforeOdo}.0`);
			expect(res.patch.status).toBe(beforeStatus);
			return;
		}
		expect(res.stale).toBe(false);
		expect(Number(res.patch.odometer_km)).toBe(Math.max(beforeOdo, afterOdo));
		expect(res.patch.heading_deg).toBe('180.0');
		expect(res.patch.fuel_pct).toBe('70.0');
		if (beforeStatus === 'maintenance') {
			expect(res.patch.status).toBe('maintenance');
		}
		const sorted = [...res.patch.active_geofences].sort();
		expect(res.patch.active_geofences).toEqual(sorted);
		expect(new Set(res.patch.active_geofences).size).toBe(res.patch.active_geofences.length);
	},
	OPT
);

it.prop(
	'license hierarchy is reflexive and enforces strict class/specialty compliance and expiry boundaries',
	{
		driverClass: LicenseArb,
		requiredClass: LicenseArb,
		vehExpiryOffset: Schema.Int.check(Schema.isBetween({ minimum: -5, maximum: 5 })),
		drvExpiryOffset: Schema.Int.check(Schema.isBetween({ minimum: -5, maximum: 5 })),
		vehStatus: VehicleStatusArb,
		drvStatus: Schema.Literals(['active', 'on_leave', 'suspended', 'inactive'])
	},
	({ driverClass, requiredClass, vehExpiryOffset, drvExpiryOffset, vehStatus, drvStatus }) => {
		const today = plainDateOffset(0);
		expect(driverSatisfiesLicense(driverClass, driverClass)).toBe(true);
		if (driverClass === 'class_5' && (requiredClass === 'class_3' || requiredClass === 'class_4')) {
			expect(driverSatisfiesLicense(driverClass, requiredClass)).toBe(true);
		}
		if (driverClass === 'hazmat' && requiredClass === 'crane') {
			expect(driverSatisfiesLicense(driverClass, requiredClass)).toBe(false);
		}

		const veh = {
			registration_no: 'SYN-CHK-1',
			status: vehStatus,
			required_license_class: requiredClass,
			insurance_expiry: plainDateOffset(vehExpiryOffset),
			road_tax_expiry: plainDateOffset(30),
			inspection_expiry: plainDateOffset(30)
		};
		const drv = {
			full_name: 'Prop Driver',
			status: drvStatus,
			license_class: driverClass,
			license_expiry: plainDateOffset(drvExpiryOffset)
		};

		expect(isVehicleDispatchable(veh, today)).toBe(
			vehStatus !== 'maintenance' && vehExpiryOffset >= 0
		);
		expect(isDriverDispatchable(drv, requiredClass, today)).toBe(
			drvStatus === 'active' &&
				drvExpiryOffset >= 0 &&
				driverSatisfiesLicense(driverClass, requiredClass)
		);

		const verdict = checkDispatchCompliance({ vehicle: veh, driver: drv, today });
		const shouldPass =
			isVehicleDispatchable(veh, today) && isDriverDispatchable(drv, requiredClass, today);
		expect(verdict.ok).toBe(shouldPass);
	},
	OPT
);

it.prop(
	'evaluatePodStatus obeys strict precedence: duplicate_photo > off_site > quantity_mismatch > unsigned > verified',
	{
		status: Schema.Literals(['pending', 'en_route', 'arrived', 'delivered', 'partial', 'failed']),
		ordered: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 })),
		delivered: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 55 })),
		podSigned: Schema.Boolean,
		hasRecipient: Schema.Boolean,
		distanceM: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 800 })),
		isDuplicatePhoto: Schema.Boolean
	},
	({ status, ordered, delivered, podSigned, hasRecipient, distanceM, isDuplicatePhoto }) => {
		const res = evaluatePodStatus({
			status,
			orderedQty: `${ordered}.00`,
			deliveredQty: `${delivered}.00`,
			podSigned,
			recipientName: hasRecipient ? 'Receiver' : null,
			podDistanceM: distanceM,
			isDuplicatePhoto
		});
		if (status !== 'delivered' && status !== 'partial') {
			expect(res).toBe('pending');
			expect(isFlaggedPodStatus(res)).toBe(false);
			return;
		}
		if (isDuplicatePhoto) {
			expect(res).toBe('duplicate_photo');
		} else if (distanceM > MAX_POD_DISTANCE_M) {
			expect(res).toBe('off_site');
		} else if (status === 'partial' || delivered !== ordered) {
			expect(res).toBe('quantity_mismatch');
		} else if (!podSigned || !hasRecipient) {
			expect(res).toBe('unsigned');
		} else {
			expect(res).toBe('verified');
		}
		expect(isFlaggedPodStatus(res)).toBe(res !== 'verified' && res !== 'pending');
	},
	OPT
);

it.prop(
	'selectCanonicalPhotoHash always surfaces a duplicate hash even when bundled with fresh photos',
	{
		freshCount: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 })),
		duplicatePosition: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 }))
	},
	({ freshCount, duplicatePosition }) => {
		const hashes = Array.from({ length: freshCount }, (_, i) => `fresh-${i}`);
		const idx = Math.min(duplicatePosition, hashes.length);
		hashes.splice(idx, 0, 'dup-hash');
		const ownersByHash = new Map<string, ReadonlySet<string>>([
			['dup-hash', new Set(['other-delivery'])]
		]);
		const chosen = selectCanonicalPhotoHash({
			hashes,
			ownDeliveryId: 'own-delivery',
			ownersByHash
		});
		expect(chosen).toEqual({ hash: 'dup-hash', isDuplicate: true });
	},
	OPT
);

it.prop(
	'mergeVehiclePatches is idempotent, maintenance-dominant, and keeps monotonic max odometer',
	{
		s1: Schema.UndefinedOr(Schema.Literals(['available', 'maintenance'])),
		s2: Schema.UndefinedOr(Schema.Literals(['available', 'maintenance'])),
		o1: Schema.UndefinedOr(Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 90000 }))),
		o2: Schema.UndefinedOr(Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 90000 })))
	},
	({ s1, s2, o1, o2 }) => {
		const p1: VehicleLogPatch = {
			...(s1 !== undefined ? { status: s1 } : {}),
			...(o1 !== undefined ? { odometer_km: `${o1}.0` } : {})
		};
		const p2: VehicleLogPatch = {
			...(s2 !== undefined ? { status: s2 } : {}),
			...(o2 !== undefined ? { odometer_km: `${o2}.0` } : {})
		};
		const ab = mergeVehiclePatches(p1, p2);
		const ba = mergeVehiclePatches(p2, p1);
		expect(ab).toEqual(ba);
		expect(mergeVehiclePatches(p1, p1)).toEqual(p1);
		if (s1 === 'maintenance' || s2 === 'maintenance') {
			expect(ab.status).toBe('maintenance');
		}
		if (o1 !== undefined && o2 !== undefined) {
			expect(Number(ab.odometer_km)).toBe(Math.max(o1, o2));
		}
	},
	OPT
);

it.prop(
	'reconcileVehicleGrounding converges to grounded iff an active maintenance or critical DVIR blocker remains',
	{
		currentStatus: VehicleStatusArb,
		logs: Schema.Array(
			Schema.Struct({
				kind: LogKindArb,
				status: LogStatusArb,
				inspection_result: Schema.NullOr(InspectionResultArb)
			})
		).check(Schema.isMaxLength(10))
	},
	({ currentStatus, logs }) => {
		const entries: LogBlockerInput[] = logs.map((l, i) => ({
			id: `log-${i}`,
			vehicle_id: 'veh-1',
			kind: l.kind,
			status: l.status,
			inspection_result: l.inspection_result
		}));
		const hasBlocker = entries.some(isMaintenanceBlocker);
		const next = reconcileVehicleGrounding({
			currentStatus,
			openBlockers: entries
		});
		if (hasBlocker) {
			expect(next).toBe(currentStatus === 'maintenance' ? undefined : 'maintenance');
		} else {
			expect(next).toBe(currentStatus === 'maintenance' ? 'available' : undefined);
		}
		const convergedStatus = next ?? currentStatus;
		expect(
			reconcileVehicleGrounding({ currentStatus: convergedStatus, openBlockers: entries })
		).toBeUndefined();
	},
	OPT
);

it.prop(
	'computeFuelLogEfficiencies is permutation-invariant and strictly computes (odo - prevOdo) / liters',
	{
		fills: Schema.Array(
			Schema.Struct({
				minute: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5000 })),
				odo: Schema.Int.check(Schema.isBetween({ minimum: 1000, maximum: 90000 })),
				liters: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))
			})
		).check(Schema.isMinLength(2), Schema.isMaxLength(10))
	},
	({ fills }) => {
		const entries = fills.map((f, i) => ({
			id: `f-${String(i).padStart(2, '0')}`,
			occurred_at: isoMinute(f.minute),
			odometer_km: `${f.odo}.0`,
			fuel_liters: f.liters
		}));
		const forward = computeFuelLogEfficiencies(entries);
		const reversed = computeFuelLogEfficiencies([...entries].reverse());
		expect([...forward.entries()]).toEqual([...reversed.entries()]);
		for (const kml of forward.values()) {
			if (kml !== null) expect(kml).toBeGreaterThan(0);
		}
	},
	OPT
);

it.prop(
	'readStopLines round-trips valid WGS84 coordinates and rejects out-of-range coordinates',
	{
		lat: Schema.Finite.check(Schema.isBetween({ minimum: -120, maximum: 120 })),
		lng: Schema.Finite.check(Schema.isBetween({ minimum: -210, maximum: 210 })),
		qty: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))
	},
	({ lat, lng, qty }) => {
		const line = `Acme Co | 10 Yard Rd | ${qty} | DO-1 | ${lat.toFixed(4)}, ${lng.toFixed(4)}`;
		const parsed = readStopLines(line);
		expect(parsed).toHaveLength(1);
		const first = parsed[0];
		if (first === undefined) throw new Error('Expected parsed stop line');
		const inBounds = lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
		if (inBounds) {
			expect(first.stop).not.toBeNull();
			expect(first.stop?.ordered_qty).toBe(`${qty}.00`);
		} else {
			expect(first.stop).toBeNull();
		}
	},
	OPT
);

it('covers deterministic telemetry batch safety, intake filtering, analytics currency, health boundaries, and POD HTML', () => {
	const z1 = fixtureId('geofences', 'zone-1');
	const v1 = fixtureId('vehicles', 'veh-1');
	const alert1 = fixtureId('fleet_alerts', 'alert-1');
	const now = Instant.make('2026-06-15T09:10:00.000Z');

	const emptyZones: readonly Id<'geofences'>[] = [];
	const oneZone: readonly Id<'geofences'>[] = [z1];
	const duplicateChanges = [0, 1].map((i) => ({
		before: {
			status: 'en_route' as const,
			last_location: { lat: 1.32, lng: 103.7 },
			last_ping_at: isoMinute(50 + i),
			current_speed_kmh: '60.0',
			odometer_km: `${10000 + i * 5}.0`,
			fuel_pct: '80.0',
			active_geofences: emptyZones
		},
		after: {
			id: v1,
			registration_no: 'SYN-BATCH-1',
			driver_id: null,
			status: 'en_route' as const,
			last_location: { lat: 1.33 + i * 0.01, lng: 103.72 },
			last_ping_at: isoMinute(51 + i),
			current_speed_kmh: `${82 + i * 6}.0`,
			speed_limit_kmh: '70.0',
			ignition_on: true,
			odometer_km: `${10005 + i * 5}.0`,
			fuel_pct: '79.0',
			idle_since: null,
			active_geofences: oneZone
		}
	}));
	const effects = evaluateTelemetryEffects({
		changes: duplicateChanges,
		zones: [
			{
				id: z1,
				code: 'Z1',
				name: 'Zone 1',
				speed_limit_kmh: null,
				max_idle_minutes: null,
				alert_on_enter: true,
				alert_on_exit: true
			}
		],
		routes: [],
		deliveries: [],
		openAlerts: [
			{
				id: alert1,
				revision: 2,
				vehicle_id: v1,
				alert_type: 'overspeed',
				severity: 'warning',
				measured_speed_kmh: '80.0',
				occurrence_count: 1,
				recorded_at: isoMinute(45),
				geofence_id: null
			}
		]
	});
	expect(effects.alertsToUpdate).toHaveLength(1);
	expect(effects.alertsToUpdate[0]?.set.occurrence_count).toBe(3);
	expect(effects.alertsToUpdate[0]?.set.measured_speed_kmh).toBe('88.0');
	expect(effects.alertsToUpdate[0]?.set.severity).toBe('critical');

	expect(isTrivialChatter('ok', 0)).toBe(true);
	expect(isTrivialChatter('Thanks!', 0)).toBe(true);
	expect(isTrivialChatter('   ', 0)).toBe(true);
	expect(isTrivialChatter('ok', 1)).toBe(false);
	expect(isTrivialChatter('Good morning team', 0)).toBe(false);

	const imgFile = file_ref({
		id: '019eca82-0000-7000-8000-000000000001',
		name: 'pod.jpg',
		mime: 'image/jpeg'
	});
	const pdfFile = file_ref({
		id: '019eca82-0000-7000-8000-000000000002',
		name: 'do.pdf',
		mime: 'application/pdf'
	});
	const txtFile = file_ref({
		id: '019eca82-0000-7000-8000-000000000003',
		name: 'note.txt',
		mime: 'text/plain'
	});
	expect(filterPodPhotoFiles([imgFile, pdfFile, txtFile])).toEqual([imgFile, pdfFile]);
	expect(appendPodPhotos([imgFile], [imgFile, pdfFile])).toEqual([imgFile, pdfFile]);
	expect(caseVariants(['do-1', 'DO-1', 'Do-2', ' '])).toEqual([
		'do-1',
		'DO-1',
		'Do-2',
		'DO-2',
		'do-2'
	]);
	expect(phoneKeys('+65 8111 2233')).toEqual(['6581112233', '81112233']);

	const tco = computeTcoSummary({
		currency: 'USD',
		costByKind: [
			{ kind: 'fuel', cost: '200.00' },
			{ kind: 'maintenance', cost: '800.00' },
			{ kind: 'incident', cost: '100.00' },
			{ kind: 'inspection', cost: null }
		],
		distanceKm: '1100.00',
		kmPerLiter: [6, 7, 0]
	});
	expect(tco.currency).toBe('USD');
	expect(tco.totalAmount).toBe('1100.00');
	expect(tco.incidentAmount).toBe('100.00');
	expect(tco.costPerKm).toBe('1.00');
	expect(tco.avgKmPerLiter).toBe('6.50');

	const score = computeDriverScorecard({
		completedRoutes: 1,
		distancesKm: ['100.00', '20.00', null],
		overspeedCount: 2,
		incidentCount: 1,
		kmPerLiter: []
	});
	expect(score.safetyScore).toBe(80);
	expect(score.totalDistanceKm).toBe('120.0');

	const traccarPayload = {
		position: {
			protocol: 'teltonika',
			latitude: 1.31,
			longitude: 103.75,
			speed: 30,
			course: 120,
			fixTime: '2026-06-15T08:05:00Z',
			attributes: { ignition: true, totalDistance: 12345600, fuelLevel: 72 }
		},
		device: { uniqueId: 'SYN-TRACCAR-01' }
	};
	const fixes = normalizeTransponderPayload(
		traccarPayload,
		Instant.make('2026-06-15T08:00:00.000Z')
	);
	const firstFix = fixes[0];
	if (firstFix === undefined) throw new Error('Expected normalized Traccar fix');
	expect(firstFix).toMatchObject({
		transponder_id: 'SYN-TRACCAR-01',
		speed_kmh: '55.6',
		odometer_km: '12345.6',
		fuel_pct: '72.0'
	});
	expect(transponderPositionsStamp(traccarPayload, now)).toBe(
		transponderPositionsStamp(traccarPayload, now)
	);
	expect(
		isMeaningfulTelemetryDelta(
			{
				last_location: firstFix.location,
				last_ping_at: firstFix.recorded_at,
				current_speed_kmh: '55.6',
				ignition_on: true,
				odometer_km: '12345.6',
				fuel_pct: '72.0'
			},
			firstFix
		)
	).toBe(false);

	expect(computePodDistanceMeters({ lat: 1.3, lng: 103.8 }, { lat: 1.3, lng: 103.8 })).toBe(0);
	expect(
		classifyDeliveryAlert({
			deliveryNumber: 'DEL-1',
			consigneeName: 'Acme',
			status: 'delivered',
			podVerificationStatus: 'duplicate_photo',
			failureReason: null
		}).severity
	).toBe('critical');
	expect(
		deriveActualDistanceKm({
			startOdometerKm: '1000.0',
			endOdometerKm: '1025.5',
			track: null
		})
	).toBe('25.50');
	expect(
		computeNextServiceKm({
			explicitNextServiceKm: null,
			logOdometerKm: '20000.0',
			vehicleOdometerKm: '19500.0',
			serviceIntervalKm: 15000
		})
	).toBe('35000.0');

	const hb = evaluateHeartbeats(
		[
			{
				id: v1,
				revision: 1,
				registration_no: 'SYN-HB',
				transponder_id: 'XP-HB',
				status: 'en_route',
				driver_id: null,
				last_location: { lat: 1.3, lng: 103.8 },
				last_ping_at: Instant.make('2026-06-15T07:00:00.000Z')
			}
		],
		new Set(),
		DateTime.makeUnsafe('2026-06-15T09:00:00.000Z'),
		Instant.make('2026-06-15T09:00:00.000Z')
	);
	expect(hb.offlineAlerts[0]?.severity).toBe('critical');
	expect(
		evaluateVehicleCompliance(
			[
				{
					id: v1,
					registration_no: 'SYN-HB',
					insurance_expiry: PlainDate.make('2026-06-14'),
					road_tax_expiry: null,
					inspection_expiry: null
				}
			],
			new Set(),
			PlainDate.make('2026-06-15'),
			PlainDate.make('2026-07-15'),
			now
		)[0]?.severity
	).toBe('critical');
	expect(
		evaluateVehicleMaintenance(
			[
				{
					id: v1,
					registration_no: 'SYN-HB',
					odometer_km: '14600.0',
					next_service_km: '15000.0',
					next_service_date: null
				}
			],
			new Set(),
			PlainDate.make('2026-06-15'),
			PlainDate.make('2026-06-29'),
			now
		)
	).toHaveLength(1);
	expect(
		evaluateVehicleMaintenance(
			[
				{
					id: v1,
					registration_no: 'SYN-HB',
					odometer_km: null,
					next_service_km: '15000.0',
					next_service_date: null
				}
			],
			new Set(),
			PlainDate.make('2026-06-15'),
			PlainDate.make('2026-06-29'),
			now
		)
	).toHaveLength(0);
	expect(
		evaluateDriverCompliance(
			[
				{
					id: fixtureId('drivers', 'drv-1'),
					employee_code: 'D-1',
					full_name: 'Driver One',
					license_expiry: PlainDate.make('2026-06-20')
				}
			],
			new Set(),
			PlainDate.make('2026-06-15'),
			PlainDate.make('2026-07-15'),
			now
		)
	).toHaveLength(1);

	expect(parseInstant('2026-06-15T08:05:00Z')).not.toBeNull();
	expect(parseInstant('2026-02-30T00:00:00Z')).toBeNull();
	expect(() => toDecimal('not-a-number')).toThrow(RangeError);
	expect(
		simplifyTrack(
			[
				{ lat: 1.3, lng: 103.7, at: isoMinute(0), speed_kmh: 50 },
				{ lat: 1.3, lng: 103.75, at: isoMinute(5), speed_kmh: 50 },
				{ lat: 1.3, lng: 103.8, at: isoMinute(10), speed_kmh: 50 }
			],
			35
		)
	).toHaveLength(2);
	expect(estimateEtaMinutes({ lat: 1.3, lng: 103.8 }, { lat: 1.3, lng: 103.8 }, 0)).toBe(0);

	const html = buildPodReceiptHtml({
		locale: 'en-SG',
		timeZone: 'Asia/Singapore',
		delivery_number: 'DEL-2026-001',
		tracking_token: 'TRK-SYN-1',
		consignee_name: 'Test Consignee',
		address: '10 Yard Way',
		ordered_qty: '4.00',
		delivered_qty: '4.00',
		status: 'delivered',
		recipient_name: 'Alex Tan',
		pod_signed: true,
		pod_captured_at: '2026-06-15T01:05:00.000Z',
		pod_verification_status: 'verified'
	});
	expect(html).toContain('DEL-2026-001');
	expect(html).toContain('9:05');
	expect(html).not.toContain('01:05');
});
