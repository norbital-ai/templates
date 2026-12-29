// Pure zero-runtime-dep suspicion review evidence hashing, photo inspection findings, scene filtering,
// backfill tallying, and idempotent settlement decision service.
import type { Instant } from '@norbital-ai/fuselage/pure';
import {
	imageFlags,
	type BatchDuplicateResult,
	type GeoCoord,
	type ImageFactsInput,
	type PhotoFlag
} from '../photo_integrity/+service.js';

const STANDARD_IMAGE_MIME = /^image\/(jpeg|png|webp|gif)$/;

const compareAscii = (left: string, right: string): number =>
	left < right ? -1 : left > right ? 1 : 0;

/** Canonical serialization of what a verdict saw: the assignment snapshot plus sorted photo and message keys. */
export const evidenceSeenPayload = (
	assignment: unknown,
	photos: readonly string[],
	messages: readonly string[]
): string =>
	JSON.stringify([assignment, [...photos].sort(compareAscii), [...messages].sort(compareAscii)]);

export const needsVisualTranscode = (mime: string, bytes: number, maxBytes: number): boolean =>
	!(STANDARD_IMAGE_MIME.test(mime) && bytes <= maxBytes);

export type SceneEmbedOutcome =
	| { readonly ok: true; readonly vector: number[] }
	| { readonly ok: false; readonly reason: string };

export const validateSceneEmbedding = (
	scene: readonly number[] | undefined,
	expectedDimensions: number
): SceneEmbedOutcome =>
	scene?.length === expectedDimensions
		? { ok: true, vector: [...scene] }
		: {
				ok: false,
				reason: `The scene model returned ${scene?.length ?? 0} dimensions; expected ${expectedDimensions}.`
			};

export type InspectionReadEntry<PId extends string = string, JId extends string = string> =
	| {
			readonly kind: 'failed';
			readonly photo: {
				readonly id: PId;
				readonly job: JId | null;
				readonly mime: string;
				readonly site: GeoCoord | null;
			};
			readonly reason: string;
	  }
	| {
			readonly kind: 'read';
			readonly photo: {
				readonly id: PId;
				readonly job: JId | null;
				readonly mime: string;
				readonly site: GeoCoord | null;
			};
			readonly facts: ImageFactsInput & { readonly sha256: string };
			readonly embedding: readonly number[];
	  };

export type InspectionFinding<PId extends string = string, JId extends string = string> = {
	readonly id: PId;
	readonly job: JId | null;
	readonly set:
		| { readonly inspection: 'failed'; readonly inspection_failure_reason: string }
		| {
				readonly inspection: 'inspected';
				readonly sha256: string;
				readonly perceptual_embedding: readonly number[];
				readonly scene_embedding: readonly number[] | null;
				readonly scene_attempts: 1;
				readonly flags: readonly PhotoFlag[];
				readonly matched_evidence_ids: readonly PId[];
		  };
};

export function buildInspectionFindings<PId extends string = string, JId extends string = string>(
	read: readonly InspectionReadEntry<PId, JId>[],
	sceneOf: ReadonlyMap<PId, SceneEmbedOutcome | undefined>,
	duplicates: ReadonlyMap<PId, BatchDuplicateResult<PId>>,
	now: string | Instant
): InspectionFinding<PId, JId>[] {
	return read.map((entry): InspectionFinding<PId, JId> => {
		const { id, job, mime, site } = entry.photo;
		if (entry.kind === 'failed') {
			return { id, job, set: { inspection: 'failed', inspection_failure_reason: entry.reason } };
		}
		const dup = duplicates.get(id);
		const scene = sceneOf.get(id);
		return {
			id,
			job,
			set: {
				inspection: 'inspected',
				sha256: entry.facts.sha256,
				perceptual_embedding: entry.embedding,
				scene_embedding: scene?.ok ? scene.vector : null,
				scene_attempts: 1,
				flags: [
					...new Set([...imageFlags(entry.facts, mime, now, site), ...(dup?.duplicateFlags ?? [])])
				],
				matched_evidence_ids: dup?.matchedEvidenceIds ?? []
			}
		};
	});
}

export function summarizeInspectionWrites<PId extends string = string, JId extends string = string>(
	written: readonly InspectionFinding<PId, JId>[],
	foundCount: number,
	fetchedCount: number,
	limit: number
) {
	const unplaced = written.filter(
		({ set }) => set.inspection === 'inspected' && set.scene_embedding === null
	);
	return {
		inspected: written.filter(({ set }) => set.inspection === 'inspected').length,
		failed: written.filter(({ set }) => set.inspection === 'failed').length,
		failedScenePhotos: new Set(unplaced.map(({ id }) => id)),
		retryingJobs: new Set(unplaced.flatMap(({ job }) => (job === null ? [] : [job]))),
		more: fetchedCount === limit || written.length < foundCount
	};
}

export type BackfillTally<PId extends string = string, JId extends string = string> = {
	readonly filled: number;
	readonly failures: readonly {
		readonly photo_id: PId;
		readonly reason: string;
	}[];
	readonly retryingJobs: readonly JId[];
};

