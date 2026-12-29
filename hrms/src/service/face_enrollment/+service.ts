/**
 * Face enrollment: biometric vector math, curated multi-template bank selection, per-frame guided capture,
 * and the forward-only enrollment flow state machine.
 *
 * Capture: three steady frontal frames lock the anchor, then the head turns once around the ring through
 * `RING_SECTORS` wide sectors, clockwise from straight up, one shot each and strictly in order: only the next
 * sector can fill, so the ring only grows. A frame that fails a gate (quality, speed, liveness, identity)
 * captures nothing and names what to fix.
 *
 * Flow: one union from loading the model to done or failed. `advanceEnrollment` never returns to an earlier
 * step; only `restart`, from done or failed, begins a new capture.
 */
import type { FileRef, WriteInput } from '@norbital-ai/fuselage';

/** InsightFace buffalo_l ArcFace ResNet-50 (w600k_r50, 512-d L2-normalized), pinned immutable commit. */
export const ARCFACE_MODEL_ID = 'arcface-w600k-r50-v1';
export const ARCFACE_EMBEDDING_DIM = 512;

export type QualityFailureReason =
	| 'no_face'
	| 'multiple_faces'
	| 'low_confidence'
	| 'too_far'
	| 'too_close'
	| 'off_center'
	| 'tilted_head'
	| 'blurry'
	| 'too_dark'
	| 'too_bright'
	| 'uneven_lighting'
	| 'eyes_occluded'
	| 'flat_surface';

type Point2D = readonly [number, number];
export type Point3D = readonly [number, number, number?];
export type FivePoints = readonly [Point2D, Point2D, Point2D, Point2D, Point2D];

/** Standard InsightFace / ArcFace 112x112 reference coordinates: L-eye, R-eye, nose, L-mouth, R-mouth. */
export const ARCFACE_DST_112: FivePoints = [
	[38.2946, 51.6963],
	[73.5318, 51.5014],
	[56.0252, 71.7366],
	[41.5493, 92.3655],
	[70.7299, 92.2041]
];

/** 2D similarity transform mapping source (x, y) -> target (a*x - b*y + tx, b*x + a*y + ty). */
export type SimilarityTransform = Readonly<{
	a: number;
	b: number;
	tx: number;
	ty: number;
	scale: number;
}>;

/**
 * Closed-form 2D Umeyama similarity transform (rotation + uniform scale + translation, zero shear).
 * Minimizes sum ||T(src_i) - dst_i||^2 over the 5 canonical facial landmarks.
 */
export const estimateSimilarityTransform = (
	src: FivePoints,
	dst: FivePoints = ARCFACE_DST_112
): SimilarityTransform | null => {
	const n = 5;
	let sx = 0,
		sy = 0,
		dx = 0,
		dy = 0;
	for (let i = 0; i < n; i += 1) {
		const s = src[i];
		const d = dst[i];
		if (s === undefined || d === undefined) return null;
		sx += s[0];
		sy += s[1];
		dx += d[0];
		dy += d[1];
	}
	sx /= n;
	sy /= n;
	dx /= n;
	dy /= n;

	let varSrc = 0;
	let c1 = 0;
	let c2 = 0;
	for (let i = 0; i < n; i += 1) {
		const s = src[i];
		const d = dst[i];
		if (s === undefined || d === undefined) return null;
		const ux = s[0] - sx;
		const uy = s[1] - sy;
		const vx = d[0] - dx;
		const vy = d[1] - dy;
		varSrc += ux * ux + uy * uy;
		c1 += ux * vx + uy * vy;
		c2 += ux * vy - uy * vx;
	}
	if (!Number.isFinite(varSrc) || varSrc < 1e-6) return null;
	const a = c1 / varSrc;
	const b = c2 / varSrc;
	const tx = dx - (a * sx - b * sy);
	const ty = dy - (b * sx + a * sy);
	const scale = Math.hypot(a, b);
	if (!Number.isFinite(scale) || scale < 1e-6) return null;
	return { a, b, tx, ty, scale };
};

/** MiniFASNet real-class probability thresholds (high confidence vs borderline micro-motion check). */
export const KIOSK_LIVE_MIN = 0.8;
export const KIOSK_LIVE_BORDERLINE_MIN = 0.62;

/** Minimum similarity between an enrollment rotation shot and the frontal anchor (prevents person swap). */
export const ENROLL_COHERENCE_MIN_SIMILARITY = 0.44;

