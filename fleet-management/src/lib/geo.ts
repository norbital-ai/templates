import { BigDecimal, DateTime, Option, Schema } from 'effect';
import { Instant, type PlainTime } from '@norbital-ai/fuselage';
import * as Predicate from 'effect/Predicate';
import { isArray } from 'effect/Array';

const PLAIN_TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;

export const PlainTimeSchema = Schema.declare(
	(u: unknown): u is PlainTime => typeof u === 'string' && PLAIN_TIME_RE.test(u),
	{ identifier: 'PlainTime', expected: 'an HH:MM or HH:MM:SS clock time' }
);

export const parsePlainTime = (raw: string | null | undefined): PlainTime | null =>
	raw == null ? null : Option.getOrNull(Schema.decodeUnknownOption(PlainTimeSchema)(raw.trim()));

export type GeoPoint = {
	readonly lat: number;
	readonly lng: number;
};

export type TrackPoint = {
	readonly lat: number;
	readonly lng: number;
	readonly at: Instant;
	readonly speed_kmh: number;
};

export type GeofenceShapeInput =
	| {
			readonly shape: 'circle';
			readonly center: GeoPoint;
			readonly radius_m: number;
	  }
	| {
			readonly shape: 'polygon';
			readonly boundary: readonly GeoPoint[];
	  };

export type NormalizedFix = {
	readonly transponder_id: string;
	readonly recorded_at: Instant;
	readonly location: GeoPoint;
	readonly speed_kmh: string;
	readonly heading_deg: string | null;
	readonly ignition_on: boolean;
	readonly odometer_km: string | null;
	readonly fuel_pct: string | null;
};

export type LicenseClass = 'class_3' | 'class_4' | 'class_5' | 'hazmat' | 'crane';
export type VehicleStatus =
	'available' | 'en_route' | 'idle' | 'stopped' | 'maintenance' | 'offline';

export const UNLOAD_MINUTES = 10;

const EARTH_RADIUS_KM = 6371.0088;
const ZERO_DEC = BigDecimal.fromBigInt(0n);
const MOVING_SPEED_KMH = BigDecimal.fromBigInt(3n);
const KNOTS_TO_KMH = 1.852;
const MAX_TRACK_POINTS = 60;

export const roundCoord = (v: number): number => Math.round(v * 100_000) / 100_000;
const roundTenths = (v: number): number => Math.round(v * 10) / 10;

const toRadians = (deg: number): number => (deg * Math.PI) / 180;

export function toDecimal(value: string | number): BigDecimal.BigDecimal;
export function toDecimal(
	value: string | number | null | undefined,
	fallback: BigDecimal.BigDecimal
): BigDecimal.BigDecimal;
export function toDecimal(
	value: string | number | null | undefined,
	fallback?: BigDecimal.BigDecimal
): BigDecimal.BigDecimal {
	if (value == null) {
		if (fallback !== undefined) return fallback;
		throw new RangeError('Expected decimal value, received null or undefined');
	}
	if (typeof value === 'string') {
		const trimmed = value.trim();
		if (trimmed === '') {
			if (fallback !== undefined) return fallback;
			throw new RangeError('Expected decimal value, received blank string');
		}
		const parsed = BigDecimal.fromString(trimmed);
		if (Option.isNone(parsed)) {
			throw new RangeError(`Invalid decimal string: ${JSON.stringify(value)}`);
		}
		return parsed.value;
	}
	if (!Number.isFinite(value)) {
		throw new RangeError(`Invalid non-finite decimal number: ${String(value)}`);
	}
	const parsed = BigDecimal.fromNumber(value);
	if (Option.isNone(parsed)) {
		throw new RangeError(`Invalid decimal number: ${String(value)}`);
	}
	return parsed.value;
}

export function formatBigDecimal(value: BigDecimal.BigDecimal, scale: number): string {
	const rounded = BigDecimal.scale(BigDecimal.round(value, { scale, mode: 'half-even' }), scale);
	const raw = BigDecimal.format(rounded);
	if (scale <= 0) return raw;
	const dot = raw.indexOf('.');
	if (dot === -1) return `${raw}.${'0'.repeat(scale)}`;
	const frac = raw.slice(dot + 1);
	return frac.length >= scale
		? raw.slice(0, dot + 1 + scale)
		: `${raw}${'0'.repeat(scale - frac.length)}`;
}

export function formatDecimal(value: number | string, scale: number): string {
	return formatBigDecimal(toDecimal(value, ZERO_DEC), scale);
}

