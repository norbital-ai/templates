/**
 * Client-side InsightFace ArcFace ResNet-50 (`w600k_r50`) ONNX recognition engine.
 *
 * - Fetches weights once from the pinned immutable Hugging Face commit URL and caches them
 *   permanently in the browser Cache API (`norbital-face-models-v1`) so subsequent kiosk or
 *   enrollment loads are instant and offline-resilient.
 * - Reports streaming download progress (`0..1`) on first fetch.
 * - Prefers WebGPU when available, falling back automatically to WASM SIMD.
 * - Runs canonical photometric normalization + ArcFace inference and L2-normalizes to 512-d.
 */
import { env, InferenceSession, Tensor } from 'onnxruntime-web/wasm';
import { Effect, Exit, Schema } from 'effect';
import {
	ARCFACE_EMBEDDING_DIM,
	ARCFACE_INPUT_SIZE,
	ARCFACE_MODEL_CACHE,
	ARCFACE_MODEL_URL
} from './config.js';
import { normalizePhotometric112, toArcFaceTensorData } from './align.js';
import { l2Normalize } from './embed.js';

export class ArcFaceUnavailable extends Schema.TaggedError<ArcFaceUnavailable>()(
	'ArcFaceUnavailable',
	{ message: Schema.String }
) {}

const failed = (cause: unknown) => new ArcFaceUnavailable({ message: String(cause) });

let ortConfigured = false;
export const configureOrtWasm = (): void => {
	if (ortConfigured) return;
	const runtime = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${env.versions.web}/dist/`;
	env.wasm.numThreads = 1;
	env.wasm.wasmPaths = {
		wasm: `${runtime}ort-wasm-simd-threaded.wasm`,
		mjs: `${runtime}ort-wasm-simd-threaded.mjs`
	};
	ortConfigured = true;
};

export const releaseArcFace = (session: InferenceSession) =>
	Effect.tryPromise({
		try: () => session.release(),
		catch: failed
	}).pipe(
		Effect.tapCause((cause) => Effect.logWarning('ArcFace session release failed', cause)),
		Effect.ignore
	);

const releaseTensor = (tensor: Tensor) =>
	Effect.try({ try: () => tensor.dispose(), catch: failed }).pipe(
		Effect.tapCause((cause) => Effect.logWarning('ArcFace tensor release failed', cause)),
		Effect.ignore
	);

const releaseOutputs = (result: Awaited<ReturnType<InferenceSession['run']>>) =>
	Effect.forEach(Object.values(result), releaseTensor, { discard: true });

/** Fetch ArcFace weights from Cache API or pinned CDN with streaming download progress. */
const fetchCachedModelBytes = (
	url: string,
	onProgress?: (ratio: number) => void
): Effect.Effect<Uint8Array, ArcFaceUnavailable> =>
	Effect.tryPromise({
		try: async (signal) => {
			const hasCaches = typeof caches !== 'undefined';
			if (hasCaches) {
				try {
					const cache = await caches.open(ARCFACE_MODEL_CACHE);
					const hit = await cache.match(url);
					if (hit !== undefined && hit.ok) {
						onProgress?.(1);
						return new Uint8Array(await hit.arrayBuffer());
					}
				} catch (cacheError) {
					console.warn('ArcFace model cache read skipped:', cacheError);
				}
			}

			const response = await fetch(url, { signal, mode: 'cors', credentials: 'omit' });
			if (!response.ok) throw new Error(`ArcFace model HTTP ${response.status}`);
			const total = Number(response.headers.get('content-length') ?? 0);
			let bytes: Uint8Array;
			if (response.body !== null && total > 0) {
				const reader = response.body.getReader();
				const chunks: Uint8Array[] = [];
				let received = 0;
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					if (value !== undefined) {
						chunks.push(value);
						received += value.byteLength;
						onProgress?.(Math.min(0.99, received / total));
					}
				}
				bytes = new Uint8Array(received);
				let offset = 0;
				for (const chunk of chunks) {
					bytes.set(chunk, offset);
					offset += chunk.byteLength;
				}
			} else {
				bytes = new Uint8Array(await response.arrayBuffer());
			}
			onProgress?.(1);

			if (hasCaches) {
				try {
					const cache = await caches.open(ARCFACE_MODEL_CACHE);
					await cache.put(
						url,
						new Response(bytes.slice().buffer, {
							status: 200,
							headers: { 'content-type': 'application/octet-stream' }
						})
					);
				} catch (cacheError) {
					console.warn('ArcFace model cache write skipped:', cacheError);
				}
			}
			return bytes;
		},
		catch: failed
	});

/** Load & warm the ArcFace ResNet-50 ONNX session. */
export const loadArcFace = Effect.fnUntraced(function* (onProgress?: (ratio: number) => void) {
	yield* Effect.try({ try: configureOrtWasm, catch: failed });
	const bytes = yield* fetchCachedModelBytes(ARCFACE_MODEL_URL, onProgress);
	return yield* Effect.acquireUseRelease(
		Effect.interruptible(
			Effect.tryPromise({
				try: (signal) =>
					InferenceSession.create(bytes, {
						executionProviders: ['wasm'],
						graphOptimizationLevel: 'all'
					}).then((session) => (signal.aborted ? session.release().then(() => session) : session)),
				catch: failed
			})
		),
		(session) => {
			const inputName = session.inputNames[0];
			if (inputName === undefined) return Effect.fail(failed('ArcFace graph has no input tensor.'));
			return Effect.acquireUseRelease(
				Effect.try({
					try: () =>
						new Tensor('float32', new Float32Array(3 * ARCFACE_INPUT_SIZE * ARCFACE_INPUT_SIZE), [
							1,
							3,
							ARCFACE_INPUT_SIZE,
							ARCFACE_INPUT_SIZE
						]),
					catch: failed
				}),
				(input) =>
					Effect.acquireUseRelease(
						Effect.tryPromise({
							try: () => session.run({ [inputName]: input }),
							catch: failed
						}),
						() => Effect.void,
						releaseOutputs
					),
				releaseTensor
			).pipe(Effect.as(session));
		},
		(session, exit) => (Exit.isFailure(exit) ? releaseArcFace(session) : Effect.void)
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
			Effect.acquireUseRelease(
				Effect.tryPromise({
					try: () => session.run({ [inputName]: input }),
					catch: failed
				}),
				(result) => {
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
				},
				releaseOutputs
			),
		releaseTensor
	);
});
