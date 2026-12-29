import type Human from '@vladmandic/human';
import { Effect, Schema } from 'effect';
import {
	estimateSimilarityTransform,
	type FivePoints,
	type Point3D,
	type SimilarityTransform
} from '../../service/face_enrollment/+service.js';
import {
	ARCFACE_INPUT_SIZE,
	KIOSK_ANALYSE_HEIGHT,
	KIOSK_ANALYSE_WIDTH,
	KIOSK_CAPTURE_HEIGHT,
	KIOSK_CAPTURE_WIDTH,
	KIOSK_DETECTOR_SCALE,
	KIOSK_MIN_FACE_PX,
	KIOSK_MODEL_BASE,
	KIOSK_REQUIRED_MODELS
} from './config.js';

export type FaceCandidate = Readonly<{
	readonly box?: readonly [number, number, number, number] | undefined;
	readonly score: number;
	readonly mesh?: readonly Point3D[] | undefined;
	/** Head pose in radians, from the 468-pt 3D FaceMesh. */
	readonly rotation?:
		Readonly<{ angle: Readonly<{ yaw: number; pitch: number; roll: number }> }> | null | undefined;
}>;

/**
 * Human runs detector + 468-pt 3D FaceMesh only (no weak `faceres` descriptor).
 * Recognition runs via InsightFace ArcFace ResNet-50 (`arcface.ts`) over canonical 5-point aligned
 * 112x112 crops extracted from the mesh.
 */
const engineConfig = (backend: 'webgl' | 'wasm') => ({
	backend,
	modelBasePath: KIOSK_MODEL_BASE,
	debug: false,
	warmup: 'none' as const,
	cacheModels: true,
	async: false,
	filter: { enabled: false },
	face: {
		enabled: true,
		detector: {
			modelPath: 'blazeface.json',
			rotation: false,
			maxDetected: 3,
			minConfidence: 0.3,
			minSize: KIOSK_MIN_FACE_PX,
			scale: KIOSK_DETECTOR_SCALE,
			skipFrames: 0,
			skipTime: 0
		},
		description: { enabled: false },
		antispoof: { enabled: false },
		iris: { enabled: false },
		mesh: { enabled: true, modelPath: 'facemesh.json' },
		liveness: { enabled: false },
		emotion: { enabled: false },
		attention: { enabled: false },
		gear: { enabled: false }
	},
	hand: { enabled: false },
	body: { enabled: false },
	object: { enabled: false },
	gesture: { enabled: false }
});

export class FaceUnavailable extends Schema.TaggedError<FaceUnavailable>()('FaceUnavailable', {
	message: Schema.String
}) {}

class CameraUnavailable extends Schema.TaggedError<CameraUnavailable>()('CameraUnavailable', {
	message: Schema.String
}) {}

export const warmFaceEngine = (): Effect.Effect<Human, FaceUnavailable> => {
	const boot = Effect.fnUntraced(function* (backend: 'webgl' | 'wasm') {
		const { default: HumanEngine } = yield* Effect.tryPromise({
			try: () => import('@vladmandic/human'),
			catch: (cause) => new FaceUnavailable({ message: String(cause) })
		});
		const engine = new HumanEngine(engineConfig(backend));
		return yield* Effect.gen(function* () {
			yield* Effect.tryPromise({
				try: (signal) =>
					engine.load().then(() => {
						if (signal.aborted) engine.reset();
					}),
				catch: (cause) => new FaceUnavailable({ message: String(cause) })
			});
			if (missingFaceModels(engine).length === 0)
				yield* Effect.tryPromise({
					try: (signal) =>
						engine.warmup({ warmup: 'face' }).then(() => {
							if (signal.aborted) engine.reset();
						}),
					catch: (cause) => new FaceUnavailable({ message: String(cause) })
				});
			return engine;
		}).pipe(Effect.onError(() => Effect.sync(() => engine.reset())));
	});
	return boot('webgl').pipe(Effect.catch(() => boot('wasm')));
};

