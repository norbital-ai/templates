/**
 * Apple Face ID / Persona-style 360-degree circular enrollment state machine with strict
 * non-progression gating.
 *
 * Phase 1 (`framing`): Lock 3 sharp, live, neutral frontal frames to form the anchor embedding.
 * Phase 2 (`sweeping`): Slowly rotate head through 12 radial clock-face sectors (2 shots per
 *   sector = 24 radial ticks around the circular aperture).
 * Phase 3 (`secondary_prompt` -> optional `secondary_sweeping`): Optional second appearance scan
 *   (e.g. without spectacles) using 8 radial sectors for cross-appearance resilience.
 *
 * STRICT NON-PROGRESSION: If ANY quality, liveness, speed, or identity-coherence gate fails on
 * a frame, zero ticks advance and the exact corrective blocker is returned.
 */
import type { QualityFailureReason } from '../../../app/attendance/align.js';
import {
	ENROLL_COHERENCE_MIN_SIMILARITY,
	KIOSK_LIVE_MIN,
	QUALITY_MAX_ANGULAR_SPEED_DEG_PER_SEC
} from '../../../app/attendance/config.js';
import { cosineSimilarity, weightedMeanEmbedding } from '../../../app/attendance/embed.js';

export const PRIMARY_SECTORS = 12;
export const PRIMARY_SHOTS_PER_SECTOR = 2;
export const PRIMARY_TOTAL_TICKS = PRIMARY_SECTORS * PRIMARY_SHOTS_PER_SECTOR; // 24 ticks

export const SECONDARY_SECTORS = 8;
export const SECONDARY_SHOTS_PER_SECTOR = 1;

export const FRONTAL_SHOTS_REQUIRED = 3;

const RAD_TO_DEG = 180 / Math.PI;
/** Match Human's person-frame axis signs (verified on live camera). */
const HUMAN_YAW_LEFT_SIGN = -1;
const HUMAN_PITCH_UP_SIGN = -1;

const FRONTAL_MAX_YAW_DEG = 10;
const FRONTAL_MAX_PITCH_DEG = 10;
const SWEEP_MIN_RADIUS_DEG = 10;
const SWEEP_MAX_RADIUS_DEG = 38;
const MIN_SHOT_INTERVAL_MS = 220;

export type CaptureBlocker =
	| QualityFailureReason
	| 'too_fast'
	| 'live_face_required'
	| 'person_changed'
	| 'look_straight'
	| 'tilt_more'
	| 'tilt_less';

export type CapturedShot = Readonly<{
	tag: string;
	embedding: readonly number[];
	quality: number;
	yawDeg: number;
	pitchDeg: number;
	capturedAt: number;
}>;

export type CircularPhase =
	'framing' | 'sweeping' | 'secondary_prompt' | 'secondary_sweeping' | 'complete';

export type CircularCaptureState = Readonly<{
	phase: CircularPhase;
	frontalShots: readonly CapturedShot[];
	anchorEmbedding: readonly number[] | null;
	/** Per-sector shot counts for the active sweep (length 12 for primary, 8 for secondary). */
	sectorCounts: readonly number[];
	sweepShots: readonly CapturedShot[];
	secondaryShots: readonly CapturedShot[];
	/** Last observed head angles for angular speed gating. */
	lastAngle: Readonly<{ yawDeg: number; pitchDeg: number; at: number }> | null;
	/** Current head azimuth sector (0..N-1) if tilted inside sweep ring, else null. */
	activeSector: number | null;
	/** Current non-progression blocker (null when frame passed or awaiting tilt). */
	blocker: CaptureBlocker | null;
	/** Current live head orientation in person-frame degrees for subtle visual indicator. */
	headYawDeg: number;
	headPitchDeg: number;
}>;

