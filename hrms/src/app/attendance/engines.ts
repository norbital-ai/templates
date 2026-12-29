import type Human from '@vladmandic/human';
import type { MessageKey } from '@norbital-ai/fuselage';
import { Effect, Result, Schema } from 'effect';
import type {
	FivePoints,
	Point3D,
	QualityFailureReason
} from '../../service/face_enrollment/+service.js';
import {
	ARCFACE_INPUT_SIZE,
	QUALITY_MAX_CENTER_OFFSET,
	QUALITY_MAX_CLIPPED_RATIO,
	QUALITY_MAX_FACE_SHARE,
	QUALITY_MAX_LR_LUMA_DELTA,
	QUALITY_MAX_LUMA,
	QUALITY_MAX_ROLL_DEG,
	QUALITY_MIN_3D_DEPTH_RATIO,
	QUALITY_MIN_CONFIDENCE,
	QUALITY_MIN_EYE_OPENNESS,
	QUALITY_MIN_FACE_SHARE,
	QUALITY_MIN_IOD_PX,
	QUALITY_MIN_LUMA,
	QUALITY_MIN_SHARPNESS
} from './config.js';
import { loadAntiSpoof, scoreAntiSpoof } from './anti_spoof.js';
import { extractArcFaceEmbedding, loadArcFace, releaseSession } from './arcface.js';
import {
	alignFaceFromCanvas,
	createAnalyseCanvas,
	FaceUnavailable,
	missingFaceModels,
	unpaddedFaceBox,
	warmFaceEngine,
	type FaceCandidate
} from './face.js';
import { getErrorMessage } from '../../service/foundation/+service.js';

/** What the kiosk and the enrollment read a face with, and the two canvases they read it on. */
export type FaceEngines = Readonly<{
	human: Human;
	arcFace: Effect.Success<ReturnType<typeof loadArcFace>>;
	antiSpoof: Effect.Success<ReturnType<typeof loadAntiSpoof>>;
	analyse: HTMLCanvasElement;
	crop: HTMLCanvasElement;
}>;

/** The models this device could not load, by name. */
export class FaceModelsMissing extends Schema.TaggedError<FaceModelsMissing>()(
	'FaceModelsMissing',
	{ models: Schema.Array(Schema.String) }
) {}

/** Loads every model at once and releases them with the scope; `progress` follows the ArcFace download's bytes. */
export const loadFaceEngines = Effect.fnUntraced(function* (progress: (ratio: number) => void) {
	const { human, arcFace, antiSpoof } = yield* Effect.all(
		{
			human: Effect.acquireRelease(warmFaceEngine(), (human) => Effect.sync(() => human.reset()), {
				interruptible: true
			}),
			arcFace: Effect.result(
				Effect.acquireRelease(loadArcFace(progress), releaseSession, { interruptible: true })
			),
			antiSpoof: Effect.result(
				Effect.acquireRelease(loadAntiSpoof(), releaseSession, { interruptible: true })
			)
		},
		{ concurrency: 'unbounded' }
	);
	const models = missingFaceModels(human);
	if (Result.isFailure(arcFace)) models.push('ArcFace-R50');
	if (Result.isFailure(antiSpoof)) models.push('MiniFASNet');
	if (Result.isFailure(arcFace) || Result.isFailure(antiSpoof) || models.length > 0)
		return yield* new FaceModelsMissing({ models });
	const crop = document.createElement('canvas');
	crop.width = crop.height = 80;
	const engines: FaceEngines = {
		human,
		arcFace: arcFace.success,
		antiSpoof: antiSpoof.success,
		analyse: createAnalyseCanvas(),
		crop
	};
	return engines;
});

/** The faces on the analysed frame. */
export const detectFaces = ({ human, analyse }: FaceEngines) =>
	Effect.tryPromise({
		try: (signal) =>
			human.detect(analyse).then((result) => {
				if (signal.aborted) human.reset();
				return result.face;
			}),
		catch: (cause) => new FaceUnavailable({ message: getErrorMessage(cause) })
	});

const dist2 = (a: Point3D, b: Point3D): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

const eyeOpennessFromMesh = (mesh: readonly Point3D[]): number => {
	if (mesh.length < 468) return 0;
	const ear = (outIdx: number, inIdx: number, topIdx: number, botIdx: number): number => {
		const o = mesh[outIdx],
			i = mesh[inIdx],
			t = mesh[topIdx],
			b = mesh[botIdx];
		if (!o || !i || !t || !b) return 0;
		const w = dist2(o, i);
		return w > 1 ? dist2(t, b) / w : 0;
	};
	return Math.min(ear(33, 133, 159, 145), ear(362, 263, 386, 374));
};

