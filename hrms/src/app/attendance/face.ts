import type Human from '@vladmandic/human';
import { Effect, Schema } from 'effect';
import {
	estimateSimilarityTransform,
	fivePointsFromMesh,
	warpFace112,
	type FivePoints,
	type Point3D
} from './align.js';
import {
	KIOSK_ANALYSE_HEIGHT,
	KIOSK_ANALYSE_WIDTH,
	KIOSK_CAPTURE_HEIGHT,
	KIOSK_CAPTURE_WIDTH,
	KIOSK_DETECTOR_SCALE,
	KIOSK_MIN_FACE_PX,
	KIOSK_MODEL_BASE,
	KIOSK_REQUIRED_MODELS
} from './config.js';
import type { FrameSize } from './silhouette.js';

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

export const drawVideoFrame = (
	video: HTMLVideoElement,
	canvas: HTMLCanvasElement,
	frame?: FrameSize
): boolean => {
	if (video.readyState < 2 || video.videoWidth === 0) return false;
	const ctx = canvas.getContext('2d', { willReadFrequently: true });
	if (ctx === null) return false;
	if (frame !== undefined) {
		const cover = Math.max(frame.width / video.videoWidth, frame.height / video.videoHeight);
		const width = frame.width / cover;
		const height = frame.height / cover;
		const shrink = Math.min(KIOSK_ANALYSE_WIDTH / width, KIOSK_ANALYSE_HEIGHT / height, 1);
		const targetWidth = Math.round(width * shrink);
		const targetHeight = Math.round(height * shrink);
		if (canvas.width !== targetWidth) canvas.width = targetWidth;
		if (canvas.height !== targetHeight) canvas.height = targetHeight;
		ctx.drawImage(
			video,
			(video.videoWidth - width) / 2,
			(video.videoHeight - height) / 2,
			width,
			height,
			0,
			0,
			canvas.width,
			canvas.height
		);
		return true;
	}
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
