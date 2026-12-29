/// <reference lib="webworker" />
import { Effect, Schema } from 'effect';
import {
	parseBimConfig,
	type BimConfig,
	type ExtractedBimModel
} from '../../../service/bim_schema/+service.js';
import { createIfcStepStreamParser } from '../../../service/bim_step/+service.js';
import { messageOf } from '../../../lib/viewer/types.js';

declare const self: DedicatedWorkerGlobalScope;
const SLICE_BYTES = 4 * 1024 * 1024;

const BimConfigSchema = Schema.declare((u): u is BimConfig => parseBimConfig(u) !== null);

const TakeoffRequestSchema = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('extract-file'),
		file: Schema.instanceOf(File),
		config: Schema.optionalKey(BimConfigSchema)
	}),
	Schema.Struct({
		type: Schema.Literal('extract-url'),
		url: Schema.String,
		config: Schema.optionalKey(BimConfigSchema)
	})
]);

type TakeoffWorkerMessage =
	| {
			readonly type: 'progress';
			readonly percent: number;
			readonly bytesRead: number;
			readonly totalBytes: number;
			readonly rawAssets: number;
	  }
	| {
			readonly type: 'success';
			readonly extracted: ExtractedBimModel;
			readonly durationMs: number;
			readonly statementsScanned: number;
	  }
	| { readonly type: 'error'; readonly error: string };

class TakeoffStreamError extends Schema.TaggedError<TakeoffStreamError>()('TakeoffStreamError', {
	message: Schema.String
}) {}

const failed = (step: string) => (cause: unknown) =>
	new TakeoffStreamError({ message: `${step}: ${messageOf(cause)}` });

const post = (msg: TakeoffWorkerMessage) =>
	Effect.try({ try: () => self.postMessage(msg), catch: failed('post-message') });

type Parser = ReturnType<typeof createIfcStepStreamParser>;

const push = (parser: Parser, chunk: Uint8Array) =>
	Effect.try({ try: () => parser.push(chunk), catch: failed('parse-ifc') });

const progress = (parser: Parser, percent: number, bytesRead: number, totalBytes: number) =>
	post({
		type: 'progress',
		percent,
		bytesRead,
		totalBytes,
		rawAssets: parser.stats().raw_assets
	});

const finishParser = (parser: Parser, started: number) =>
	Effect.gen(function* () {
		const extracted = yield* Effect.try({ try: () => parser.finish(), catch: failed('parse-ifc') });
		yield* post({
			type: 'success',
			extracted,
			durationMs: Math.round(performance.now() - started),
			statementsScanned: parser.stats().statements_scanned
		});
	});

const extractFromFile = (file: File, config?: BimConfig) =>
	Effect.gen(function* () {
		const started = performance.now();
		const parser = createIfcStepStreamParser(config);
		const totalBytes = file.size;
		for (let offset = 0; offset < totalBytes;) {
			const end = Math.min(totalBytes, offset + SLICE_BYTES);
			const slice = file.slice(offset, end);
			const chunk = yield* Effect.tryPromise({
				try: () => slice.arrayBuffer(),
				catch: failed('read-local-ifc')
			});
			yield* push(parser, new Uint8Array(chunk));
			offset = end;
			yield* progress(
				parser,
				totalBytes > 0 ? Math.min(99, Math.round((offset / totalBytes) * 100)) : 99,
				offset,
				totalBytes
			);
		}
		yield* finishParser(parser, started);
	});

const extractFromUrl = (url: string, config?: BimConfig) =>
	Effect.gen(function* () {
		const started = performance.now();
		const response = yield* Effect.tryPromise({
			try: (signal) => fetch(url, { credentials: 'include', signal }),
			catch: failed('fetch-ifc')
		});
		if (!response.ok) {
			return yield* new TakeoffStreamError({
				message: `Unable to fetch IFC file (HTTP ${response.status}).`
			});
		}
		const parser = createIfcStepStreamParser(config);
		const reader = response.body?.getReader();
		if (reader === undefined) {
			const buf = new Uint8Array(
				yield* Effect.tryPromise({
					try: () => response.arrayBuffer(),
					catch: failed('read-remote-ifc')
				})
			);
			for (let offset = 0; offset < buf.byteLength; offset += SLICE_BYTES) {
				const end = Math.min(buf.byteLength, offset + SLICE_BYTES);
				yield* push(parser, buf.subarray(offset, end));
				yield* progress(
					parser,
					Math.min(99, Math.round((end / Math.max(1, buf.byteLength)) * 100)),
					end,
					buf.byteLength
				);
			}
			return yield* finishParser(parser, started);
		}
		const totalBytes = Number(response.headers.get('content-length') ?? '0') || 0;
		let bytesRead = 0;
		for (;;) {
			const next = yield* Effect.tryPromise({
				try: () => reader.read(),
				catch: failed('read-remote-ifc')
			});
			if (next.done) break;
			if (next.value.byteLength === 0) continue;
			yield* push(parser, next.value);
			bytesRead += next.value.byteLength;
			yield* progress(
				parser,
				totalBytes > 0 ? Math.min(99, Math.round((bytesRead / totalBytes) * 100)) : 50,
				bytesRead,
				totalBytes
			);
		}
		yield* finishParser(parser, started);
	});

const handleRequest = (req: typeof TakeoffRequestSchema.Type) =>
	(req.type === 'extract-file'
		? extractFromFile(req.file, req.config)
		: extractFromUrl(req.url, req.config)
	).pipe(
		Effect.catch((error) =>
			post({ type: 'error', error: error.message }).pipe(
				Effect.tapError((postError) =>
					Effect.logWarning('[IFC Takeoff] Failed to post the streaming error', postError)
				),
				Effect.ignore
			)
		)
	);

self.onmessage = (event: MessageEvent<unknown>) => {
	const decoded = Schema.decodeUnknownOption(TakeoffRequestSchema)(event.data);
	if (decoded._tag === 'None') {
		self.postMessage({
			type: 'error',
			error: 'Invalid IFC takeoff worker request.'
		} satisfies TakeoffWorkerMessage);
		return;
	}
	void Effect.runPromise(handleRequest(decoded.value));
};
self.onerror = () =>
	self.postMessage({
		type: 'error',
		error: 'IFC browser streaming worker crashed.'
	} satisfies TakeoffWorkerMessage);
