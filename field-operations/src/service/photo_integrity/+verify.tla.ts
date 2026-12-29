// Direct-import formal verification of photo integrity, duplicate isolation, EXIF flags, and binary embeddings.
import {
	haversineMeters,
	hexToBinaryEmbedding,
	imageFlags,
	l2Distance,
	matchBatchDuplicates,
	photoSignalKernel,
	photoSourceKey
} from './+service.ts';

type JobPair = 'same_job' | 'different_jobs';
type HashMatch = 'same_sha' | 'diff_sha_near' | 'diff_sha_far';
type ExifProbe = 'clean' | 'edited_low_res_far' | 'undeclared_no_gps';

let jobPair: JobPair = 'different_jobs';
let hashMatch: HashMatch = 'same_sha';
let exifProbe: ExifProbe = 'clean';

export function setPhotoCase(jp: JobPair, hm: HashMatch, ep: ExifProbe) {
	jobPair = jp;
	hashMatch = hm;
	exifProbe = ep;
}

/** Duplicate matching isolates same-job reuse and separates exact vs visual duplicates cleanly. */
export function batchDuplicateIsolationAndClassification() {
	const p2Job = jobPair === 'same_job' ? 'job1' : 'job2';
	const p2Sha = hashMatch === 'same_sha' ? 'sha_a' : 'sha_b';
	const p2Emb = hashMatch === 'diff_sha_far' ? [10, 10, 10, 10] : [0, 0, 0, 1];
	const res = matchBatchDuplicates([
		{ id: 'e1', sha256: 'sha_a', job_assignment_id: 'job1', embedding: [0, 0, 0, 0], near: [] },
		{ id: 'e2', sha256: p2Sha, job_assignment_id: p2Job, embedding: p2Emb, near: [] }
	]);
	const r1 = res.get('e1');
	const r2 = res.get('e2');
	if (!r1 || !r2) return false;
	if (jobPair === 'same_job' || hashMatch === 'diff_sha_far') {
		return (
			r1.duplicateFlags.length === 0 &&
			r1.matchedEvidenceIds.length === 0 &&
			r2.duplicateFlags.length === 0
		);
	}
	if (hashMatch === 'same_sha') {
		return (
			r1.duplicateFlags.length === 1 &&
			r1.duplicateFlags[0] === 'exact_duplicate' &&
			r1.matchedEvidenceIds[0] === 'e2' &&
			r2.duplicateFlags[0] === 'exact_duplicate'
		);
	}
	return (
		r1.duplicateFlags.length === 1 &&
		r1.duplicateFlags[0] === 'visual_duplicate' &&
		r1.matchedEvidenceIds[0] === 'e2' &&
		r2.duplicateFlags[0] === 'visual_duplicate'
	);
}

/** EXIF flags, geo distances, L2 metric, source keys, signal weights, and PDQ binary embeddings stay sound. */
export function photoFactsAndMetricsSound() {
	const site = { lat: 1.3521, lng: 103.8198 };
	const far = { lat: 1.37, lng: 103.85 };
	if (
		haversineMeters(site, site) !== 0 ||
		haversineMeters(site, far) !== haversineMeters(far, site)
	)
		return false;
	if (l2Distance([0, 0], [3, 4]) !== 5) return false;

	const bits = hexToBinaryEmbedding('a5');
	if (bits.length !== 8 || bits[0] !== 1 || bits[1] !== 0 || bits[7] !== 1) return false;

	const wsKey = photoSourceKey({ kind: 'workspace_upload' }, 'f1');
	const msgKey = photoSourceKey(
		{
			kind: 'message',
			integration: 'wa',
			conversation_id: 'c1',
			message_id: 'm1',
			attachment_id: 'a1'
		},
		'f1'
	);
	if (wsKey !== 'workspace:f1' || msgKey !== 'wa:c1:m1:a1') return false;

	const flags = imageFlags(
		{
			format: 'jpeg',
			width: exifProbe === 'edited_low_res_far' ? 320 : 1200,
			height: exifProbe === 'edited_low_res_far' ? 240 : 900,
			exif: {
				software: exifProbe === 'edited_low_res_far' ? 'Adobe Photoshop' : null,
				taken_at:
					exifProbe === 'edited_low_res_far' ? '2026-06-05T00:00:00Z' : '2026-06-01T10:00:00Z',
				gps:
					exifProbe === 'undeclared_no_gps' ? null : exifProbe === 'edited_low_res_far' ? far : site
			}
		},
		exifProbe === 'undeclared_no_gps' ? 'application/octet-stream' : 'image/jpeg',
		'2026-06-01T12:00:00Z',
		site
	);
	if (exifProbe === 'clean' && flags.length !== 0) return false;
	if (
		exifProbe === 'edited_low_res_far' &&
		(!flags.includes('metadata_anomaly') ||
			!flags.includes('edited_metadata') ||
			!flags.includes('low_quality') ||
			!flags.includes('location_mismatch'))
	)
		return false;
	if (
		exifProbe === 'undeclared_no_gps' &&
		(flags.includes('metadata_anomaly') || !flags.includes('missing_geolocation'))
	)
		return false;

	return (
		photoSignalKernel({ matched_evidence_ids: [], flags: ['missing_geolocation'] }) === 0 &&
		photoSignalKernel({ matched_evidence_ids: ['e2'], flags: ['exact_duplicate'] }) === 15
	);
}