export const initialCircularCapture = (): CircularCaptureState => ({
	phase: 'framing',
	frontalShots: [],
	anchorEmbedding: null,
	sectorCounts: new Array<number>(PRIMARY_SECTORS).fill(0),
	sweepShots: [],
	secondaryShots: [],
	lastAngle: null,
	activeSector: null,
	blocker: null,
	headYawDeg: 0,
	headPitchDeg: 0
});

/** Start the optional second-appearance sweep (e.g. without glasses). */
export const startSecondarySweep = (state: CircularCaptureState): CircularCaptureState => ({
	...state,
	phase: 'secondary_sweeping',
	sectorCounts: new Array<number>(SECONDARY_SECTORS).fill(0),
	secondaryShots: [],
	lastAngle: null,
	activeSector: null,
	blocker: null
});

/** Finish enrollment directly after primary sweep without a second scan. */
export const finishCircularCapture = (state: CircularCaptureState): CircularCaptureState => ({
	...state,
	phase: 'complete',
	blocker: null
});

export type CircularObservation =
	| Readonly<{ ok: false; reason: QualityFailureReason }>
	| Readonly<{
			ok: true;
			yawRad: number;
			pitchRad: number;
			qualityScore: number;
			liveScore: number;
			embedding: readonly number[];
	  }>;

export type CircularStepResult = Readonly<{
	state: CircularCaptureState;
	/** Non-null when this frame strictly passed every gate and captured a new shot. */
	captured: Readonly<{
		kind: 'frontal' | 'sweep' | 'secondary';
		tag: string;
		isBestFrontal: boolean;
	}> | null;
	/** True when this frame advanced the phase (e.g. framing -> sweeping, or sweep complete). */
	phaseChanged: boolean;
}>;

/** Convert `(yawDeg, pitchDeg)` into radial clock-face sector index `0..sectorCount-1` (0 = 12 o'clock / Up, clockwise). */
export const angleToSector = (yawDeg: number, pitchDeg: number, sectorCount: number): number => {
	// Person frame: +pitchDeg = up (12 o'clock), +yawDeg = person's right (3 o'clock on mirrored preview -> left/right symmetric)
	// Clockwise angle from 12 o'clock (+pitchDeg axis): atan2(yawDeg, pitchDeg)
	const theta = (Math.atan2(yawDeg, pitchDeg) * RAD_TO_DEG + 360) % 360;
	const sectorSize = 360 / sectorCount;
	return Math.floor(((theta + sectorSize / 2) % 360) / sectorSize) % sectorCount;
};

/** Total filled ticks across the active sweep ring. */
export const totalSweepTicks = (
	state: CircularCaptureState
): Readonly<{ filled: number; total: number }> => {
	const shotsPerSector =
		state.phase === 'secondary_sweeping' ? SECONDARY_SHOTS_PER_SECTOR : PRIMARY_SHOTS_PER_SECTOR;
	const total = state.sectorCounts.length * shotsPerSector;
	const filled = state.sectorCounts.reduce(
		(sum, count) => sum + Math.min(shotsPerSector, count),
		0
	);
	return { filled, total };
};

/**
 * Observe one frame. Enforces strict non-progression: if any quality, speed, liveness, or
 * identity-coherence check fails, returns `captured: null` and pauses ring progression.
 */