const faceDepthRatioFromMesh = (mesh: readonly Point3D[]): number => {
	const nose = mesh[1],
		leftCheek = mesh[234],
		rightCheek = mesh[454];
	if (!nose || !leftCheek || !rightCheek) return 0;
	const cheekSpan = Math.hypot(rightCheek[0] - leftCheek[0], rightCheek[1] - leftCheek[1]);
	if (cheekSpan < 1) return 0;
	const cheekZ = ((leftCheek[2] ?? 0) + (rightCheek[2] ?? 0)) / 2;
	return Math.abs(cheekZ - (nose[2] ?? 0)) / cheekSpan;
};

type FaceQualityAssessment =
	| Readonly<{ ok: true; qualityScore: number }>
	| Readonly<{ ok: false; reason: QualityFailureReason }>;

const measureCropMetrics = (rawRgba112: Uint8ClampedArray) => {
	const size = ARCFACE_INPUT_SIZE;
	const gray = new Float32Array(size * size);
	let sumLuma = 0;
	let clipped = 0;
	let leftLuma = 0,
		leftCount = 0;
	let rightLuma = 0,
		rightCount = 0;
	let roiCount = 0;

	for (let y = 0; y < size; y += 1) {
		for (let x = 0; x < size; x += 1) {
			const i = (y * size + x) * 4;
			const l =
				0.299 * (rawRgba112[i] ?? 0) +
				0.587 * (rawRgba112[i + 1] ?? 0) +
				0.114 * (rawRgba112[i + 2] ?? 0);
			gray[y * size + x] = l;
			if (x >= 16 && x < 96 && y >= 16 && y < 96) {
				sumLuma += l;
				roiCount += 1;
				if (l < 12 || l > 245) clipped += 1;
				if (x < 56) {
					leftLuma += l;
					leftCount += 1;
				} else {
					rightLuma += l;
					rightCount += 1;
				}
			}
		}
	}

	let lapSum = 0;
	let lapSqSum = 0;
	let lapCount = 0;
	for (let y = 18; y < 94; y += 1) {
		for (let x = 18; x < 94; x += 1) {
			const c = gray[y * size + x] ?? 0;
			const lap =
				(gray[(y - 1) * size + x] ?? c) +
				(gray[(y + 1) * size + x] ?? c) +
				(gray[y * size + (x - 1)] ?? c) +
				(gray[y * size + (x + 1)] ?? c) -
				4 * c;
			lapSum += lap;
			lapSqSum += lap * lap;
			lapCount += 1;
		}
	}
	const meanLap = lapCount > 0 ? lapSum / lapCount : 0;
	const sharpness = lapCount > 0 ? Math.max(0, lapSqSum / lapCount - meanLap * meanLap) : 0;
	const meanLuma = roiCount > 0 ? sumLuma / roiCount : 0;
	const clippedRatio = roiCount > 0 ? clipped / roiCount : 1;
	const lrLumaDelta =
		leftCount > 0 && rightCount > 0 ? Math.abs(leftLuma / leftCount - rightLuma / rightCount) : 0;
	return { sharpness, meanLuma, clippedRatio, lrLumaDelta };
};