export type FaceTemplateVector = Readonly<{
	tag: string;
	embedding: readonly number[];
	quality: number;
}>;

export type FaceTemplateBank = Readonly<{
	model: string;
	vectors: readonly FaceTemplateVector[];
}>;

/** Unit-length L2 normalization; returns empty array if unusable. */
export const l2Normalize = (vector: readonly number[]): number[] => {
	let sumSq = 0;
	for (const value of vector) {
		if (!Number.isFinite(value)) return [];
		sumSq += value * value;
	}
	const norm = Math.sqrt(sumSq);
	if (!Number.isFinite(norm) || norm <= 1e-12) return [];
	return vector.map((value) => value / norm);
};

/** Cosine similarity in [-1, 1]; NaN when vectors are empty or mismatched. */
export const cosineSimilarity = (left: readonly number[], right: readonly number[]): number => {
	if (left.length === 0 || left.length !== right.length) return Number.NaN;
	let dot = 0;
	let leftNorm = 0;
	let rightNorm = 0;
	for (let i = 0; i < left.length; i += 1) {
		const a = left[i];
		const b = right[i];
		if (a === undefined || b === undefined) return Number.NaN;
		dot += a * b;
		leftNorm += a * a;
		rightNorm += b * b;
	}
	const denom = Math.sqrt(leftNorm * rightNorm);
	return Number.isFinite(denom) && denom > 1e-12 ? dot / denom : Number.NaN;
};

/** Quality-weighted mean embedding, L2-normalized (favors sharpest, best-lit frames). */
export const weightedMeanEmbedding = (
	items: ReadonlyArray<Readonly<{ embedding: readonly number[]; quality: number }>>
): number[] => {
	const dim = items[0]?.embedding.length ?? 0;
	if (dim === 0) return [];
	const acc = new Array<number>(dim).fill(0);
	let totalWeight = 0;
	for (const item of items) {
		if (item.embedding.length !== dim) continue;
		const w = Math.max(0.05, Number.isFinite(item.quality) ? item.quality : 0.5);
		totalWeight += w;
		for (let i = 0; i < dim; i += 1) acc[i] = (acc[i] ?? 0) + (item.embedding[i] ?? 0) * w;
	}
	if (totalWeight <= 0) return [];
	return l2Normalize(acc.map((v) => v / totalWeight));
};

/**
 * Curates a compact multi-template prototype bank (up to 6 vectors) from circular enrollment shots:
 * - Always includes the quality-weighted frontal anchor (`frontal`).
 * - Adds up to 5 maximally diverse / high-quality directional prototypes from the 360° sweep
 *   (greedy farthest-point selection in embedding space weighted by frame quality).
 */
export const buildFaceTemplateBank = (input: {
	readonly frontalShots: ReadonlyArray<Readonly<{ embedding: readonly number[]; quality: number }>>;
	readonly sweepShots: ReadonlyArray<
		Readonly<{ tag: string; embedding: readonly number[]; quality: number }>
	>;
	readonly model?: string;
}): FaceTemplateBank => {
	const model = input.model ?? ARCFACE_MODEL_ID;
	const primary = weightedMeanEmbedding(input.frontalShots);
	const frontalQuality =
		input.frontalShots.length > 0 ? Math.max(...input.frontalShots.map((s) => s.quality)) : 0;
	const selected: FaceTemplateVector[] =
		primary.length === ARCFACE_EMBEDDING_DIM
			? [{ tag: 'frontal', embedding: primary, quality: Math.round(frontalQuality * 1000) / 1000 }]
			: [];

	const pickDiverse = (
		pool: ReadonlyArray<Readonly<{ tag: string; embedding: readonly number[]; quality: number }>>,
		limit: number
	) => {
		const remaining = pool
			.map((item) => ({
				tag: item.tag,
				embedding: l2Normalize(item.embedding),
				quality: Math.round(item.quality * 1000) / 1000
			}))
			.filter((item) => item.embedding.length === ARCFACE_EMBEDDING_DIM);

		for (let step = 0; step < limit && remaining.length > 0; step += 1) {
			let bestIdx = -1;
			let bestScore = -Infinity;
			for (let i = 0; i < remaining.length; i += 1) {
				const candidate = remaining[i];
				if (candidate === undefined) continue;
				const maxSim =
					selected.length === 0
						? 0
						: Math.max(...selected.map((s) => cosineSimilarity(candidate.embedding, s.embedding)));
				// Balance new angle/appearance diversity (1 - maxSim) with frame sharpness/quality.
				const score = (1 - maxSim) * 0.65 + candidate.quality * 0.35;
				if (score > bestScore) {
					bestScore = score;
					bestIdx = i;
				}
			}
			if (bestIdx < 0) break;
			const [picked] = remaining.splice(bestIdx, 1);
			if (picked !== undefined) selected.push(picked);
		}
	};

	pickDiverse(input.sweepShots, 5);

	return { model, vectors: selected };
};

