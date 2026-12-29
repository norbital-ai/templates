// Direct-import formal verification of face enrollment ring capture monotonicity, biometric vector math,
// Umeyama 5-point face alignment, template bank curation, and profile photo crop clamping (`./+service.ts`).
import type { FileRef } from '@norbital-ai/fuselage/pure';
import {
	ARCFACE_DST_112,
	ARCFACE_EMBEDDING_DIM,
	ARCFACE_MODEL_ID,
	FRONTAL_SHOTS,
	KIOSK_LIVE_BORDERLINE_MIN,
	KIOSK_LIVE_MIN,
	RING_SECTORS,
	buildFaceTemplateBank,
	cosineSimilarity,
	enrollmentChange,
	estimateSimilarityTransform,
	headAngle,
	initialCapture,
	isWarningHint,
	l2Normalize,
	observeFrame,
	photoCrop,
	ringProgress,
	sectorAngle,
	weightedMeanEmbedding,
	type Capture,
	type Complete,
	type FivePoints,
	type FrameObservation
} from './+service.ts';

type StepIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;
type FrameAction =
	| 'quality_fail'
	| 'low_live'
	| 'wrong_person'
	| 'wrong_angle'
	| 'too_fast'
	| 'too_soon'
	| 'valid_step';

const DEG_TO_RAD = Math.PI / 180;

// 2-d unit vectors for fast per-frame capture verification (`observeFrame` is dimension-agnostic).
const PERSON_A_FRONTAL: readonly number[] = [1, 0];
const PERSON_A_TURNED: readonly number[] = [0.96, 0.28];
const PERSON_B: readonly number[] = [0, 1];

const unit512 = (idx: number): readonly number[] => {
	const v: number[] = [];
	for (let i = 0; i < ARCFACE_EMBEDDING_DIM; i += 1) v.push(i === idx ? 1 : 0);
	return v;
};

const BANK_FRONTAL_512 = unit512(0);
const BANK_SWEEP_512 = unit512(1);

const isTestFileRef = (u: {
	readonly id: string;
	readonly name: string;
	readonly mime: string;
	readonly size?: number;
}): u is FileRef => u.id.length > 0;
const testFileRef = (id: string, name: string, mime: string, size?: number): FileRef => {
	const raw = size === undefined ? { id, name, mime } : { id, name, mime, size };
	if (!isTestFileRef(raw)) throw new RangeError('Empty file id');
	return raw;
};

const SAMPLE_PHOTO = testFileRef('file_1', 'face.jpg', 'image/jpeg', 1024);

type PoseCase = 'identity' | 'scaled_translated' | 'rotated_90' | 'collapsed';
const POSES: readonly [PoseCase, PoseCase, PoseCase, PoseCase] = [
	'identity',
	'scaled_translated',
	'rotated_90',
	'collapsed'
];

const buildSourcePose = (kind: PoseCase): FivePoints => {
	const [p0, p1, p2, p3, p4] = ARCFACE_DST_112;
	if (kind === 'collapsed') {
		return [
			[50, 50],
			[50, 50],
			[50, 50],
			[50, 50],
			[50, 50]
		];
	}
	if (kind === 'scaled_translated') {
		const map = (pt: readonly [number, number]): readonly [number, number] => [
			pt[0] * 2 + 15,
			pt[1] * 2 - 10
		];
		return [map(p0), map(p1), map(p2), map(p3), map(p4)];
	}
	if (kind === 'rotated_90') {
		// Source is rotated +90 deg around origin: (x, y) -> (-y, x), so transform must recover -90 deg (a=0, b=-1)
		const map = (pt: readonly [number, number]): readonly [number, number] => [
			-pt[1] + 200,
			pt[0] + 40
		];
		return [map(p0), map(p1), map(p2), map(p3), map(p4)];
	}
	return ARCFACE_DST_112;
};

const poseForSector = (index: number): { readonly yawRad: number; readonly pitchRad: number } => {
	const rad = sectorAngle(index) * DEG_TO_RAD;
	const radiusDeg = 20;
	return {
		yawRad: radiusDeg * Math.sin(rad) * DEG_TO_RAD,
		pitchRad: -radiusDeg * Math.cos(rad) * DEG_TO_RAD
	};
};

// Precompute the 12 canonical capture snapshots (0..2 framing, 3..10 turning sectors 0..7, 11 complete).
const CAPTURE_STEPS: readonly Capture[] = (() => {
	const steps: Capture[] = [initialCapture()];
	let cap: Capture = steps[0] ?? initialCapture();
	let t = 1000;
	for (let i = 0; i < FRONTAL_SHOTS; i += 1) {
		cap = observeFrame(
			cap,
			{
				ok: true,
				yawRad: 0,
				pitchRad: 0,
				qualityScore: 0.7 + i * 0.05,
				liveScore: KIOSK_LIVE_MIN + 0.05,
				embedding: PERSON_A_FRONTAL
			},
			t
		).capture;
		steps.push(cap);
		t += 1000;
	}
	for (let s = 0; s < RING_SECTORS; s += 1) {
		const { yawRad, pitchRad } = poseForSector(s);
		cap = observeFrame(
			cap,
			{
				ok: true,
				yawRad,
				pitchRad,
				qualityScore: 0.8,
				liveScore: KIOSK_LIVE_BORDERLINE_MIN + 0.05,
				embedding: PERSON_A_TURNED
			},
			t
		).capture;
		steps.push(cap);
		t += 1000;
	}
	return steps;
})();