const assessFaceQuality = (input: {
	readonly faceCount: number;
	readonly score: number;
	readonly box: readonly [number, number, number, number];
	readonly imageWidth: number;
	readonly imageHeight: number;
	readonly fivePoints: FivePoints;
	readonly mesh: readonly Point3D[];
	readonly rollDeg: number;
	readonly rawRgba112: Uint8ClampedArray;
	readonly angled?: boolean;
}): FaceQualityAssessment => {
	const iodPx = Math.hypot(
		input.fivePoints[1][0] - input.fivePoints[0][0],
		input.fivePoints[1][1] - input.fivePoints[0][1]
	);
	const [bx, by, bw, bh] = input.box;
	const minDim = Math.max(1, Math.min(input.imageWidth, input.imageHeight));
	const faceShare = bh / minDim;
	const cx = (bx + bw / 2) / Math.max(1, input.imageWidth) - 0.5;
	const cy = (by + bh / 2) / Math.max(1, input.imageHeight) - 0.5;
	const centerOffset = Math.hypot(cx, cy);

	const fail = (reason: QualityFailureReason) => ({ ok: false, reason }) as const;
	if (input.faceCount === 0) return fail('no_face');
	if (input.faceCount > 1) return fail('multiple_faces');
	if (input.score < QUALITY_MIN_CONFIDENCE) return fail('low_confidence');
	if (iodPx < QUALITY_MIN_IOD_PX || faceShare < QUALITY_MIN_FACE_SHARE) return fail('too_far');
	if (faceShare > QUALITY_MAX_FACE_SHARE) return fail('too_close');
	if (centerOffset > QUALITY_MAX_CENTER_OFFSET) return fail('off_center');
	if (Math.abs(input.rollDeg) > QUALITY_MAX_ROLL_DEG) return fail('tilted_head');
	const crop = measureCropMetrics(input.rawRgba112);
	if (crop.sharpness < QUALITY_MIN_SHARPNESS) return fail('blurry');
	if (crop.meanLuma < QUALITY_MIN_LUMA) return fail('too_dark');
	if (crop.meanLuma > QUALITY_MAX_LUMA || crop.clippedRatio > QUALITY_MAX_CLIPPED_RATIO)
		return fail('too_bright');
	const maxDelta = input.angled ? QUALITY_MAX_LR_LUMA_DELTA * 1.25 : QUALITY_MAX_LR_LUMA_DELTA;
	if (crop.lrLumaDelta > maxDelta) return fail('uneven_lighting');
	const minEar = input.angled ? QUALITY_MIN_EYE_OPENNESS * 0.75 : QUALITY_MIN_EYE_OPENNESS;
	if (eyeOpennessFromMesh(input.mesh) < minEar) return fail('eyes_occluded');
	if (faceDepthRatioFromMesh(input.mesh) < QUALITY_MIN_3D_DEPTH_RATIO) return fail('flat_surface');

	const sharpScore = Math.min(1, crop.sharpness / 180);
	const sizeScore = Math.min(1, iodPx / 95);
	const lumaScore = 1 - Math.min(1, Math.abs(crop.meanLuma - 132) / 90);
	const centerScore = 1 - Math.min(1, centerOffset / QUALITY_MAX_CENTER_OFFSET);
	const qualityScore =
		Math.round(
			(sharpScore * 0.4 + sizeScore * 0.25 + lumaScore * 0.2 + centerScore * 0.15) * 1000
		) / 1000;
	return { ok: true, qualityScore };
};

const degrees = (radians: number) => (radians * 180) / Math.PI;

/** One detected face, read: where it is, how it is turned, how live it looks and whose it is; or why it cannot be. */
export const readFace = Effect.fnUntraced(function* (
	{ arcFace, antiSpoof, analyse, crop }: FaceEngines,
	face: FaceCandidate & { readonly [Part in 'box' | 'mesh']: NonNullable<FaceCandidate[Part]> },
	faceCount: number,
	angled = false
) {
	const aligned = alignFaceFromCanvas(analyse, face.mesh);
	if (aligned === null) return { ok: false, reason: 'low_confidence' } as const;
	const box = unpaddedFaceBox(face.box);
	const { yaw, pitch, roll } = face.rotation?.angle ?? { yaw: 0, pitch: 0, roll: 0 };
	const quality = assessFaceQuality({
		faceCount,
		score: face.score,
		box,
		imageWidth: analyse.width,
		imageHeight: analyse.height,
		fivePoints: aligned.fivePoints,
		mesh: face.mesh,
		rollDeg: degrees(roll),
		rawRgba112: aligned.rawRgba112,
		angled
	});
	if (!quality.ok) return quality;
	return {
		ok: true,
		box,
		yaw,
		pitch,
		qualityScore: quality.qualityScore,
		liveScore: yield* scoreAntiSpoof(antiSpoof, analyse, box, crop),
		embedding: yield* extractArcFaceEmbedding(arcFace, aligned.rawRgba112)
	} as const;
});

/** What the kiosk and the enrollment both say of a face that cannot be read; each words the rest for its own moment. */
export const BLOCKER_TEXT = {
	multiple_faces: 'face.blocker_multiple_faces',
	low_confidence: 'face.blocker_center',
	off_center: 'face.blocker_center',
	too_close: 'face.blocker_too_close',
	tilted_head: 'face.blocker_level_head',
	blurry: 'face.blocker_blurry',
	too_dark: 'face.blocker_too_dark',
	too_bright: 'face.blocker_too_bright',
	uneven_lighting: 'face.blocker_uneven_lighting',
	eyes_occluded: 'face.blocker_eyes_occluded'
} as const satisfies Partial<Record<QualityFailureReason, MessageKey>>;
