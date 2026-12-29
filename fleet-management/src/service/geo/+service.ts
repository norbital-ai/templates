// Pure zero-runtime-dep fleet geometry, geofence, vehicle status, license, track, ETA, and transponder service.
import {
	DECIMAL_ZERO,
	Instant,
	PlainDate,
	addDecimal,
	cmpDecimal,
	formatDecimalFixed,
	formatDecimalPlain,
	parseDecimal,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';

export type GeoPoint = {
	readonly lat: number;
	readonly lng: number;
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

export type LicenseClass = 'class_3' | 'class_4' | 'class_5' | 'hazmat' | 'crane';
export type VehicleStatus =
	'available' | 'en_route' | 'idle' | 'stopped' | 'maintenance' | 'offline';

export type TrackPoint = {
	readonly lat: number;
	readonly lng: number;
	readonly at: Instant;
	readonly speed_kmh: number;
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

export type RemainingStop = {
	readonly id: string;
	readonly location: GeoPoint;
	readonly arrived?: boolean;
};

export const UNLOAD_MINUTES = 10;

const EARTH_RADIUS_KM = 6371.0088;
const KNOTS_TO_KMH = 1.852;
const MAX_TRACK_POINTS = 60;
const SERVICE_LEAD_KM: ScaledDecimal = { value: 500n, scale: 0 };
const ISO_INSTANT_RE =
	/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:?\d{2})$/i;

const LICENSE_RANK: Readonly<Record<'class_3' | 'class_4' | 'class_5', number>> = {
	class_3: 1,
	class_4: 2,
	class_5: 3
};

export const roundCoord = (v: number): number => Math.round(v * 100_000) / 100_000;
const roundTenths = (v: number): number => Math.round(v * 10) / 10;
const toRadians = (deg: number): number => (deg * Math.PI) / 180;

export function toScaledDecimal(value: string | number): ScaledDecimal;
export function toScaledDecimal(
	value: string | number | null | undefined,
	fallback: ScaledDecimal
): ScaledDecimal;
export function toScaledDecimal(
	value: string | number | null | undefined,
	fallback?: ScaledDecimal
): ScaledDecimal {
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
		const parsed = parseDecimal(trimmed);
		if (parsed === undefined) {
			throw new RangeError(`Invalid decimal string: ${JSON.stringify(value)}`);
		}
		return parsed;
	}
	if (!Number.isFinite(value)) {
		throw new RangeError(`Invalid non-finite decimal number: ${String(value)}`);
	}
	const parsed = parseDecimal(String(value));
	if (parsed === undefined) {
		throw new RangeError(`Invalid decimal number: ${String(value)}`);
	}
	return parsed;
}

export function formatScaledDecimal(value: ScaledDecimal, scale: number): string {
	return formatDecimalFixed(value, scale, 'half-even');
}

export function formatDecimal(value: number | string, scale: number): string {
	return formatScaledDecimal(toScaledDecimal(value, DECIMAL_ZERO), scale);
}

function scaledToNumber(value: ScaledDecimal): number {
	return Number(formatDecimalPlain(value));
}

function normalizeIsoInstant(raw: string): string | null {
	const trimmed = raw.trim();
	const match = ISO_INSTANT_RE.exec(trimmed);
	if (match === null) return null;
	const [, y, m, d, hh, mm, ss, frac, tz] = match;
	if (!y || !m || !d || !hh || !mm || !ss || !tz) return null;
	if (PlainDate.parse(`${y}-${m}-${d}`) === undefined) return null;
	const normTz =
		tz.toUpperCase() === 'Z' ? 'Z' : tz.includes(':') ? tz : `${tz.slice(0, 3)}:${tz.slice(3)}`;
	return `${y}-${m}-${d}T${hh}:${mm}:${ss}${frac !== undefined ? `.${frac}` : ''}${normTz}`;
}

/**
 * Parses an ISO instant strictly; rejects unzoned strings and impossible calendar dates
 * (such as 2026-02-30T00:00:00Z that would otherwise roll over). Returns UTC epoch milliseconds.
 */
export function parseInstantMs(raw: string | null | undefined): number | null {
	if (!raw) return null;
	const normalized = normalizeIsoInstant(raw);
	if (normalized === null) return null;
	const canonical = Instant.parse(normalized);
	if (canonical === undefined) return null;
	const ms = Date.parse(canonical);
	return Number.isFinite(ms) ? ms : null;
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
	if (zone.shape === 'polygon') return isInsidePolygon(point, zone.boundary);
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

export function deriveVehicleStatus(
	currentStatus: VehicleStatus,
	speedKmh: number,
	ignitionOn: boolean
): VehicleStatus {
	if (currentStatus === 'maintenance') return 'maintenance';
	if (speedKmh > 3) return 'en_route';
	if (ignitionOn) return 'idle';
	return 'stopped';
}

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

function simplifyTrack(points: readonly TrackPoint[], epsilonM = 35): readonly TrackPoint[] {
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
		const prevMs = parseInstantMs(prev.at);
		const nextMs = parseInstantMs(rounded.at);
		if (prevMs !== null && nextMs !== null && nextMs < prevMs) {
			return current;
		}
		const distM = haversineMeters(prev, rounded);
		const elapsedMs = prevMs !== null && nextMs !== null ? nextMs - prevMs : 0;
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
	const rawSpeed = scaledToNumber(toScaledDecimal(currentSpeedKmh, DECIMAL_ZERO));
	const effectiveSpeed = rawSpeed >= 15 ? Math.min(95, rawSpeed) : Math.max(20, fallbackSpeedKmh);
	return Math.max(1, Math.ceil((roadKm / effectiveSpeed) * 60));
}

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

export function serviceKmDue(
	odometerKm: string | null | undefined,
	nextServiceKm: string | null | undefined
): boolean {
	return (
		nextServiceKm != null &&
		cmpDecimal(
			addDecimal(toScaledDecimal(odometerKm, DECIMAL_ZERO), SERVICE_LEAD_KM),
			toScaledDecimal(nextServiceKm, DECIMAL_ZERO)
		) >= 0
	);
}

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

const readString = (obj: Readonly<Record<string, unknown>>, ...keys: string[]): string | null => {
	for (const k of keys) {
		const v = obj[k];
		if (typeof v === 'string' && v.trim() !== '') return v.trim();
		if (typeof v === 'number' && Number.isFinite(v)) return String(v);
	}
	return null;
};

const readNumber = (obj: Readonly<Record<string, unknown>>, ...keys: string[]): number | null => {
	for (const k of keys) {
		const v = obj[k];
		if (typeof v === 'number' && Number.isFinite(v)) return v;
		if (typeof v === 'string' && v.trim() !== '') {
			const n = Number(v.trim());
			if (Number.isFinite(n)) return n;
		}
	}
	return null;
};

const readBool = (obj: Readonly<Record<string, unknown>>, ...keys: string[]): boolean | null => {
	for (const k of keys) {
		const v = obj[k];
		if (typeof v === 'boolean') return v;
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
		if (Array.isArray(payload)) return payload;
		if (!isRecord(payload)) return [];
		const posObj = isRecord(payload['position']) ? payload['position'] : null;
		if (posObj) {
			const devObj = isRecord(payload['device']) ? payload['device'] : null;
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
			const candidate = payload[key];
			if (Array.isArray(candidate)) return candidate;
		}
		return [payload];
	})();

	const fallbackMs = parseInstantMs(fallbackInstant);
	const safeFallback = fallbackMs !== null ? Instant.fromEpochMillis(fallbackMs) : fallbackInstant;

	const out: NormalizedFix[] = [];
	for (const item of rawList) {
		if (!isRecord(item)) continue;
		const attrs = isRecord(item['attributes']) ? item['attributes'] : null;
		const transponderId = readString(
			item,
			'transponder_id',
			'uniqueId',
			'device_id',
			'deviceId',
			'imei',
			'unit_id',
			'tracker_id'
		);
		const locObj = isRecord(item['location'])
			? item['location']
			: isRecord(item['position'])
				? item['position']
				: isRecord(item['coords'])
					? item['coords']
					: null;
		const lat =
			readNumber(item, 'lat', 'latitude') ??
			(locObj ? readNumber(locObj, 'lat', 'latitude') : null);
		const lng =
			readNumber(item, 'lng', 'lon', 'longitude') ??
			(locObj ? readNumber(locObj, 'lng', 'lon', 'longitude') : null);
		if (!transponderId || lat === null || lng === null) continue;
		if (lat < -90 || lat > 90 || lng < -180 || lng > 180) continue;

		const rawTs = readString(
			item,
			'recorded_at',
			'fixTime',
			'deviceTime',
			'timestamp',
			'fix_time',
			'gps_time',
			'at'
		);
		const parsedMs = rawTs !== null ? parseInstantMs(rawTs) : null;
		if (rawTs !== null && parsedMs === null) continue;
		const recordedAt = parsedMs !== null ? Instant.fromEpochMillis(parsedMs) : safeFallback;

		const isTraccarFormat =
			item['speed_kmh'] == null &&
			item['velocity_kmh'] == null &&
			(item['fixTime'] != null || item['protocol'] != null || item['deviceTime'] != null);
		const rawSpeedVal = Math.max(0, readNumber(item, 'speed_kmh', 'velocity_kmh', 'speed') ?? 0);
		const speedKmh = isTraccarFormat ? rawSpeedVal * KNOTS_TO_KMH : rawSpeedVal;

		const headingRaw = readNumber(item, 'heading_deg', 'heading', 'course', 'bearing');
		const odoKmDirect =
			readNumber(item, 'odometer_km', 'odometer') ??
			(attrs ? readNumber(attrs, 'odometer_km') : null);
		const totalDistMeters = attrs ? readNumber(attrs, 'totalDistance', 'odometer') : null;
		const odoRaw =
			odoKmDirect !== null ? odoKmDirect : totalDistMeters !== null ? totalDistMeters / 1000 : null;
		const fuelRaw =
			readNumber(item, 'fuel_pct', 'fuel_level', 'fuel') ??
			(attrs ? readNumber(attrs, 'fuel', 'fuelLevel', 'fuel_pct') : null);
		const ignition =
			readBool(item, 'ignition_on', 'ignition', 'acc') ??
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
