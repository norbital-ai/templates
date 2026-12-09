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
): Effect.Effect<Uint8Array, ArcFaceUnavailable> =>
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
