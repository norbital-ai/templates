/**
 * Multi-frame kiosk probe accumulator: collects sharp, live frames during an explicit
 * "Record Attendance" capture and fuses them via quality-weighted ArcFace centroiding.
 *
 * Also supports borderline-PAD micro-motion verification when MiniFASNet sits in [0.62, 0.80]
 * (e.g. bright overhead lighting or glasses glare on a real person).
 */
import {
	KIOSK_LIVE_BORDERLINE_MIN,
	KIOSK_LIVE_MIN,
	KIOSK_PROBE_FRAMES,
	KIOSK_SAME_PERSON_MIN_SIMILARITY
} from './config.js';
import { cosineSimilarity, weightedMeanEmbedding } from './embed.js';

export type KioskProbeSample = Readonly<{
	embedding: readonly number[];
	quality: number;
	liveScore: number;
	yawDeg: number;
	pitchDeg: number;
	seenAt: number;
}>;

export type KioskHold = Readonly<{
	samples: readonly KioskProbeSample[];
	startedAt: number;
	seenAt: number;
	liveScore: number;
	/** True when PAD was borderline and we require subtle head micro-motion before accepting. */
	needsMicroMotion: boolean;
}>;

const KIOSK_LIVE_SMOOTHING = 0.4;
const MICRO_MOTION_MIN_SPAN_DEG = 2.5;

export const sameKioskPerson = (first: readonly number[], second: readonly number[]): boolean => {
	const sim = cosineSimilarity(first, second);
	return Number.isFinite(sim) && sim >= KIOSK_SAME_PERSON_MIN_SIMILARITY;
};

/** Observe one quality-passing live frame during an explicit kiosk attendance capture. */
export const observeKioskHold = (
	previous: KioskHold | null,
	sample: Readonly<{
		embedding: readonly number[];
		quality: number;
		liveScore: number;
		yawDeg: number;
		pitchDeg: number;
	}> | null,
	now: number
): KioskHold | null => {
	if (sample === null || !Number.isFinite(sample.liveScore)) return null;
	const norm = sample.embedding.reduce((sum, v) => sum + v * v, 0);
	if (!Number.isFinite(norm) || norm <= 1e-12) return null;

	const first = previous?.samples[0];
	const continuing =
		previous !== null &&
		first !== undefined &&
		now >= previous.seenAt &&
		sameKioskPerson(first.embedding, sample.embedding);

	const liveScore = continuing
		? previous.liveScore * (1 - KIOSK_LIVE_SMOOTHING) + sample.liveScore * KIOSK_LIVE_SMOOTHING
		: sample.liveScore;

	if (liveScore < KIOSK_LIVE_BORDERLINE_MIN) return null;

	const nextSample: KioskProbeSample = { ...sample, seenAt: now };
	const samples = continuing
		? [...previous.samples.slice(-(KIOSK_PROBE_FRAMES + 1)), nextSample]
		: [nextSample];

	const yaws = samples.map((s) => s.yawDeg);
	const pitches = samples.map((s) => s.pitchDeg);
	const motionSpan = Math.max(
		Math.max(...yaws) - Math.min(...yaws),
		Math.max(...pitches) - Math.min(...pitches)
	);
	const needsMicroMotion = liveScore < KIOSK_LIVE_MIN && motionSpan < MICRO_MOTION_MIN_SPAN_DEG;

	return {
		samples,
		startedAt: continuing ? previous.startedAt : now,
		seenAt: now,
		liveScore,
		needsMicroMotion
	};
};

/** True once enough live, consistent frames have been accumulated to run 1:N identification. */
export const kioskHoldReady = (hold: KioskHold): boolean =>
	hold.samples.length >= KIOSK_PROBE_FRAMES && !hold.needsMicroMotion;

/** Quality-weighted 512-d fused probe vector from the accumulated frames. */
export const fusedKioskProbe = (hold: KioskHold): number[] =>
	weightedMeanEmbedding(hold.samples.map((s) => ({ embedding: s.embedding, quality: s.quality })));

export const kioskHoldProgress = (hold: KioskHold | null): number =>
	hold === null ? 0 : Math.min(1, hold.samples.length / KIOSK_PROBE_FRAMES);
