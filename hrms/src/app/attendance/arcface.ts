/**
 * Client-side InsightFace ArcFace ResNet-50 (`w600k_r50`) ONNX recognition engine.
 *
 * - Fetches weights once from the pinned immutable Hugging Face commit URL and caches them
 *   permanently in the browser Cache API (`norbital-face-models-v1`) so subsequent kiosk or
 *   enrollment loads are instant and offline-resilient.
 * - Reports streaming download progress (`0..1`) on first fetch.
 * - Runs on the WASM SIMD backend.
 * - Runs canonical photometric normalization + ArcFace inference and L2-normalizes to 512-d.
 */
import { env, InferenceSession, Tensor } from 'onnxruntime-web/wasm';
import { Effect, Exit, Schema, Stream } from 'effect';
import {
	ARCFACE_EMBEDDING_DIM,
	ARCFACE_INPUT_SIZE,
	ARCFACE_MODEL_CACHE,
	ARCFACE_MODEL_URL
} from './config.js';
import { l2Normalize } from './embed.js';

const clamp255 = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

/**
 * Photometric normalization for cross-device, cross-lighting, and sweat/specular robustness:
 * 1. Clamped gray-world white balance (neutralizes laptop vs mobile ISP and warm/fluorescent tint).
 * 2. Soft-knee specular highlight compression (tames sweaty forehead / spectacle lens glare).
 * 3. Mild gamma + 4x4 tiled CLAHE luminance equalization (normalizes backlight and dim rooms).
 */