export const observeCircularFrame = (
	state: CircularCaptureState,
	obs: CircularObservation,
	nowMs: number
): CircularStepResult => {
	if (state.phase === 'secondary_prompt' || state.phase === 'complete') {
		return { state, captured: null, phaseChanged: false };
	}

	if (!obs.ok) {
		return {
			state: { ...state, activeSector: null, blocker: obs.reason },
			captured: null,
			phaseChanged: false
		};
	}

	// Person-frame degrees: +yaw = person's right, -yaw = person's left; +pitch = up, -pitch = down
	const yawDeg = obs.yawRad * RAD_TO_DEG * -HUMAN_YAW_LEFT_SIGN;
	const pitchDeg = obs.pitchRad * RAD_TO_DEG * HUMAN_PITCH_UP_SIGN;

	// Angular velocity gate (prevents motion blur from rapid head spinning).
	if (state.lastAngle !== null && nowMs > state.lastAngle.at) {
		const dtSec = (nowMs - state.lastAngle.at) / 1000;
		if (dtSec > 0.01) {
			const deltaDeg = Math.hypot(
				yawDeg - state.lastAngle.yawDeg,
				pitchDeg - state.lastAngle.pitchDeg
			);
			if (deltaDeg / dtSec > QUALITY_MAX_ANGULAR_SPEED_DEG_PER_SEC) {
				return {
					state: {
						...state,
						lastAngle: { yawDeg, pitchDeg, at: nowMs },
						headYawDeg: yawDeg,
						headPitchDeg: pitchDeg,
						blocker: 'too_fast'
					},
					captured: null,
					phaseChanged: false
				};
			}
		}
	}

	const nextAngle = { yawDeg, pitchDeg, at: nowMs };

	// Strict passive PAD gate: flat photos / phone screens cannot enroll.
	if (!Number.isFinite(obs.liveScore) || obs.liveScore < KIOSK_LIVE_MIN) {
		return {
			state: {
				...state,
				lastAngle: nextAngle,
				headYawDeg: yawDeg,
				headPitchDeg: pitchDeg,
				blocker: 'live_face_required'
			},
			captured: null,
			phaseChanged: false
		};
	}

	// Phase 1: Neutral frontal anchor lock.
	if (state.phase === 'framing') {
		if (Math.abs(yawDeg) > FRONTAL_MAX_YAW_DEG || Math.abs(pitchDeg) > FRONTAL_MAX_PITCH_DEG) {
			return {
				state: {
					...state,
					lastAngle: nextAngle,
					headYawDeg: yawDeg,
					headPitchDeg: pitchDeg,
					blocker: 'look_straight'
				},
				captured: null,
				phaseChanged: false
			};
		}
		const prevShot = state.frontalShots.at(-1);
		if (prevShot !== undefined) {
			// Verify same person across frontal anchor shots.
			const sim = cosineSimilarity(prevShot.embedding, obs.embedding);
			if (!Number.isFinite(sim) || sim < ENROLL_COHERENCE_MIN_SIMILARITY) {
				return {
					state: {
						...state,
						lastAngle: nextAngle,
						headYawDeg: yawDeg,
						headPitchDeg: pitchDeg,
						blocker: 'person_changed'
					},
					captured: null,
					phaseChanged: false
				};
			}
			if (nowMs - prevShot.capturedAt < MIN_SHOT_INTERVAL_MS) {
				return {
					state: {
						...state,
						lastAngle: nextAngle,
						headYawDeg: yawDeg,
						headPitchDeg: pitchDeg,
						blocker: null
					},
					captured: null,
					phaseChanged: false
				};
			}
		}

		const shot: CapturedShot = {
			tag: `frontal_${state.frontalShots.length + 1}`,
			embedding: [...obs.embedding],
			quality: obs.qualityScore,
			yawDeg,
			pitchDeg,
			capturedAt: nowMs
		};
		const bestPrevQuality =
			state.frontalShots.length > 0 ? Math.max(...state.frontalShots.map((s) => s.quality)) : -1;
		const frontalShots = [...state.frontalShots, shot];
		const readyToSweep = frontalShots.length >= FRONTAL_SHOTS_REQUIRED;
		const anchorEmbedding = readyToSweep
			? weightedMeanEmbedding(
					frontalShots.map((s) => ({ embedding: s.embedding, quality: s.quality }))
				)
			: null;

		return {
			state: {
				...state,
				phase: readyToSweep ? 'sweeping' : 'framing',
				frontalShots,
				anchorEmbedding,
				lastAngle: nextAngle,
				headYawDeg: yawDeg,
				headPitchDeg: pitchDeg,
				blocker: null
			},
			captured: {
				kind: 'frontal',
				tag: shot.tag,
				isBestFrontal: shot.quality >= bestPrevQuality
			},
			phaseChanged: readyToSweep
		};
	}

	// Phase 2 (primary sweeping) or Phase 3 (secondary sweeping).
	const isSecondary = state.phase === 'secondary_sweeping';
	const sectorCount = isSecondary ? SECONDARY_SECTORS : PRIMARY_SECTORS;
	const shotsPerSector = isSecondary ? SECONDARY_SHOTS_PER_SECTOR : PRIMARY_SHOTS_PER_SECTOR;

	// Identity coherence gate against frontal anchor (prevents person swap mid-circle).
	if (state.anchorEmbedding !== null) {
		const coherence = cosineSimilarity(state.anchorEmbedding, obs.embedding);
		if (!Number.isFinite(coherence) || coherence < ENROLL_COHERENCE_MIN_SIMILARITY) {
			return {
				state: {
					...state,
					lastAngle: nextAngle,
					headYawDeg: yawDeg,
					headPitchDeg: pitchDeg,
					activeSector: null,
					blocker: 'person_changed'
				},
				captured: null,
				phaseChanged: false
			};
		}
	}

	const radiusDeg = Math.hypot(yawDeg, pitchDeg);
	if (radiusDeg < SWEEP_MIN_RADIUS_DEG) {
		return {
			state: {
				...state,
				lastAngle: nextAngle,
				headYawDeg: yawDeg,
				headPitchDeg: pitchDeg,
				activeSector: null,
				blocker: 'tilt_more'
			},
			captured: null,
			phaseChanged: false
		};
	}
	if (radiusDeg > SWEEP_MAX_RADIUS_DEG) {
		return {
			state: {
				...state,
				lastAngle: nextAngle,
				headYawDeg: yawDeg,
				headPitchDeg: pitchDeg,
				activeSector: null,
				blocker: 'tilt_less'
			},
			captured: null,
			phaseChanged: false
		};
	}

	const sector = angleToSector(yawDeg, pitchDeg, sectorCount);
	const currentCount = state.sectorCounts[sector] ?? 0;
	const pool = isSecondary ? state.secondaryShots : state.sweepShots;
	const lastCapturedAt = pool.at(-1)?.capturedAt ?? 0;

	if (currentCount >= shotsPerSector || nowMs - lastCapturedAt < MIN_SHOT_INTERVAL_MS) {
		return {
			state: {
				...state,
				lastAngle: nextAngle,
				headYawDeg: yawDeg,
				headPitchDeg: pitchDeg,
				activeSector: sector,
				blocker: null
			},
			captured: null,
			phaseChanged: false
		};
	}

	const tag = `${isSecondary ? 'alt' : 'sec'}_${sector}_${currentCount + 1}`;
	const shot: CapturedShot = {
		tag,
		embedding: [...obs.embedding],
		quality: obs.qualityScore,
		yawDeg,
		pitchDeg,
		capturedAt: nowMs
	};
	const nextCounts = state.sectorCounts.map((c, idx) => (idx === sector ? c + 1 : c));
	const allFilled = nextCounts.every((c) => c >= shotsPerSector);

	const nextPhase: CircularPhase = allFilled
		? isSecondary
			? 'complete'
			: 'secondary_prompt'
		: state.phase;

	return {
		state: {
			...state,
			phase: nextPhase,
			sectorCounts: nextCounts,
			sweepShots: isSecondary ? state.sweepShots : [...state.sweepShots, shot],
			secondaryShots: isSecondary ? [...state.secondaryShots, shot] : state.secondaryShots,
			lastAngle: nextAngle,
			headYawDeg: yawDeg,
			headPitchDeg: pitchDeg,
			activeSector: sector,
			blocker: null
		},
		captured: {
			kind: isSecondary ? 'secondary' : 'sweep',
			tag,
			isBestFrontal: false
		},
		phaseChanged: allFilled
	};
};
