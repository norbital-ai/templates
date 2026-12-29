// Direct-import formal verification of Field Operations `src/service/suspicion_review/+service.ts`.
// Proves idempotent settlement (no duplicate suspicious activity logs while open or already logged,
// clear verdicts never raise logs), bounded scene backfill retries, strict cross-assignment scene hit
// filtering, order-independent evidence hashing, visual transcode thresholds, and inspection findings.
import {
	accumulateBackfillPage,
	buildInspectionFindings,
	evidenceSeenPayload,
	filterSceneHits,
	needsVisualTranscode,
	planSettlement,
	summarizeInspectionWrites,
	validateSceneEmbedding,
	type BackfillTally
} from './+service.js';

type StandingLog = 'none' | 'open' | 'resolved_other' | 'logged_same_review';
type SceneState = 'ok' | 'bad_dim';

let suspicious = false;
let alreadyFiled = false;
let standingLog: StandingLog = 'none';
let sceneState: SceneState = 'ok';
let attempts: 1 | 2 | 3 = 1;

export function setSettlementCase(susp: boolean, filed: boolean, standing: StandingLog) {
	suspicious = susp;
	alreadyFiled = filed;
	standingLog = standing;
}

export function setSceneCase(scene: SceneState, att: 1 | 2 | 3) {
	sceneState = scene;
	attempts = att;
}

/** Settlement idempotency, backfill cap, scene hit isolation, and inspection findings hold. */
export function suspicionReviewContractsHold() {
	// 1. Evidence payload permutation invariance
	const p1 = evidenceSeenPayload({ id: 'j1' }, ['p2', 'p1'], ['m2', 'm1']);
	const p2 = evidenceSeenPayload({ id: 'j1' }, ['p1', 'p2'], ['m1', 'm2']);
	if (p1 !== p2) return false;

	// 2. Visual transcode boundary
	if (needsVisualTranscode('image/jpeg', 1000, 1000)) return false;
	if (!needsVisualTranscode('image/jpeg', 1001, 1000)) return false;
	if (!needsVisualTranscode('image/heic', 500, 1000)) return false;

	// 3. Scene embedding dimension validation
	const outcome = validateSceneEmbedding(sceneState === 'ok' ? [0.1, 0.2, 0.3, 0.4] : [0.1], 4);
	if (sceneState === 'ok' && !outcome.ok) return false;
	if (sceneState === 'bad_dim' && outcome.ok) return false;

	// 4. Inspection findings & summary
	const findings = buildInspectionFindings(
		[
			{
				kind: 'read',
				photo: { id: 'p1', job: 'j1', mime: 'image/jpeg', site: { lat: 1.3, lng: 103.8 } },
				facts: {
					sha256: 'abc',
					format: 'jpeg',
					width: 1000,
					height: 800,
					exif: { gps: { lat: 1.3, lng: 103.8 } }
				},
				embedding: [1, 0]
			},
			{
				kind: 'failed',
				photo: { id: 'p2', job: 'j1', mime: 'image/jpeg', site: null },
				reason: 'corrupt'
			}
		],
		new Map([['p1', outcome]]),
		new Map([['p1', { duplicateFlags: ['exact_duplicate'], matchedEvidenceIds: ['p9'] }]]),
		'2026-04-10T00:00:00.000Z'
	);
	const summary = summarizeInspectionWrites(findings, 2, 2, 50);
	if (summary.inspected !== 1 || summary.failed !== 1) return false;
	if (
		sceneState === 'bad_dim' &&
		(!summary.failedScenePhotos.has('p1') || !summary.retryingJobs.has('j1'))
	) {
		return false;
	}
	if (sceneState === 'ok' && summary.failedScenePhotos.size !== 0) return false;

	// 5. Backfill cap: never retries once attempts reach maxAttempts (3) or outcome succeeded
	const baseAcc: BackfillTally<string, string> = { filled: 0, failures: [], retryingJobs: [] };
	const nextAcc = accumulateBackfillPage(
		baseAcc,
		[{ row: { id: 'p1', job_assignment_id: 'j1' }, attempts, outcome }],
		3
	);
	if (outcome.ok && (nextAcc.filled !== 1 || nextAcc.retryingJobs.length !== 0)) return false;
	if (!outcome.ok && attempts >= 3 && nextAcc.retryingJobs.length !== 0) return false;
	if (!outcome.ok && attempts < 3 && nextAcc.retryingJobs.length !== 1) return false;

	// 6. Scene hit isolation: rejects self, same assignment, and distance > maxCosine
	const filtered = filterSceneHits(
		'p1',
		[
			{
				id: 'p1',
				$distance: 0.01,
				photo: 'f1',
				sha256: 's1',
				flags: [],
				job_assignment_id: { id: 'j2', title: 'Other' }
			},
			{
				id: 'p2',
				$distance: 0.05,
				photo: 'f2',
				sha256: 's2',
				flags: [],
				job_assignment_id: { id: 'j1', title: 'Same' }
			},
			{
				id: 'p3',
				$distance: 0.5,
				photo: 'f3',
				sha256: 's3',
				flags: [],
				job_assignment_id: { id: 'j2', title: 'Far' }
			},
			{
				id: 'p4',
				$distance: 0.2,
				photo: 'f4',
				sha256: 's4',
				flags: [],
				job_assignment_id: { id: 'j2', title: 'Match' }
			}
		],
		'j1',
		0.35
	);
	if (filtered.length !== 1 || filtered[0]?.candidate.id !== 'p4') return false;

	// 7. Settlement idempotency & safety
	const existingFindings =
		standingLog === 'none'
			? []
			: standingLog === 'open'
				? [{ job_assignment_id: 'j1', review_id: 'r0', status: 'open' }]
				: standingLog === 'resolved_other'
					? [{ job_assignment_id: 'j1', review_id: 'r0', status: 'resolved' }]
					: [{ job_assignment_id: 'j1', review_id: 'r1', status: 'resolved' }];

	const plan = planSettlement({
		checkable: [{ job_assignment_id: 'j1', source_key: 'k1' }],
		reviews: [{ id: 'r1', source_key: 'k1', suspicious, evidence_id: 'p1', reason: 'checked' }],
		existingFindings,
		alreadyFiledKeys: alreadyFiled ? new Set(['k1']) : new Set()
	});
	if (!plan.ok) return false;

	const status = plan.statuses.get('j1');
	if (!suspicious) {
		if (plan.raised.length !== 0) return false;
		if (status !== (alreadyFiled ? 'clear_existing' : 'clear')) return false;
	} else if (standingLog === 'logged_same_review') {
		if (plan.raised.length !== 0 || status !== 'suspicious_log_exists') return false;
	} else if (standingLog === 'open') {
		if (plan.raised.length !== 0 || status !== 'suspicious_open_exists') return false;
	} else {
		if (plan.raised.length !== 1 || status !== 'suspicious') return false;
	}
	return true;
}