const normalizePhotometric112 = (rgba: Uint8ClampedArray): Uint8ClampedArray => {
	const size = ARCFACE_INPUT_SIZE;
	const pixels = size * size;
	let sumR = 0,
		sumG = 0,
		sumB = 0,
		count = 0;
	for (let y = 16; y < 96; y += 1) {
		for (let x = 16; x < 96; x += 1) {
			const i = (y * size + x) * 4;
			const r = rgba[i] ?? 0;
			const g = rgba[i + 1] ?? 0;
			const b = rgba[i + 2] ?? 0;
			if (r > 245 && g > 245 && b > 245) continue;
			sumR += r;
			sumG += g;
			sumB += b;
			count += 1;
		}
	}
	const avgR = count > 0 ? sumR / count : 128;
	const avgG = count > 0 ? sumG / count : 128;
	const avgB = count > 0 ? sumB / count : 128;
	const gray = (avgR + avgG + avgB) / 3;
	const clampGain = (g: number) => Math.max(0.78, Math.min(1.32, g));
	const gainR = avgR > 8 ? clampGain(gray / avgR) : 1;
	const gainG = avgG > 8 ? clampGain(gray / avgG) : 1;
	const gainB = avgB > 8 ? clampGain(gray / avgB) : 1;

	const balR = new Float32Array(pixels);
	const balG = new Float32Array(pixels);
	const balB = new Float32Array(pixels);
	const luma = new Uint8Array(pixels);
	const softKnee = (v: number): number => (v <= 220 ? v : 220 + (v - 220) * 0.45);
	for (let p = 0; p < pixels; p += 1) {
		const i = p * 4;
		const r = softKnee(Math.min(255, (rgba[i] ?? 0) * gainR));
		const g = softKnee(Math.min(255, (rgba[i + 1] ?? 0) * gainG));
		const b = softKnee(Math.min(255, (rgba[i + 2] ?? 0) * gainB));
		balR[p] = r;
		balG[p] = g;
		balB[p] = b;
		luma[p] = clamp255(0.299 * r + 0.587 * g + 0.114 * b);
	}

	const grid = 4;
	const tile = size / grid;
	const bins = 64;
	const binScale = bins / 256;
	const clipLimit = Math.max(2, Math.round((tile * tile * 2.2) / bins));
	const cdfs: Float32Array[] = [];
	for (let ty = 0; ty < grid; ty += 1) {
		for (let tx = 0; tx < grid; tx += 1) {
			const hist = new Int32Array(bins);
			for (let y = ty * tile; y < (ty + 1) * tile; y += 1) {
				for (let x = tx * tile; x < (tx + 1) * tile; x += 1) {
					const b = Math.min(bins - 1, Math.floor((luma[y * size + x] ?? 0) * binScale));
					hist[b] = (hist[b] ?? 0) + 1;
				}
			}
			let excess = 0;
			for (let b = 0; b < bins; b += 1) {
				const h = hist[b] ?? 0;
				if (h > clipLimit) {
					excess += h - clipLimit;
					hist[b] = clipLimit;
				}
			}
			const redist = excess / bins;
			const cdf = new Float32Array(bins);
			let acc = 0;
			const total = tile * tile;
			for (let b = 0; b < bins; b += 1) {
				acc += (hist[b] ?? 0) + redist;
				cdf[b] = (acc / total) * 255;
			}
			cdfs.push(cdf);
		}
	}

	const out = new Uint8ClampedArray(pixels * 4);
	for (let y = 0; y < size; y += 1) {
		const gy = (y + 0.5) / tile - 0.5;
		const ty0 = Math.max(0, Math.min(grid - 1, Math.floor(gy)));
		const ty1 = Math.min(grid - 1, ty0 + 1);
		const wy = Math.max(0, Math.min(1, gy - ty0));
		for (let x = 0; x < size; x += 1) {
			const gx = (x + 0.5) / tile - 0.5;
			const tx0 = Math.max(0, Math.min(grid - 1, Math.floor(gx)));
			const tx1 = Math.min(grid - 1, tx0 + 1);
			const wx = Math.max(0, Math.min(1, gx - tx0));
			const p = y * size + x;
			const yOrig = luma[p] ?? 0;
			const bin = Math.min(bins - 1, Math.floor(yOrig * binScale));
			const c00 = cdfs[ty0 * grid + tx0]?.[bin] ?? yOrig;
			const c10 = cdfs[ty0 * grid + tx1]?.[bin] ?? yOrig;
			const c01 = cdfs[ty1 * grid + tx0]?.[bin] ?? yOrig;
			const c11 = cdfs[ty1 * grid + tx1]?.[bin] ?? yOrig;
			const yEq = (c00 * (1 - wx) + c10 * wx) * (1 - wy) + (c01 * (1 - wx) + c11 * wx) * wy;
			const yTarget = yOrig * 0.65 + yEq * 0.35;
			const ratio = yOrig > 4 ? Math.max(0.65, Math.min(1.6, yTarget / yOrig)) : 1;
			const i = p * 4;
			out[i] = clamp255((balR[p] ?? 0) * ratio);
			out[i + 1] = clamp255((balG[p] ?? 0) * ratio);
			out[i + 2] = clamp255((balB[p] ?? 0) * ratio);
			out[i + 3] = 255;
		}
	}
	return out;
};

/** InsightFace ArcFace NCHW float32 RGB input normalized to [-1, 1]: `(pixel - 127.5) / 127.5`. */
const toArcFaceTensorData = (rgba112: Uint8ClampedArray): Float32Array => {
	const pixels = ARCFACE_INPUT_SIZE * ARCFACE_INPUT_SIZE;
	const data = new Float32Array(pixels * 3);
	for (let p = 0; p < pixels; p += 1) {
		const i = p * 4;
		data[p] = ((rgba112[i] ?? 0) - 127.5) / 127.5;
		data[pixels + p] = ((rgba112[i + 1] ?? 0) - 127.5) / 127.5;
		data[2 * pixels + p] = ((rgba112[i + 2] ?? 0) - 127.5) / 127.5;
	}
	return data;
};

class FaceModelUnavailable extends Schema.TaggedError<FaceModelUnavailable>()(
	'FaceModelUnavailable',
	{ message: Schema.String }
) {}

export const failed = (cause: unknown) => new FaceModelUnavailable({ message: String(cause) });