const indexOfCapture = (cap: Capture): StepIndex => {
	const raw =
		cap._tag === 'framing'
			? cap.frontal.length
			: cap._tag === 'turning'
				? FRONTAL_SHOTS + cap.turned.length
				: FRONTAL_SHOTS + RING_SECTORS;
	switch (raw) {
		case 0:
		case 1:
		case 2:
		case 3:
		case 4:
		case 5:
		case 6:
		case 7:
		case 8:
		case 9:
		case 10:
		case 11:
			return raw;
		default:
			return 0;
	}
};

let stepIdx: StepIndex = 0;
let monotonicOk = true;
let gateSoundOk = true;

export function applyFrame(action: FrameAction) {
	const current = CAPTURE_STEPS[stepIdx] ?? initialCapture();
	const beforeFilled = ringProgress(current).filled;
	const lastTs = 1000 * stepIdx;
	let obs: FrameObservation;
	let nowMs = lastTs + 1000;

	if (action === 'quality_fail') {
		obs = { ok: false, reason: 'blurry' };
	} else if (action === 'low_live') {
		obs = {
			ok: true,
			yawRad: 0,
			pitchRad: 0,
			qualityScore: 0.85,
			liveScore: 0.2,
			embedding: PERSON_A_FRONTAL
		};
	} else if (action === 'wrong_person') {
		const target =
			current._tag === 'turning'
				? poseForSector(current.turned.length)
				: { yawRad: 0, pitchRad: 0 };
		obs = {
			ok: true,
			yawRad: target.yawRad,
			pitchRad: target.pitchRad,
			qualityScore: 0.85,
			liveScore: 0.9,
			embedding: PERSON_B
		};
	} else if (action === 'wrong_angle') {
		const wrong =
			current._tag === 'turning'
				? poseForSector((current.turned.length + 4) % RING_SECTORS)
				: { yawRad: 25 * DEG_TO_RAD, pitchRad: 0 };
		obs = {
			ok: true,
			yawRad: wrong.yawRad,
			pitchRad: wrong.pitchRad,
			qualityScore: 0.85,
			liveScore: 0.9,
			embedding: PERSON_A_FRONTAL
		};
	} else if (action === 'too_fast') {
		nowMs = lastTs + 50;
		obs = {
			ok: true,
			yawRad: 35 * DEG_TO_RAD,
			pitchRad: 0,
			qualityScore: 0.85,
			liveScore: 0.9,
			embedding: PERSON_A_FRONTAL
		};
	} else if (action === 'too_soon') {
		nowMs = lastTs + 100;
		const target =
			current._tag === 'turning'
				? poseForSector(current.turned.length)
				: { yawRad: 0, pitchRad: 0 };
		obs = {
			ok: true,
			yawRad: target.yawRad,
			pitchRad: target.pitchRad,
			qualityScore: 0.85,
			liveScore: 0.9,
			embedding: PERSON_A_FRONTAL
		};
	} else {
		const target =
			current._tag === 'turning'
				? poseForSector(current.turned.length)
				: { yawRad: 0, pitchRad: 0 };
		obs = {
			ok: true,
			yawRad: target.yawRad,
			pitchRad: target.pitchRad,
			qualityScore: 0.9,
			liveScore:
				current._tag === 'framing' ? KIOSK_LIVE_MIN + 0.05 : KIOSK_LIVE_BORDERLINE_MIN + 0.05,
			embedding: current._tag === 'framing' ? PERSON_A_FRONTAL : PERSON_A_TURNED
		};
	}

	const step = observeFrame(current, obs, nowMs);
	const afterFilled = ringProgress(step.capture).filled;

	// Ring progress must never shrink and may advance by at most 1 sector per frame.
	if (afterFilled < beforeFilled || afterFilled > beforeFilled + 1) monotonicOk = false;
	if (current._tag === 'complete' && step.captured !== null) gateSoundOk = false;
	if (
		(action === 'quality_fail' || action === 'low_live' || action === 'wrong_angle') &&
		step.captured !== null
	) {
		gateSoundOk = false;
	}
	if (action === 'wrong_person' && stepIdx > 0 && step.captured !== null) {
		gateSoundOk = false;
	}
	if (action === 'too_soon' && stepIdx > 0 && step.captured !== null) {
		gateSoundOk = false;
	}

	stepIdx = indexOfCapture(step.capture);
}