export const missingFaceModels = (engine: Human): string[] => {
	const loaded = new Set(engine.models.loaded());
	return KIOSK_REQUIRED_MODELS.filter((name) => !loaded.has(name));
};

export const openCamera = (
	facingMode: ConstrainDOMString
): Effect.Effect<MediaStream, CameraUnavailable> =>
	Effect.callback<MediaStream, CameraUnavailable>((resume, signal) => {
		navigator.mediaDevices
			.getUserMedia({
				video: {
					facingMode,
					width: { ideal: KIOSK_CAPTURE_WIDTH },
					height: { ideal: KIOSK_CAPTURE_HEIGHT }
				},
				audio: false
			})
			.then(
				(stream) => {
					if (signal.aborted) closeCamera(stream);
					else resume(Effect.succeed(stream));
				},
				(cause: unknown) => resume(Effect.fail(new CameraUnavailable({ message: String(cause) })))
			);
	});

export const closeCamera = (stream: MediaStream | null): void =>
	stream?.getTracks().forEach((track) => track.stop());

export const showStream = (node: HTMLVideoElement, stream: MediaStream | null): void => {
	if (node.srcObject !== stream) node.srcObject = stream;
	if (stream !== null)
		void node.play().catch((error: unknown) => {
			if (!(error instanceof DOMException && error.name === 'NotAllowedError'))
				console.warn('Video playback failed:', error);
		});
};

export const createAnalyseCanvas = (): HTMLCanvasElement => {
	const canvas = document.createElement('canvas');
	canvas.width = KIOSK_ANALYSE_WIDTH;
	canvas.height = KIOSK_ANALYSE_HEIGHT;
	return canvas;
};

export const unpaddedFaceBox = (
	box: readonly [number, number, number, number]
): [number, number, number, number] => {
	const [x, y, width, height] = box;
	const faceWidth = width / KIOSK_DETECTOR_SCALE;
	const faceHeight = height / KIOSK_DETECTOR_SCALE;
	return [x + (width - faceWidth) / 2, y + (height - faceHeight) / 2, faceWidth, faceHeight];
};

export const drawVideoFrame = (video: HTMLVideoElement, canvas: HTMLCanvasElement): boolean => {
	if (video.readyState < 2 || video.videoWidth === 0) return false;
	const ctx = canvas.getContext('2d', { willReadFrequently: true });
	if (ctx === null) return false;
	const shrink = Math.min(
		KIOSK_ANALYSE_WIDTH / video.videoWidth,
		KIOSK_ANALYSE_HEIGHT / video.videoHeight,
		1
	);
	const targetWidth = Math.max(1, Math.round(video.videoWidth * shrink));
	const targetHeight = Math.max(1, Math.round(video.videoHeight * shrink));
	if (canvas.width !== targetWidth) canvas.width = targetWidth;
	if (canvas.height !== targetHeight) canvas.height = targetHeight;
	ctx.drawImage(video, 0, 0, targetWidth, targetHeight);
	return true;
};

/** Extract 5 canonical ArcFace points from Human/MediaPipe's 468-point FaceMesh. */
const fivePointsFromMesh = (mesh: readonly Point3D[]): FivePoints | null => {
	if (mesh.length < 468) return null;
	const p = (idx: number): Point3D | undefined => mesh[idx];
	const lOut = p(33),
		lIn = p(133),
		rIn = p(362),
		rOut = p(263),
		nose = p(1),
		lMouth = p(61),
		rMouth = p(291);
	if (
		lOut === undefined ||
		lIn === undefined ||
		rIn === undefined ||
		rOut === undefined ||
		nose === undefined ||
		lMouth === undefined ||
		rMouth === undefined
	)
		return null;
	const leftEye: readonly [number, number] = [(lOut[0] + lIn[0]) / 2, (lOut[1] + lIn[1]) / 2];
	const rightEye: readonly [number, number] = [(rIn[0] + rOut[0]) / 2, (rIn[1] + rOut[1]) / 2];
	const orderedEyes =
		leftEye[0] <= rightEye[0] ? ([leftEye, rightEye] as const) : ([rightEye, leftEye] as const);
	const lm: readonly [number, number] = [lMouth[0], lMouth[1]];
	const rm: readonly [number, number] = [rMouth[0], rMouth[1]];
	const orderedMouth = lm[0] <= rm[0] ? ([lm, rm] as const) : ([rm, lm] as const);
	return [orderedEyes[0], orderedEyes[1], [nose[0], nose[1]], orderedMouth[0], orderedMouth[1]];
};