let ortConfigured = false;
const configureOrtWasm = (): void => {
	if (ortConfigured) return;
	const runtime = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${env.versions.web}/dist/`;
	env.wasm.numThreads = 1;
	env.wasm.wasmPaths = {
		wasm: `${runtime}ort-wasm-simd-threaded.wasm`,
		mjs: `${runtime}ort-wasm-simd-threaded.mjs`
	};
	ortConfigured = true;
};

export const releaseSession = (session: InferenceSession) =>
	Effect.tryPromise({
		try: () => session.release(),
		catch: failed
	}).pipe(
		Effect.tapCause((cause) => Effect.logWarning('Face model session release failed', cause)),
		Effect.ignore
	);

export const releaseTensor = (tensor: Tensor) =>
	Effect.try({ try: () => tensor.dispose(), catch: failed }).pipe(
		Effect.tapCause((cause) => Effect.logWarning('Face model tensor release failed', cause)),
		Effect.ignore
	);

/** Runs a model and hands its outputs to `read`, releasing them after. */
export const infer = <A, E>(
	session: InferenceSession,
	inputs: Record<string, Tensor>,
	read: (outputs: Awaited<ReturnType<InferenceSession['run']>>) => Effect.Effect<A, E>
) =>
	Effect.acquireUseRelease(
		Effect.tryPromise({ try: () => session.run(inputs), catch: failed }),
		read,
		(outputs) => Effect.forEach(Object.values(outputs), releaseTensor, { discard: true })
	);

/** A model opened on the WASM backend and run once on blank images, so the first face does not wait for it. */
export const openSession = Effect.fnUntraced(function* (
	create: (options: InferenceSession.SessionOptions) => Promise<InferenceSession>,
	size: number
) {
	yield* Effect.try({ try: configureOrtWasm, catch: failed });
	return yield* Effect.acquireUseRelease(
		Effect.interruptible(
			Effect.tryPromise({
				try: (signal) =>
					create({ executionProviders: ['wasm'], graphOptimizationLevel: 'all' }).then((session) =>
						signal.aborted ? session.release().then(() => session) : session
					),
				catch: failed
			})
		),
		(session) =>
			Effect.acquireUseRelease(
				Effect.try({
					try: () => new Tensor('float32', new Float32Array(3 * size * size), [1, 3, size, size]),
					catch: failed
				}),
				(blank) =>
					infer(
						session,
						Object.fromEntries(session.inputNames.map((name) => [name, blank])),
						() => Effect.void
					),
				releaseTensor
			).pipe(Effect.as(session)),
		(session, exit) => (Exit.isFailure(exit) ? releaseSession(session) : Effect.void)
	);
});

/** The weights the browser cache holds, if any; a cache it refuses is logged and skipped. */
const cachedModelBytes = (url: string) =>
	Effect.gen(function* () {
		if (typeof caches === 'undefined') return null;
		const cache = yield* Effect.tryPromise({
			try: () => caches.open(ARCFACE_MODEL_CACHE),
			catch: failed
		});
		const hit = yield* Effect.tryPromise({ try: () => cache.match(url), catch: failed });
		if (hit === undefined || !hit.ok) return null;
		return new Uint8Array(
			yield* Effect.tryPromise({ try: () => hit.arrayBuffer(), catch: failed })
		);
	}).pipe(
		Effect.catch((error) =>
			Effect.logWarning('ArcFace model cache read skipped', error).pipe(Effect.as(null))
		)
	);

/** Keeps the weights for the next load; a cache it refuses is logged and skipped. */
const cacheModelBytes = (url: string, bytes: Uint8Array) =>
	typeof caches === 'undefined'
		? Effect.void
		: Effect.tryPromise({ try: () => caches.open(ARCFACE_MODEL_CACHE), catch: failed }).pipe(
				Effect.flatMap((cache) =>
					Effect.tryPromise({
						try: () =>
							cache.put(
								url,
								new Response(bytes.slice().buffer, {
									status: 200,
									headers: { 'content-type': 'application/octet-stream' }
								})
							),
						catch: failed
					})
				),
				Effect.catch((error) => Effect.logWarning('ArcFace model cache write skipped', error))
			);

/** Downloads the weights from the pinned URL, reporting progress (`0..0.99`) while its length is known. */
const downloadModelBytes = (url: string, onProgress?: (ratio: number) => void) =>
	Effect.gen(function* () {
		const response = yield* Effect.tryPromise({
			try: (signal) => fetch(url, { signal, mode: 'cors', credentials: 'omit' }),
			catch: failed
		});
		if (!response.ok) return yield* Effect.fail(failed(`ArcFace model HTTP ${response.status}`));
		const total = Number(response.headers.get('content-length') ?? 0);
		const body = response.body;
		if (body === null || total <= 0)
			return new Uint8Array(
				yield* Effect.tryPromise({ try: () => response.arrayBuffer(), catch: failed })
			);
		const chunks = yield* Stream.fromReadableStream({ evaluate: () => body, onError: failed }).pipe(
			Stream.runFold(
				(): { readonly received: number; readonly chunks: Uint8Array[] } => ({
					received: 0,
					chunks: []
				}),
				(state, chunk: Uint8Array) => {
					state.chunks.push(chunk);
					const received = state.received + chunk.byteLength;
					onProgress?.(Math.min(0.99, received / total));
					return { received, chunks: state.chunks };
				}
			)
		);
		const bytes = new Uint8Array(chunks.received);
		let offset = 0;
		for (const chunk of chunks.chunks) {
			bytes.set(chunk, offset);
			offset += chunk.byteLength;
		}
		return bytes;
	});

/** ArcFace weights from the browser cache, else the pinned URL (then cached), with download progress. */
const fetchCachedModelBytes = (
	url: string,
	onProgress?: (ratio: number) => void
): Effect.Effect<Uint8Array, FaceModelUnavailable> =>
	Effect.gen(function* () {
		const cached = yield* cachedModelBytes(url);
		if (cached !== null) {
			onProgress?.(1);
			return cached;
		}
		const bytes = yield* downloadModelBytes(url, onProgress);
		onProgress?.(1);
		yield* cacheModelBytes(url, bytes);
		return bytes;
	});

/** Load & warm the ArcFace ResNet-50 ONNX session. */
export const loadArcFace = Effect.fnUntraced(function* (onProgress?: (ratio: number) => void) {
	const bytes = yield* fetchCachedModelBytes(ARCFACE_MODEL_URL, onProgress);
	return yield* openSession(
		(options) => InferenceSession.create(bytes, options),
		ARCFACE_INPUT_SIZE
	);
});

/** Extract a 512-d L2-normalized ArcFace embedding from a canonically aligned 112x112 RGBA crop. */
export const extractArcFaceEmbedding = Effect.fnUntraced(function* (
	session: InferenceSession,
	rawAlignedRgba112: Uint8ClampedArray
) {
	const inputName = session.inputNames[0];
	const outputName = session.outputNames[0];
	if (inputName === undefined || outputName === undefined) {
		return yield* Effect.fail(failed('ArcFace graph tensor names unavailable.'));
	}
	const normalized = normalizePhotometric112(rawAlignedRgba112);
	const tensorData = toArcFaceTensorData(normalized);
	return yield* Effect.acquireUseRelease(
		Effect.try({
			try: () => new Tensor('float32', tensorData, [1, 3, ARCFACE_INPUT_SIZE, ARCFACE_INPUT_SIZE]),
			catch: failed
		}),
		(input) =>
			infer(session, { [inputName]: input }, (result) => {
				const output = result[outputName];
				if (output === undefined) return Effect.fail(failed('ArcFace returned no embedding.'));
				const raw: number[] = [];
				for (let i = 0; i < output.data.length; i += 1) {
					raw.push(Number(output.data[i]));
				}
				const embedding = l2Normalize(raw);
				if (embedding.length !== ARCFACE_EMBEDDING_DIM) {
					return Effect.fail(
						failed(
							`ArcFace returned ${embedding.length} dimensions, expected ${ARCFACE_EMBEDDING_DIM}.`
						)
					);
				}
				return Effect.succeed(embedding);
			}),
		releaseTensor
	);
});