/** Ring capture sectors advance strictly monotonically by 1, gated by quality/liveness/identity/angle. */
export function ringCaptureMonotonicAndGated() {
	if (!monotonicOk || !gateSoundOk) return false;
	const cap = CAPTURE_STEPS[stepIdx] ?? initialCapture();
	const prog = ringProgress(cap);
	if (prog.total !== RING_SECTORS) return false;
	if (stepIdx < FRONTAL_SHOTS && (cap._tag !== 'framing' || prog.filled !== 0)) return false;
	if (
		stepIdx >= FRONTAL_SHOTS &&
		stepIdx < FRONTAL_SHOTS + RING_SECTORS &&
		(cap._tag !== 'turning' || prog.filled !== stepIdx - FRONTAL_SHOTS)
	)
		return false;
	if (
		stepIdx === FRONTAL_SHOTS + RING_SECTORS &&
		(cap._tag !== 'complete' || prog.filled !== RING_SECTORS)
	)
		return false;

	const angleUp = headAngle(0, 20);
	const angleRight = headAngle(20, 0);
	if (Math.abs(angleUp - 0) > 1e-6 || Math.abs(angleRight - 90) > 1e-6) return false;
	if (sectorAngle(0) !== 0 || sectorAngle(2) !== 90) return false;
	if (!isWarningHint('person_changed') || !isWarningHint('live_face_required')) return false;
	if (isWarningHint('follow_marker') || isWarningHint('look_straight') || isWarningHint(null))
		return false;

	// Biometric vector math, template bank curation, and profile crop clamping.
	const unit = l2Normalize([3, 4]);
	if (unit.length !== 2 || Math.abs(cosineSimilarity(unit, unit) - 1) > 1e-9) return false;
	if (l2Normalize([0, 0]).length !== 0) return false;
	if (!Number.isNaN(cosineSimilarity([1], [1, 2]))) return false;
	if (
		weightedMeanEmbedding([
			{ embedding: PERSON_A_FRONTAL, quality: 0.9 },
			{ embedding: PERSON_A_TURNED, quality: 0.7 }
		]).length !== 2
	)
		return false;

	if (stepIdx === FRONTAL_SHOTS + RING_SECTORS) {
		const complete512: Complete = {
			_tag: 'complete',
			frontal: [
				{
					tag: 'frontal_1',
					embedding: BANK_FRONTAL_512,
					quality: 0.9,
					yawDeg: 0,
					pitchDeg: 0,
					capturedAt: 1000
				}
			],
			turned: [
				{
					tag: 'ring_1',
					embedding: BANK_SWEEP_512,
					quality: 0.85,
					yawDeg: 0,
					pitchDeg: 20,
					capturedAt: 2000
				}
			]
		};
		const bank = buildFaceTemplateBank({
			frontalShots: complete512.frontal,
			sweepShots: complete512.turned,
			model: ARCFACE_MODEL_ID
		});
		if (bank.vectors.length !== 2 || bank.vectors[0]?.tag !== 'frontal') return false;
		const write = enrollmentChange(complete512, SAMPLE_PHOTO);
		if (write === null || write.face_enrollment_status !== 'APPROVED') return false;
		const emptyComplete: Complete = { _tag: 'complete', frontal: [], turned: [] };
		if (enrollmentChange(emptyComplete, SAMPLE_PHOTO) !== null) return false;
	}

	const frame = { width: 1280, height: 720 };
	const box: readonly [number, number, number, number] =
		stepIdx < FRONTAL_SHOTS
			? [540, 260, 200, 200]
			: stepIdx < FRONTAL_SHOTS + RING_SECTORS
				? [10, 10, 180, 180]
				: [100, 100, 600, 600];
	const crop = photoCrop(box, frame);
	return (
		crop.x >= 0 &&
		crop.y >= 0 &&
		crop.size > 0 &&
		crop.size <= Math.min(frame.width, frame.height) &&
		crop.x + crop.size <= frame.width &&
		crop.y + crop.size <= frame.height
	);
}

/**
 * Umeyama 2D similarity alignment recovers exact rigid+uniform-scale inverse across identity, scaled+translated,
 * and 90-degree rotated faces with < 1e-4 px reprojection error, and fails closed (`null`) on collapsed landmarks.
 */
export function attendanceAlignmentExactAndFailClosed() {
	const poseCase = POSES[stepIdx % 4] ?? 'identity';
	const src = buildSourcePose(poseCase);
	const t = estimateSimilarityTransform(src, ARCFACE_DST_112);
	if (poseCase === 'collapsed') return t === null;
	if (t === null) return false;
	for (let i = 0; i < 5; i += 1) {
		const s = src[i];
		const d = ARCFACE_DST_112[i];
		if (s === undefined || d === undefined) return false;
		const rx = t.a * s[0] - t.b * s[1] + t.tx;
		const ry = t.b * s[0] + t.a * s[1] + t.ty;
		if (Math.abs(rx - d[0]) > 1e-4 || Math.abs(ry - d[1]) > 1e-4) return false;
	}
	const expectedScale = poseCase === 'scaled_translated' ? 0.5 : 1;
	return Math.abs(t.scale - expectedScale) < 1e-5;
}