/**
 * Parses an ISO instant strictly via Effect DateTime; rejects unzoned strings and impossible
 * calendar dates (such as 2026-02-30T00:00:00Z that would otherwise roll over).
 */
export function parseInstant(raw: string | null | undefined): DateTime.Utc | null {
	if (!raw) return null;
	const trimmed = raw.trim();
	const match =
		/^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})$/i.exec(
			trimmed
		);
	if (!match) return null;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const cal = DateTime.make({ year, month, day });
	if (Option.isNone(cal)) return null;
	const parts = DateTime.toPartsUtc(cal.value);
	if (parts.year !== year || parts.month !== month || parts.day !== day) return null;
	return Option.getOrNull(DateTime.make(trimmed));
}

export function haversineKm(a: GeoPoint, b: GeoPoint): number {
	const dLat = toRadians(b.lat - a.lat);
	const dLng = toRadians(b.lng - a.lng);
	const lat1 = toRadians(a.lat);
	const lat2 = toRadians(b.lat);
	const sinLat = Math.sin(dLat / 2);
	const sinLng = Math.sin(dLng / 2);
	const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
	return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function haversineMeters(a: GeoPoint, b: GeoPoint): number {
	return haversineKm(a, b) * 1000;
}

function isInsideGeofence(point: GeoPoint, center: GeoPoint, radiusM: number): boolean {
	return haversineMeters(point, center) <= radiusM;
}

function isInsidePolygon(point: GeoPoint, polygon: readonly GeoPoint[]): boolean {
	if (polygon.length < 3) return false;
	let inside = false;
	for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
		const pi = polygon[i];
		const pj = polygon[j];
		if (!pi || !pj) continue;
		const intersects =
			pi.lng > point.lng !== pj.lng > point.lng &&
			point.lat < ((pj.lat - pi.lat) * (point.lng - pi.lng)) / (pj.lng - pi.lng) + pi.lat;
		if (intersects) inside = !inside;
	}
	return inside;
}

export function isInsideZone(point: GeoPoint, zone: GeofenceShapeInput): boolean {
	if (zone.shape === 'polygon') {
		return isInsidePolygon(point, zone.boundary);
	}
	return isInsideGeofence(point, zone.center, zone.radius_m);
}

export function polygonCentroid(boundary: readonly GeoPoint[]): GeoPoint | null {
	if (boundary.length === 0) return null;
	let area2 = 0;
	let cx = 0;
	let cy = 0;
	for (let i = 0; i < boundary.length; i++) {
		const a = boundary[i];
		const b = boundary[(i + 1) % boundary.length];
		if (!a || !b) continue;
		const cross = a.lng * b.lat - b.lng * a.lat;
		area2 += cross;
		cx += (a.lng + b.lng) * cross;
		cy += (a.lat + b.lat) * cross;
	}
	if (Math.abs(area2) > 1e-12) {
		const lat = cy / (3 * area2);
		const lng = cx / (3 * area2);
		if (Number.isFinite(lat) && Number.isFinite(lng)) {
			return {
				lat: Math.max(-90, Math.min(90, roundCoord(lat))),
				lng: Math.max(-180, Math.min(180, roundCoord(lng)))
			};
		}
	}
	const sumLat = boundary.reduce((sum, p) => sum + p.lat, 0);
	const sumLng = boundary.reduce((sum, p) => sum + p.lng, 0);
	return {
		lat: roundCoord(sumLat / boundary.length),
		lng: roundCoord(sumLng / boundary.length)
	};
}

export function computeRouteDistanceKm(
	origin: GeoPoint,
	destination: GeoPoint,
	stops?: readonly GeoPoint[] | null
): string {
	const points: GeoPoint[] = [origin];
	if (stops && stops.length > 0) {
		for (const pt of stops) {
			if (Number.isFinite(pt.lat) && Number.isFinite(pt.lng)) {
				points.push({ lat: pt.lat, lng: pt.lng });
			}
		}
		const lastStop = points[points.length - 1];
		if (lastStop && haversineMeters(lastStop, destination) > 50) {
			points.push(destination);
		}
	} else {
		points.push(destination);
	}
	let totalKm = 0;
	for (let i = 1; i < points.length; i++) {
		const prev = points[i - 1];
		const curr = points[i];
		if (prev && curr) totalKm += haversineKm(prev, curr);
	}
	return formatDecimal(totalKm * 1.22, 2);
}

export function computeTrackDistanceKm(track: readonly TrackPoint[] | null | undefined): string {
	if (!track || track.length < 2) return '0.00';
	let totalKm = 0;
	for (let i = 1; i < track.length; i++) {
		const prev = track[i - 1];
		const curr = track[i];
		if (prev && curr) totalKm += haversineKm(prev, curr);
	}
	return formatDecimal(totalKm, 2);
}

