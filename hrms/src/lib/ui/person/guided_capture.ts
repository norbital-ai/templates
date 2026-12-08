/**
 * Face enrollment: the per-frame capture and the one flow around it.
 *
 * Capture: three steady frontal frames lock the anchor, then the head turns once around the ring through
 * `RING_SECTORS` wide sectors, clockwise from straight up, one shot each and strictly in order: only the next
 * sector can fill, so the ring only grows. A frame that fails a gate (quality, speed, liveness, identity)
 * captures nothing and names what to fix.
 *
 * Flow: one union from loading the model to done or failed. `advanceEnrollment` never returns to an earlier
 * step; only `restart`, from done or failed, begins a new capture.
 */
import type { ActInput, FileRef, Instant } from '@norbital-ai/fuselage';
import type { QualityFailureReason } from '../../../app/attendance/align.js';
import {
	ARCFACE_MODEL_ID,
	ENROLL_COHERENCE_MIN_SIMILARITY,
	KIOSK_LIVE_BORDERLINE_MIN,
	KIOSK_LIVE_MIN
} from '../../../app/attendance/config.js';
import {
	buildFaceTemplateBank,
	cosineSimilarity,
	weightedMeanEmbedding
} from '../../../app/attendance/embed.js';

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

type ProfileChange = ActInput<'employee_profile.update'>[number]['set'];

/** What a completed capture writes on the profile: the templates, the enrolled photo (the avatar) and the approval. */
export const enrollmentChange = (
	capture: Complete,
	photo: FileRef,
	now: Instant
): ProfileChange | null => {
	const { primary, bank } = buildFaceTemplateBank({
		frontalShots: capture.frontal,
		sweepShots: capture.turned,
		model: ARCFACE_MODEL_ID
	});
	if (primary.length === 0 || bank.vectors.length === 0) return null;
	return {
		face_embedding: primary,
		face_templates: {
			model: bank.model,
			vectors: bank.vectors.map((v) => ({
				tag: v.tag,
				embedding: [...v.embedding],
				quality: v.quality
			}))
		},
		face_photo: photo,
		face_enrolled_at: now,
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