export const FRONTAL_SHOTS = 3;
export const RING_SECTORS = 8;
/** The angle one sector spans on the ring. */
export const SECTOR_DEG = 360 / RING_SECTORS;
/** How far from the next sector's centre the head may point and still fill it: wider than half a sector. */
const SECTOR_TOLERANCE_DEG = 35;
const FRONTAL_MAX_DEG = 10;
const TURN_MIN_DEG = 8;
const TURN_MAX_DEG = 40;
const MIN_SHOT_INTERVAL_MS = 220;
const MAX_TURN_SPEED_DEG_PER_SEC = 90;
/** The profile photo keeps the face and this much room around it. */
const PHOTO_MARGIN = 1.9;

const RAD_TO_DEG = 180 / Math.PI;
/** Human's pitch grows downward; the person frame here grows upward. Its yaw already grows to the person's right. */
const HUMAN_PITCH_UP_SIGN = -1;

/** Guidance: the next instruction rather than a fault. */
const GUIDANCE = ['look_straight', 'turn_more', 'turn_less', 'follow_marker'] as const;

export type CaptureHint =
	| QualityFailureReason
	| 'too_fast'
	| 'live_face_required'
	| 'person_changed'
	| (typeof GUIDANCE)[number];

/** A hint that names a fault to fix, not the next instruction. */
export const isWarningHint = (hint: CaptureHint | null): boolean =>
	hint !== null && !GUIDANCE.some((guide) => guide === hint);

export type CapturedShot = Readonly<{
	tag: string;
	embedding: readonly number[];
	quality: number;
	yawDeg: number;
	pitchDeg: number;
	capturedAt: number;
}>;

/** The head's last pose: person-frame degrees (+yaw to their right, +pitch up) and when it was seen. */
type Pose = Readonly<{ yawDeg: number; pitchDeg: number; at: number }>;

export type Framing = Readonly<{
	_tag: 'framing';
	frontal: readonly CapturedShot[];
	pose: Pose | null;
	hint: CaptureHint | null;
}>;
export type Turning = Readonly<{
	_tag: 'turning';
	frontal: readonly CapturedShot[];
	anchor: readonly number[];
	/** One shot per filled sector, in ring order: `turned.length` is the next sector. */
	turned: readonly CapturedShot[];
	pose: Pose | null;
	hint: CaptureHint | null;
}>;
export type Complete = Readonly<{
	_tag: 'complete';
	frontal: readonly CapturedShot[];
	turned: readonly CapturedShot[];
}>;
export type Capture = Framing | Turning | Complete;

export const initialCapture = (): Framing => ({
	_tag: 'framing',
	frontal: [],
	pose: null,
	hint: null
});

export type FrameObservation =
	| Readonly<{ ok: false; reason: QualityFailureReason }>
	| Readonly<{
			ok: true;
			yawRad: number;
			pitchRad: number;
			qualityScore: number;
			liveScore: number;
			embedding: readonly number[];
	  }>;

export type Captured =
	Readonly<{ kind: 'frontal'; best: boolean }> | Readonly<{ kind: 'sector'; index: number }>;

export type FrameStep = Readonly<{ capture: Capture; captured: Captured | null }>;

/** The head's direction on the mirrored preview, clockwise from straight up, in `[0, 360)`. */
export const headAngle = (yawDeg: number, pitchDeg: number): number =>
	(Math.atan2(yawDeg, pitchDeg) * RAD_TO_DEG + 360) % 360;

/** The centre of a ring sector, clockwise from straight up. */
export const sectorAngle = (index: number): number => index * SECTOR_DEG;

const angularDistance = (a: number, b: number): number => {
	const delta = Math.abs(a - b) % 360;
	return delta > 180 ? 360 - delta : delta;
};