function segmentErrorMeters(p: TrackPoint, a: TrackPoint, b: TrackPoint): number {
	const cosLat = Math.cos(toRadians((a.lat + b.lat) / 2));
	const scaleLat = 111_320;
	const scaleLng = 111_320 * cosLat;
	const ax = a.lng * scaleLng;
	const ay = a.lat * scaleLat;
	const bx = b.lng * scaleLng;
	const by = b.lat * scaleLat;
	const px = p.lng * scaleLng;
	const py = p.lat * scaleLat;
	const dx = bx - ax;
	const dy = by - ay;
	const lenSq = dx * dx + dy * dy;
	if (lenSq < 1e-6) return Math.hypot(px - ax, py - ay);
	const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
	return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function simplifyTrack(points: readonly TrackPoint[], epsilonM = 35): readonly TrackPoint[] {
	if (points.length <= 2) return [...points];
	const first = points[0];
	const last = points[points.length - 1];
	if (!first || !last) return [...points];
	let maxDist = -1;
	let splitIdx = 0;
	for (let i = 1; i < points.length - 1; i++) {
		const candidate = points[i];
		if (!candidate) continue;
		const dist = segmentErrorMeters(candidate, first, last);
		if (dist > maxDist) {
			maxDist = dist;
			splitIdx = i;
		}
	}
	if (maxDist > epsilonM && splitIdx > 0) {
		const left = simplifyTrack(points.slice(0, splitIdx + 1), epsilonM);
		const right = simplifyTrack(points.slice(splitIdx), epsilonM);
		return [...left.slice(0, -1), ...right];
	}
	return [first, last];
}

export function appendCompressedTrackPoint(
	existing: readonly TrackPoint[] | null | undefined,
	next: TrackPoint
): readonly TrackPoint[] {
	const rounded: TrackPoint = {
		lat: roundCoord(next.lat),
		lng: roundCoord(next.lng),
		at: next.at,
		speed_kmh: roundTenths(next.speed_kmh)
	};
	const current = existing ? [...existing] : [];
	const prev = current[current.length - 1];
	if (prev) {
		const prevDt = parseInstant(prev.at);
		const nextDt = parseInstant(rounded.at);
		if (prevDt && nextDt && DateTime.isLessThan(nextDt, prevDt)) {
			return current;
		}
		const distM = haversineMeters(prev, rounded);
		const elapsedMs =
			prevDt && nextDt ? DateTime.toEpochMillis(nextDt) - DateTime.toEpochMillis(prevDt) : 0;
		const speedJump = Math.abs(rounded.speed_kmh - prev.speed_kmh) >= 20;
		if (distM < 150 && elapsedMs < 10 * 60_000 && !speedJump) {
			return current;
		}
	}
	const combined = [...current, rounded];
	if (combined.length <= MAX_TRACK_POINTS) return combined;
	const simplified = simplifyTrack(combined, 60);
	return simplified.length <= MAX_TRACK_POINTS
		? simplified
		: simplifyTrack(simplified, 120).slice(-MAX_TRACK_POINTS);
}

export function estimateEtaMinutes(
	current: GeoPoint,
	destination: GeoPoint,
	currentSpeedKmh?: number | string | null,
	fallbackSpeedKmh = 42
): number {
	const straightKm = haversineKm(current, destination);
	if (straightKm < 0.08) return 0;
	const roadKm = straightKm * 1.22;
	const rawSpeed = BigDecimal.toNumberUnsafe(toDecimal(currentSpeedKmh, ZERO_DEC));
	const effectiveSpeed = rawSpeed >= 15 ? Math.min(95, rawSpeed) : Math.max(20, fallbackSpeedKmh);
	return Math.max(1, Math.ceil((roadKm / effectiveSpeed) * 60));
}

export type RemainingStop = {
	readonly id: string;
	readonly location: GeoPoint;
	readonly arrived?: boolean;
};

export function computeMultiStopEtas<S extends RemainingStop>(args: {
	readonly origin: GeoPoint;
	readonly fallbackDestination: GeoPoint;
	readonly stops: readonly S[];
	readonly currentSpeedKmh?: number | string | null | undefined;
	readonly unloadMinutes?: number | undefined;
	readonly legMinutes?: readonly number[] | null | undefined;
}): {
	readonly perStop: readonly { readonly id: S['id']; readonly eta_minutes: number }[];
	readonly routeEtaMinutes: number;
} {
	const unload = args.unloadMinutes ?? UNLOAD_MINUTES;
	if (args.stops.length === 0) {
		const direct =
			args.legMinutes && args.legMinutes.length === 1 && Number.isFinite(args.legMinutes[0])
				? Math.max(0, Math.ceil(args.legMinutes[0] ?? 0))
				: estimateEtaMinutes(args.origin, args.fallbackDestination, args.currentSpeedKmh);
		return { perStop: [], routeEtaMinutes: direct };
	}

	const perStop: { readonly id: S['id']; readonly eta_minutes: number }[] = [];
	let cursor = args.origin;
	let clock = 0;
	let legIndex = 0;
	for (const stop of args.stops) {
		if (stop.arrived === true) {
			perStop.push({ id: stop.id, eta_minutes: 0 });
			cursor = stop.location;
			clock += unload;
			continue;
		}
		const timedLeg = args.legMinutes?.[legIndex];
		legIndex++;
		const drive =
			timedLeg !== undefined && Number.isFinite(timedLeg)
				? Math.max(1, Math.ceil(timedLeg))
				: estimateEtaMinutes(cursor, stop.location, args.currentSpeedKmh);
		const arrival = Math.max(0, Math.round(clock + drive));
		perStop.push({ id: stop.id, eta_minutes: arrival });
		clock = arrival + unload;
		cursor = stop.location;
	}
	const lastEta = perStop[perStop.length - 1]?.eta_minutes ?? 0;
	return { perStop, routeEtaMinutes: lastEta };
}

const SERVICE_LEAD_KM = BigDecimal.fromBigInt(500n);

export function serviceKmDue(
	odometerKm: string | null | undefined,
	nextServiceKm: string | null | undefined
): boolean {
	return (
		nextServiceKm != null &&
		BigDecimal.isGreaterThanOrEqualTo(
			BigDecimal.sum(toDecimal(odometerKm, ZERO_DEC), SERVICE_LEAD_KM),
			toDecimal(nextServiceKm, ZERO_DEC)
		)
	);
}

export function deriveVehicleStatus(
	currentStatus: VehicleStatus,
	speedKmh: BigDecimal.BigDecimal,
	ignitionOn: boolean
): VehicleStatus {
	if (currentStatus === 'maintenance') return 'maintenance';
	if (BigDecimal.isGreaterThan(speedKmh, MOVING_SPEED_KMH)) return 'en_route';
	if (ignitionOn) return 'idle';
	return 'stopped';
}

const LICENSE_RANK: Record<'class_3' | 'class_4' | 'class_5', number> = {
	class_3: 1,
	class_4: 2,
	class_5: 3
};

export function driverSatisfiesLicense(
	driverClass: LicenseClass,
	requiredClass: LicenseClass
): boolean {
	if (driverClass === requiredClass) return true;
	if (requiredClass === 'hazmat' || requiredClass === 'crane') return false;
	if (driverClass === 'hazmat' || driverClass === 'crane') {
		return requiredClass === 'class_3' || requiredClass === 'class_4';
	}
	return LICENSE_RANK[driverClass] >= LICENSE_RANK[requiredClass];
}

const asRecord = (v: unknown): Readonly<Record<string, unknown>> | null =>
	Predicate.isObject(v) && !isArray(v) ? v : null;

const readString = (obj: Readonly<Record<string, unknown>>, ...keys: string[]): string | null => {
	for (const k of keys) {
		const v = obj[k];
		if (Predicate.isString(v) && v.trim() !== '') return v.trim();
		if (Predicate.isNumber(v) && Number.isFinite(v)) return String(v);
	}
	return null;
};

const readNumber = (obj: Readonly<Record<string, unknown>>, ...keys: string[]): number | null => {
	for (const k of keys) {
		const v = obj[k];
		if (Predicate.isNumber(v) && Number.isFinite(v)) return v;
		if (Predicate.isString(v) && v.trim() !== '') {
			const n = Number(v.trim());
			if (Number.isFinite(n)) return n;
		}
	}
	return null;
};

const readBool = (obj: Readonly<Record<string, unknown>>, ...keys: string[]): boolean | null => {
	for (const k of keys) {
		const v = obj[k];
		if (Predicate.isBoolean(v)) return v;
		if (v === 1 || v === '1' || v === 'true') return true;
		if (v === 0 || v === '0' || v === 'false') return false;
	}
	return null;
};

/**
 * Normalizes GPS transponder payloads from BOTH Traccar (`/api/positions`, Traccar webhook
 * `{ position, device }`) and generic gateways (`{ pings | positions | telemetry | data | items }`).
 * Traccar positions report speed in knots (when `protocol` or `fixTime` is present without `speed_kmh`)
 * and odometer in meters under `attributes.totalDistance`.
 */
export function normalizeTransponderPayload(
	payload: unknown,
	fallbackInstant: Instant
): readonly NormalizedFix[] {
	const rawList: unknown[] = (() => {
		if (isArray(payload)) return payload;
		const root = asRecord(payload);
		if (!root) return [];
		const posObj = asRecord(root['position']);
		if (posObj) {
			const devObj = asRecord(root['device']);
			return [
				{
					...posObj,
					...(devObj && posObj['uniqueId'] == null && devObj['uniqueId'] != null
						? { uniqueId: devObj['uniqueId'] }
						: {})
				}
			];
		}
		for (const key of ['pings', 'positions', 'telemetry', 'items', 'data', 'records']) {
			const candidate = root[key];
			if (isArray(candidate)) return candidate;
		}
		return [root];
	})();

	const fallbackDt = parseInstant(fallbackInstant);
	const safeFallback = fallbackDt
		? Instant.unsafe(DateTime.formatIso(fallbackDt))
		: fallbackInstant;

	const out: NormalizedFix[] = [];
	for (const item of rawList) {
		const rec = asRecord(item);
		if (!rec) continue;
		const attrs = asRecord(rec['attributes']);
		const transponderId = readString(
			rec,
			'transponder_id',
			'uniqueId',
			'device_id',
			'deviceId',
			'imei',
			'unit_id',
			'tracker_id'
		);
		const locObj =
			asRecord(rec['location']) ?? asRecord(rec['position']) ?? asRecord(rec['coords']);
		const lat =
			readNumber(rec, 'lat', 'latitude') ?? (locObj ? readNumber(locObj, 'lat', 'latitude') : null);
		const lng =
			readNumber(rec, 'lng', 'lon', 'longitude') ??
			(locObj ? readNumber(locObj, 'lng', 'lon', 'longitude') : null);
		if (!transponderId || lat === null || lng === null) continue;
		if (lat < -90 || lat > 90 || lng < -180 || lng > 180) continue;

		const rawTs = readString(
			rec,
			'recorded_at',
			'fixTime',
			'deviceTime',
			'timestamp',
			'fix_time',
			'gps_time',
			'at'
		);
		const parsedTs = rawTs !== null ? parseInstant(rawTs) : null;
		if (rawTs !== null && parsedTs === null) continue;
		const recordedAt =
			parsedTs !== null ? Instant.unsafe(DateTime.formatIso(parsedTs)) : safeFallback;

		const isTraccarFormat =
			rec['speed_kmh'] == null &&
			rec['velocity_kmh'] == null &&
			(rec['fixTime'] != null || rec['protocol'] != null || rec['deviceTime'] != null);
		const rawSpeedVal = Math.max(0, readNumber(rec, 'speed_kmh', 'velocity_kmh', 'speed') ?? 0);
		const speedKmh = isTraccarFormat ? rawSpeedVal * KNOTS_TO_KMH : rawSpeedVal;

		const headingRaw = readNumber(rec, 'heading_deg', 'heading', 'course', 'bearing');
		const odoKmDirect =
			readNumber(rec, 'odometer_km', 'odometer') ??
			(attrs ? readNumber(attrs, 'odometer_km') : null);
		const totalDistMeters = attrs ? readNumber(attrs, 'totalDistance', 'odometer') : null;
		const odoRaw =
			odoKmDirect !== null ? odoKmDirect : totalDistMeters !== null ? totalDistMeters / 1000 : null;
		const fuelRaw =
			readNumber(rec, 'fuel_pct', 'fuel_level', 'fuel') ??
			(attrs ? readNumber(attrs, 'fuel', 'fuelLevel', 'fuel_pct') : null);
		const ignition =
			readBool(rec, 'ignition_on', 'ignition', 'acc') ??
			(attrs ? readBool(attrs, 'ignition', 'motion') : null) ??
			speedKmh > 1;

		out.push({
			transponder_id: transponderId,
			recorded_at: recordedAt,
			location: { lat: roundCoord(lat), lng: roundCoord(lng) },
			speed_kmh: formatDecimal(speedKmh, 1),
			heading_deg: headingRaw !== null ? formatDecimal(((headingRaw % 360) + 360) % 360, 1) : null,
			ignition_on: ignition,
			odometer_km: odoRaw !== null && odoRaw >= 0 ? formatDecimal(odoRaw, 1) : null,
			fuel_pct: fuelRaw !== null ? formatDecimal(Math.max(0, Math.min(100, fuelRaw)), 1) : null
		});
	}
	return out;
}
