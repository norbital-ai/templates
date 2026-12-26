import type { ImageFacts, Instant, Point, ValueOf } from '@norbital-ai/fuselage';
import * as DateTime from 'effect/DateTime';

export const SITE_LOCATION_TOLERANCE_M = 500;

export const MIN_PHOTO_LONG_EDGE = 640;
export const MIN_PHOTO_SHORT_EDGE = 480;

export function haversineMeters(left: Point, right: Point): number {
	const R = 6371000;
	const toRad = (deg: number) => (deg * Math.PI) / 180;
	const dLat = toRad(right.lat - left.lat);
	const dLng = toRad(right.lng - left.lng);
	const a =
		Math.sin(dLat / 2) ** 2 +
		Math.cos(toRad(left.lat)) * Math.cos(toRad(right.lat)) * Math.sin(dLng / 2) ** 2;
	return Math.round(2 * R * Math.asin(Math.sqrt(Math.min(1, Math.max(0, a)))));
}

export function l2Distance(a: readonly number[], b: readonly number[]): number {
	let sum = 0;
	for (let i = 0; i < a.length && i < b.length; i++) {
		const d = (a[i] ?? 0) - (b[i] ?? 0);
		sum += d * d;
	}
	return Math.sqrt(sum);
}

export type PhotoFlag =
	| 'exact_duplicate'
	| 'visual_duplicate'
	| 'metadata_anomaly'
	| 'edited_metadata'
	| 'low_quality'
	| 'missing_geolocation'
	| 'location_mismatch';

type PhotoSource = ValueOf<{ kind: 'custom'; of: 'photo_source' }>;

/** Meta PDQ near-duplicate threshold as Hamming distance (ThreatExchange <= 31); L2 over 0/1 vectors is sqrt(Hamming). */
export const VISUAL_DUPLICATE_MAX_L2 = Math.sqrt(31);

export const photoSourceKey = (source: PhotoSource, fileId: string): string =>
	source.kind === 'message'
		? `${source.integration}:${source.conversation_id}:${source.message_id}:${source.attachment_id}`
		: `workspace:${fileId}`;

export const hexToBinaryEmbedding = (hex: string): number[] =>
	[...hex].flatMap((digit) =>
		Number.parseInt(digit, 16).toString(2).padStart(4, '0').split('').map(Number)
	);

const FORMAT_MIME: Readonly<Record<string, readonly string[]>> = {
	jpeg: ['image/jpeg'],
	png: ['image/png'],
	heic: ['image/heic', 'image/heif'],
	heif: ['image/heif', 'image/heic']
};

/** A declared type that says nothing about the format (a WhatsApp document) is not an anomaly. */
const UNDECLARED = new Set(['', 'application/octet-stream']);

export function imageFlags(
	facts: ImageFacts,
	declaredMime: string,
	now: Instant,
	site: Point | null
): PhotoFlag[] {
	const flags = new Set<PhotoFlag>();
	const declared = declaredMime.toLowerCase();
	const expected = FORMAT_MIME[facts.format.toLowerCase()] ?? [];
	const takenAt =
		facts.exif.taken_at == null ? Number.NaN : Date.parse(String(facts.exif.taken_at));
	if (
		(!expected.includes(declared) && !UNDECLARED.has(declared)) ||
		takenAt > DateTime.toEpochMillis(DateTime.add(DateTime.makeUnsafe(now), { days: 1 }))
	)
		flags.add('metadata_anomaly');
	if (/photoshop|lightroom|gimp|snapseed|pixelmator/i.test(facts.exif.software ?? ''))
		flags.add('edited_metadata');
	const longEdge = Math.max(facts.width, facts.height);
	const shortEdge = Math.min(facts.width, facts.height);
	if (longEdge < MIN_PHOTO_LONG_EDGE || shortEdge < MIN_PHOTO_SHORT_EDGE) flags.add('low_quality');
	const gps = facts.exif.gps;
	if (gps == null) flags.add('missing_geolocation');
	else if (site != null && haversineMeters(gps, site) > SITE_LOCATION_TOLERANCE_M)
		flags.add('location_mismatch');
	return [...flags];
}