export function accumulateBackfillPage<PId extends string = string, JId extends string = string>(
	acc: BackfillTally<PId, JId>,
	tried: readonly {
		readonly row: { readonly id: PId; readonly job_assignment_id: JId };
		readonly attempts: number;
		readonly outcome: SceneEmbedOutcome;
	}[],
	maxAttempts: number
): BackfillTally<PId, JId> {
	return {
		filled: acc.filled + tried.filter(({ outcome }) => outcome.ok).length,
		failures: [
			...acc.failures,
			...tried.flatMap(({ row, outcome }) =>
				outcome.ok ? [] : [{ photo_id: row.id, reason: outcome.reason }]
			)
		],
		retryingJobs: [
			...acc.retryingJobs,
			...tried.flatMap(({ row, attempts, outcome }) =>
				outcome.ok || attempts >= maxAttempts ? [] : [row.job_assignment_id]
			)
		]
	};
}

export type SceneSearchHit<
	PId extends string = string,
	JId extends string = string,
	F = unknown
> = {
	readonly id: PId;
	readonly $distance: number;
	readonly photo: F;
	readonly sha256: string | null;
	readonly flags: readonly PhotoFlag[];
	readonly job_assignment_id: { readonly id: JId; readonly title: string | null } | null;
};

export function filterSceneHits<
	PId extends string = string,
	JId extends string = string,
	F = unknown
>(probe: PId, near: readonly SceneSearchHit<PId, JId, F>[], assignmentId: JId, maxCosine: number) {
	return near.flatMap((hit) => {
		const owner = hit.job_assignment_id?.id ?? null;
		if (hit.$distance > maxCosine || hit.id === probe || owner === null || owner === assignmentId) {
			return [];
		}
		return [
			{
				probe,
				distance: hit.$distance,
				candidate: {
					id: hit.id,
					photo: hit.photo,
					sha256: hit.sha256,
					flags: hit.flags,
					assignment_title: hit.job_assignment_id?.title ?? null
				}
			}
		];
	});
}

export type ReviewStatus =
	'clear' | 'clear_existing' | 'suspicious' | 'suspicious_open_exists' | 'suspicious_log_exists';

export type PersistedReviewSummary<RId extends string = string, PId extends string = string> = {
	readonly id: RId;
	readonly source_key: string;
	readonly suspicious: boolean;
	readonly evidence_id: PId | null;
	readonly reason: string;
};

export type ExistingFindingSummary<JId extends string = string, RId extends string = string> = {
	readonly job_assignment_id: JId;
	readonly review_id: RId | null;
	readonly status: string;
};

export type RaisedFinding<
	JId extends string = string,
	RId extends string = string,
	PId extends string = string
> = {
	readonly job_assignment_id: JId;
	readonly origin: 'automation';
	readonly review_id: RId;
	readonly evidence_id: PId | null;
	readonly reason: string;
};

export type SettlementPlan<
	JId extends string = string,
	RId extends string = string,
	PId extends string = string
> =
	| { readonly ok: false; readonly error: 'missing_review' }
	| {
			readonly ok: true;
			readonly statuses: ReadonlyMap<JId, ReviewStatus>;
			readonly raised: readonly RaisedFinding<JId, RId, PId>[];
	  };

export function planSettlement<
	JId extends string = string,
	RId extends string = string,
	PId extends string = string
>(input: {
	readonly checkable: readonly {
		readonly job_assignment_id: JId;
		readonly source_key: string;
	}[];
	readonly reviews: readonly PersistedReviewSummary<RId, PId>[];
	readonly existingFindings: readonly ExistingFindingSummary<JId, RId>[];
	readonly alreadyFiledKeys: ReadonlySet<string>;
}): SettlementPlan<JId, RId, PId> {
	const reviewOf = new Map(input.reviews.map((review) => [review.source_key, review]));
	const statuses = new Map<JId, ReviewStatus>();
	const raised: RaisedFinding<JId, RId, PId>[] = [];

	for (const item of input.checkable) {
		const job = item.job_assignment_id;
		const review = reviewOf.get(item.source_key);
		if (review === undefined) return { ok: false, error: 'missing_review' };
		const standing = input.existingFindings.filter((finding) => finding.job_assignment_id === job);
		if (!review.suspicious) {
			statuses.set(job, input.alreadyFiledKeys.has(item.source_key) ? 'clear_existing' : 'clear');
		} else if (standing.some((finding) => finding.review_id === review.id)) {
			statuses.set(job, 'suspicious_log_exists');
		} else if (standing.some((finding) => finding.status === 'open')) {
			statuses.set(job, 'suspicious_open_exists');
		} else {
			statuses.set(job, 'suspicious');
			raised.push({
				job_assignment_id: job,
				origin: 'automation',
				review_id: review.id,
				evidence_id: review.evidence_id,
				reason: review.reason
			});
		}
	}

	return { ok: true, statuses, raised };
}
