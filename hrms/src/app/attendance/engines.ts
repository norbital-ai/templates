import type Human from '@vladmandic/human';
import type { MessageKey } from '@norbital-ai/fuselage';
import { Effect, Result, Schema } from 'effect';
import { assessFaceQuality, type QualityFailureReason } from './align.js';
import { loadAntiSpoof, releaseAntiSpoof, scoreAntiSpoof } from './anti_spoof.js';
import { extractArcFaceEmbedding, loadArcFace, releaseArcFace } from './arcface.js';
import {
	alignFaceFromCanvas,
	createAnalyseCanvas,
	FaceUnavailable,
	missingFaceModels,
	unpaddedFaceBox,
	warmFaceEngine,
	type FaceCandidate
} from './face.js';
import { getErrorMessage } from '../../lib/foundation.js';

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
				Effect.acquireRelease(loadArcFace(progress), releaseArcFace, { interruptible: true })
			),
			antiSpoof: Effect.result(
				Effect.acquireRelease(loadAntiSpoof(), releaseAntiSpoof, { interruptible: true })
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