const sameFace = (left: readonly number[], right: readonly number[]): boolean => {
	const similarity = cosineSimilarity(left, right);
	return Number.isFinite(similarity) && similarity >= ENROLL_COHERENCE_MIN_SIMILARITY;
};

/** Filled and total ring sectors: nothing fills while framing. */
export const ringProgress = (capture: Capture): Readonly<{ filled: number; total: number }> => ({
	filled:
		capture._tag === 'framing'
			? 0
			: capture._tag === 'turning'
				? capture.turned.length
				: RING_SECTORS,
	total: RING_SECTORS
});

/**
 * Observe one frame. A frame that fails any gate captures nothing; a passing frame adds a frontal shot or fills the
 * next sector, and only the next one.
 */
export const observeFrame = (capture: Capture, obs: FrameObservation, nowMs: number): FrameStep => {
	if (capture._tag === 'complete') return { capture, captured: null };
	if (!obs.ok) return { capture: { ...capture, hint: obs.reason }, captured: null };

	const yawDeg = obs.yawRad * RAD_TO_DEG;
	const pitchDeg = obs.pitchRad * RAD_TO_DEG * HUMAN_PITCH_UP_SIGN;
	const pose: Pose = { yawDeg, pitchDeg, at: nowMs };
	const hold = (hint: CaptureHint | null): FrameStep => ({
		capture: { ...capture, pose, hint },
		captured: null
	});

	const last = capture.pose;
	if (last !== null && nowMs - last.at > 10) {
		const speed =
			Math.hypot(yawDeg - last.yawDeg, pitchDeg - last.pitchDeg) / ((nowMs - last.at) / 1000);
		if (speed > MAX_TURN_SPEED_DEG_PER_SEC) return hold('too_fast');
	}
	// a turned face scores lower on the liveness model; the turn itself is the motion a photo cannot make
	const liveMin = capture._tag === 'framing' ? KIOSK_LIVE_MIN : KIOSK_LIVE_BORDERLINE_MIN;
	if (!Number.isFinite(obs.liveScore) || obs.liveScore < liveMin) return hold('live_face_required');

	const shot = (tag: string): CapturedShot => ({
		tag,
		embedding: [...obs.embedding],
		quality: obs.qualityScore,
		yawDeg,
		pitchDeg,
		capturedAt: nowMs
	});

	if (capture._tag === 'framing') {
		if (Math.abs(yawDeg) > FRONTAL_MAX_DEG || Math.abs(pitchDeg) > FRONTAL_MAX_DEG)
			return hold('look_straight');
		const previous = capture.frontal.at(-1);
		if (previous !== undefined) {
			if (!sameFace(previous.embedding, obs.embedding)) return hold('person_changed');
			if (nowMs - previous.capturedAt < MIN_SHOT_INTERVAL_MS) return hold(null);
		}
		const captured: Captured = {
			kind: 'frontal',
			best: capture.frontal.every((s) => obs.qualityScore >= s.quality)
		};
		const frontal = [...capture.frontal, shot(`frontal_${capture.frontal.length + 1}`)];
		if (frontal.length < FRONTAL_SHOTS)
			return { capture: { _tag: 'framing', frontal, pose, hint: null }, captured };
		return {
			capture: {
				_tag: 'turning',
				frontal,
				anchor: weightedMeanEmbedding(frontal),
				turned: [],
				pose,
				hint: null
			},
			captured
		};
	}

	if (!sameFace(capture.anchor, obs.embedding)) return hold('person_changed');
	const radius = Math.hypot(yawDeg, pitchDeg);
	if (radius < TURN_MIN_DEG) return hold('turn_more');
	if (radius > TURN_MAX_DEG) return hold('turn_less');
	const index = capture.turned.length;
	if (angularDistance(headAngle(yawDeg, pitchDeg), sectorAngle(index)) > SECTOR_TOLERANCE_DEG)
		return hold('follow_marker');
	const previous = capture.turned.at(-1) ?? capture.frontal.at(-1);
	if (previous !== undefined && nowMs - previous.capturedAt < MIN_SHOT_INTERVAL_MS)
		return hold(null);
	const turned = [...capture.turned, shot(`ring_${index + 1}`)];
	return {
		capture:
			turned.length < RING_SECTORS
				? { ...capture, turned, pose, hint: null }
				: { _tag: 'complete', frontal: capture.frontal, turned },
		captured: { kind: 'sector', index }
	};
};

