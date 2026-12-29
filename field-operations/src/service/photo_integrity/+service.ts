// Pure zero-runtime-dep photo integrity, EXIF flag evaluation, signal weighting, and cross-assignment duplicate service.
import type { Instant } from '@norbital-ai/fuselage';

export const SITE_LOCATION_TOLERANCE_M = 500;
export const MIN_PHOTO_LONG_EDGE = 640;
export const MIN_PHOTO_SHORT_EDGE = 480;

export type GeoCoord = { readonly lat: number; readonly lng: number };

const compareAscii = (left: string, right: string): number =>
	left < right ? -1 : left > right ? 1 : 0;

export function haversineMeters(left: GeoCoord, right: GeoCoord): number {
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

/** Meta PDQ near-duplicate threshold as Hamming distance (ThreatExchange <= 31); L2 over 0/1 vectors is sqrt(Hamming). */
export const VISUAL_DUPLICATE_MAX_L2 = Math.sqrt(31);

export const PHOTO_FLAGS: readonly PhotoFlag[] = [
	'exact_duplicate',
	'visual_duplicate',
	'metadata_anomaly',
	'edited_metadata',
	'low_quality',
	'missing_geolocation',
	'location_mismatch'
];

export const SIGNAL_WEIGHT: Readonly<Record<PhotoFlag, number>> = {
	exact_duplicate: 7,
	visual_duplicate: 6,
	location_mismatch: 5,
	edited_metadata: 4,
	metadata_anomaly: 3,
	low_quality: 2,
	missing_geolocation: 0
};

function isPhotoFlag(flag: string): flag is PhotoFlag {
	for (const allowed of PHOTO_FLAGS) if (allowed === flag) return true;
	return false;
}

export const photoSignalKernel = (photo: {
	readonly matched_evidence_ids: readonly string[];
	readonly flags: readonly string[];
}): number =>
	photo.matched_evidence_ids.length * 8 +
	photo.flags.reduce((total, flag) => total + (isPhotoFlag(flag) ? SIGNAL_WEIGHT[flag] : 0), 0);

export type BatchDuplicateCandidate<I extends string = string, J extends string = string> = {
	readonly id: I;
	readonly sha256: string;
	readonly job_assignment_id: J | null;
	readonly distance?: number;
};

export type BatchDuplicateItem<I extends string = string, J extends string = string> = {
	readonly id: I;
	readonly sha256: string;
	readonly job_assignment_id: J | null;
	readonly embedding: readonly number[];
	readonly near: readonly BatchDuplicateCandidate<I, J>[];
};

export type BatchDuplicateResult<I extends string = string> = {
	readonly duplicateFlags: readonly ('exact_duplicate' | 'visual_duplicate')[];
	readonly matchedEvidenceIds: readonly I[];
};

export function matchBatchDuplicates<I extends string = string, J extends string = string>(
	items: readonly BatchDuplicateItem<I, J>[]
): Map<I, BatchDuplicateResult<I>> {
	const results = new Map<I, BatchDuplicateResult<I>>();
	for (const item of items) {
		const foreign: { readonly id: I; readonly sha256: string }[] = [];
		const seen = new Set<I>();
		const pushForeign = (candidate: {
			readonly id: I;
			readonly sha256: string;
			readonly job_assignment_id: J | null;
		}) => {
			if (candidate.id === item.id) return;
			if (candidate.job_assignment_id === item.job_assignment_id) return;
			if (seen.has(candidate.id)) return;
			seen.add(candidate.id);
			foreign.push({ id: candidate.id, sha256: candidate.sha256 });
		};
		for (const hit of item.near) {
			if ((hit.distance ?? 0) <= VISUAL_DUPLICATE_MAX_L2) pushForeign(hit);
		}
		for (const peer of items) {
			if (peer.id === item.id) continue;
			if (
				peer.sha256 === item.sha256 ||
				l2Distance(peer.embedding, item.embedding) <= VISUAL_DUPLICATE_MAX_L2
			)
				pushForeign(peer);
		}
		const duplicateFlags: ('exact_duplicate' | 'visual_duplicate')[] = [];
		if (foreign.some((hit) => hit.sha256 === item.sha256)) duplicateFlags.push('exact_duplicate');
		if (foreign.some((hit) => hit.sha256 !== item.sha256)) duplicateFlags.push('visual_duplicate');
		const matchedEvidenceIds = foreign.map((hit) => hit.id).sort(compareAscii);
		results.set(item.id, { duplicateFlags, matchedEvidenceIds });
	}
	return results;
}

export type PhotoSourceInput =
	| { readonly kind: 'workspace_upload' }
	| {
			readonly kind: 'message';
			readonly integration: string;
			readonly conversation_id: string;
			readonly message_id: string;
			readonly attachment_id: string;
	  };

export const photoSourceKey = (source: PhotoSourceInput, fileId: string): string =>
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
const DAY_MS = 86_400_000;

export type ImageFactsInput = {
	readonly format: string;
	readonly width: number;
	readonly height: number;
	readonly exif: {
		readonly taken_at?: string | Instant | null;
		readonly software?: string | null;
		readonly gps?: GeoCoord | null;
	};
};

export function imageFlags(
	facts: ImageFactsInput,
	declaredMime: string,
	now: string | Instant,
	site: GeoCoord | null
): PhotoFlag[] {
	const flags = new Set<PhotoFlag>();
	const declared = declaredMime.toLowerCase();
	const expected = FORMAT_MIME[facts.format.toLowerCase()] ?? [];
	const takenAt =
		facts.exif.taken_at == null ? Number.NaN : Date.parse(String(facts.exif.taken_at));
	const nowMs = Date.parse(String(now));
	if ((!expected.includes(declared) && !UNDECLARED.has(declared)) || takenAt > nowMs + DAY_MS)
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