/** Bilinear warp from a source RGBA buffer into a canonical 112x112 RGBA aligned face crop. */
const warpFace112 = (
	srcRgba: Uint8ClampedArray,
	srcWidth: number,
	srcHeight: number,
	transform: SimilarityTransform
): Uint8ClampedArray => {
	const size = ARCFACE_INPUT_SIZE;
	const out = new Uint8ClampedArray(size * size * 4);
	const det = transform.a * transform.a + transform.b * transform.b;
	const ia = transform.a / det;
	const ib = -transform.b / det;
	const maxX = srcWidth - 1;
	const maxY = srcHeight - 1;

	for (let y = 0; y < size; y += 1) {
		const dy = y - transform.ty;
		for (let x = 0; x < size; x += 1) {
			const dx = x - transform.tx;
			const sx = ia * dx - ib * dy;
			const sy = ib * dx + ia * dy;
			const dstIdx = (y * size + x) * 4;
			const cx = Math.max(0, Math.min(maxX, sx));
			const cy = Math.max(0, Math.min(maxY, sy));
			const x0 = Math.floor(cx);
			const y0 = Math.floor(cy);
			const x1 = Math.min(maxX, x0 + 1);
			const y1 = Math.min(maxY, y0 + 1);
			const fx = cx - x0;
			const fy = cy - y0;
			const w00 = (1 - fx) * (1 - fy);
			const w10 = fx * (1 - fy);
			const w01 = (1 - fx) * fy;
			const w11 = fx * fy;
			const i00 = (y0 * srcWidth + x0) * 4;
			const i10 = (y0 * srcWidth + x1) * 4;
			const i01 = (y1 * srcWidth + x0) * 4;
			const i11 = (y1 * srcWidth + x1) * 4;

			for (let channel = 0; channel < 3; channel += 1)
				out[dstIdx + channel] = Math.round(
					(srcRgba[i00 + channel] ?? 0) * w00 +
						(srcRgba[i10 + channel] ?? 0) * w10 +
						(srcRgba[i01 + channel] ?? 0) * w01 +
						(srcRgba[i11 + channel] ?? 0) * w11
				);
			out[dstIdx + 3] = 255;
		}
	}
	return out;
};

/** Extract canonical 5-point Umeyama-aligned 112x112 RGBA crop from the analysed canvas. */
export const alignFaceFromCanvas = (
	canvas: HTMLCanvasElement,
	mesh: readonly Point3D[]
): Readonly<{ fivePoints: FivePoints; rawRgba112: Uint8ClampedArray }> | null => {
	const fivePoints = fivePointsFromMesh(mesh);
	if (fivePoints === null) return null;
	const transform = estimateSimilarityTransform(fivePoints);
	if (transform === null) return null;
	const ctx = canvas.getContext('2d', { willReadFrequently: true });
	if (ctx === null) return null;
	const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
	const rawRgba112 = warpFace112(imageData.data, canvas.width, canvas.height, transform);
	return { fivePoints, rawRgba112 };
};

export const largestFace = <T extends FaceCandidate>(faces: ReadonlyArray<T>): T | undefined => {
	let best: T | undefined;
	let bestSize = 0;
	for (const face of faces) {
		const size = (face.box?.[2] ?? 0) * (face.box?.[3] ?? 0);
		if (size > bestSize) {
			bestSize = size;
			best = face;
		}
	}
	return best;
};