/** The square a profile photo keeps around a face box, inside the frame. */
export const photoCrop = (
	box: readonly [number, number, number, number],
	frame: Readonly<{ width: number; height: number }>
): Readonly<{ x: number; y: number; size: number }> => {
	const [x, y, width, height] = box;
	const size = Math.min(Math.max(width, height) * PHOTO_MARGIN, frame.width, frame.height);
	const clamp = (start: number, limit: number) => Math.min(Math.max(start, 0), limit - size);
	return {
		x: Math.round(clamp(x + width / 2 - size / 2, frame.width)),
		y: Math.round(clamp(y + height / 2 - size / 2, frame.height)),
		size: Math.round(size)
	};
};

type ProfileChange = WriteInput<'employee_profile.update'>[number]['set'];

/** What a completed capture writes on the profile: the templates, the enrolled photo (the avatar) and the approval. */
export const enrollmentChange = (capture: Complete, photo: FileRef): ProfileChange | null => {
	const bank = buildFaceTemplateBank({
		frontalShots: capture.frontal,
		sweepShots: capture.turned,
		model: ARCFACE_MODEL_ID
	});
	if (bank.vectors.length === 0) return null;
	return {
		face_templates: {
			model: bank.model,
			vectors: bank.vectors.map((v) => ({
				tag: v.tag,
				embedding: [...v.embedding],
				quality: v.quality
			}))
		},
		face_photo: photo,
		face_enrollment_status: 'APPROVED'
	};
};

export type EnrollmentFailure = Readonly<{
	kind: 'engine' | 'camera' | 'save';
	message: string;
}>;

export type Enrollment =
	| Readonly<{ _tag: 'loading_model'; progress: number | null }>
	| Readonly<{ _tag: 'positioning'; capture: Framing }>
	| Readonly<{ _tag: 'scanning'; capture: Turning }>
	| Readonly<{ _tag: 'saving'; photo: string }>
	| Readonly<{ _tag: 'done'; photo: string; outcome: 'committed' | 'pending_approval' }>
	| Readonly<{ _tag: 'failed'; reason: EnrollmentFailure }>;

export type EnrollmentEvent =
	| Readonly<{ _tag: 'model_progress'; ratio: number }>
	| Readonly<{ _tag: 'engine_ready' }>
	| Readonly<{ _tag: 'captured'; capture: Framing | Turning }>
	| Readonly<{ _tag: 'save_started'; photo: string }>
	| Readonly<{ _tag: 'saved'; outcome: 'committed' | 'pending_approval' }>
	| Readonly<{ _tag: 'failed'; reason: EnrollmentFailure }>
	| Readonly<{ _tag: 'restart' }>;

export const initialEnrollment = (): Enrollment => ({ _tag: 'loading_model', progress: null });

/**
 * The flow's one transition. Each step moves forward only: progress never falls, a scan never returns to
 * positioning, and an event out of order leaves the state as it is. `restart` is the one way back, from done or
 * failed: to the model again after an engine failure, otherwise to a fresh capture.
 */
export const advanceEnrollment = (state: Enrollment, event: EnrollmentEvent): Enrollment => {
	switch (event._tag) {
		case 'model_progress':
			return state._tag === 'loading_model'
				? {
						_tag: 'loading_model',
						progress: Math.max(state.progress ?? 0, Math.min(1, Math.max(0, event.ratio)))
					}
				: state;
		case 'engine_ready':
			return state._tag === 'loading_model'
				? { _tag: 'positioning', capture: initialCapture() }
				: state;
		case 'captured':
			if (state._tag === 'positioning')
				return event.capture._tag === 'framing'
					? { _tag: 'positioning', capture: event.capture }
					: { _tag: 'scanning', capture: event.capture };
			return state._tag === 'scanning' && event.capture._tag === 'turning'
				? { _tag: 'scanning', capture: event.capture }
				: state;
		case 'save_started':
			return state._tag === 'scanning' ? { _tag: 'saving', photo: event.photo } : state;
		case 'saved':
			return state._tag === 'saving'
				? { _tag: 'done', photo: state.photo, outcome: event.outcome }
				: state;
		case 'failed':
			return state._tag === 'done' || state._tag === 'failed'
				? state
				: { _tag: 'failed', reason: event.reason };
		case 'restart':
			if (state._tag === 'failed' && state.reason.kind === 'engine') return initialEnrollment();
			return state._tag === 'done' || state._tag === 'failed'
				? { _tag: 'positioning', capture: initialCapture() }
				: state;
	}
};
