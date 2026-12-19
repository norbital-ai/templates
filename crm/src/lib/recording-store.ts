/**
 * Local IndexedDB store for unfinished audio recordings so users can pause, reload, or resume without losing captured audio.
 */

import { Effect, Schema, Semaphore } from 'effect';

const DB_NAME = 'norbital_hq_recordings';
const STORE_NAME = 'drafts';

const PersistedRecordingSchema = Schema.Struct({
	key: Schema.String,
	startedAt: Schema.String,
	elapsedSeconds: Schema.Number,
	mimeType: Schema.String,
	/** Each element is one contiguous MediaRecorder segment (one per browser session). */
	segments: Schema.Array(Schema.Array(Schema.instanceOf(Blob))),
	subject: Schema.optional(Schema.String),
	updatedAt: Schema.String
});
export type PersistedRecording = typeof PersistedRecordingSchema.Type;

/** This browser keeps no IndexedDB (a private window, a server render): drafts are not kept. */
export class DraftStoreUnavailable extends Schema.TaggedError<DraftStoreUnavailable>()(
	'DraftStoreUnavailable',
	{}
) {}
/** IndexedDB refused a read or a write, or a stored draft no longer decodes. */
export class DraftStoreFailed extends Schema.TaggedError<DraftStoreFailed>()('DraftStoreFailed', {
	code: Schema.optional(Schema.Literals(['corrupted'])),
	message: Schema.String
}) {}
/** The recorded audio could not be turned into one file. */
export class RecordingUnreadable extends Schema.TaggedError<RecordingUnreadable>()(
	'RecordingUnreadable',
	{
		code: Schema.optional(Schema.Literals(['empty'])),
		message: Schema.String
	}
) {}

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** Canonical IndexedDB draft key shared by activity creation forms and activity timelines. */
export function recordingDraftKey(scope: {
	readonly company?: string | null | undefined;
	readonly project_id?: string | null | undefined;
	readonly contact_id?: string | null | undefined;
}): string {
	return scope.project_id
		? `create:project:${scope.project_id}`
		: scope.contact_id
			? `create:contact:${scope.contact_id}`
			: `create:company:${scope.company ?? 'global'}`;
}

/** One connection per operation, closed when the operation ends (interrupted mid-open, it closes once open). */
const connection = Effect.acquireRelease(
	Effect.callback<IDBDatabase, DraftStoreUnavailable | DraftStoreFailed>((resume) => {
		if (typeof indexedDB === 'undefined') return resume(Effect.fail(new DraftStoreUnavailable()));
		const req = indexedDB.open(DB_NAME, 1);
		req.onupgradeneeded = () => {
			if (!req.result.objectStoreNames.contains(STORE_NAME))
				req.result.createObjectStore(STORE_NAME, { keyPath: 'key' });
		};
		req.onsuccess = () => resume(Effect.succeed(req.result));
		req.onerror = () =>
			resume(
				Effect.fail(
					new DraftStoreFailed({ message: messageOf(req.error ?? 'IndexedDB open failed') })
				)
			);
		return Effect.sync(() => {
			req.onsuccess = () => req.result.close();
		});
	}),
	(db) => Effect.sync(() => db.close())
);

/** Every draft read and write in this tab, from any form or meeting, runs one at a time in the order asked. */
const drafts = Semaphore.makeUnsafe(1);

/** One IndexedDB transaction over the drafts store, answering its request's result once the transaction commits. */
const transaction = <A>(
	mode: IDBTransactionMode,
	request: (store: IDBObjectStore) => IDBRequest<A>
) =>
	drafts.withPermits(1)(
		Effect.scoped(
			Effect.flatMap(connection, (db) =>
				Effect.callback<A, DraftStoreFailed>((resume) => {
					const tx = db.transaction(STORE_NAME, mode);
					const req = request(tx.objectStore(STORE_NAME));
					tx.oncomplete = () => resume(Effect.succeed(req.result));
					// a failed request aborts its transaction, so the abort reports every failure once
					tx.onabort = () =>
						resume(
							Effect.fail(
								new DraftStoreFailed({
									message: messageOf(tx.error ?? 'IndexedDB transaction aborted')
								})
							)
						);
				})
			)
		)
	);

/** The draft saved under `key`, or `null` when there is none. */
export const loadRecordingDraft = (key: string) =>
	transaction<unknown>('readonly', (store) => store.get(key)).pipe(
		Effect.flatMap((raw) =>
			raw === undefined
				? Effect.succeed(null)
				: Schema.decodeUnknownEffect(PersistedRecordingSchema)(raw).pipe(
						Effect.mapError(
							() =>
								new DraftStoreFailed({
									code: 'corrupted',
									message: 'Saved recording draft is corrupted.'
								})
						)
					)
		)
	);

export const saveRecordingDraft = (draft: PersistedRecording) =>
	transaction('readwrite', (store) => store.put(draft)).pipe(Effect.asVoid);

export const clearRecordingDraft = (key: string) =>
	transaction('readwrite', (store) => store.delete(key)).pipe(Effect.asVoid);

function encodeWav(channels: Float32Array[], sampleRate: number): Blob {
	const length = channels[0]?.length ?? 0;
	const buffer = new ArrayBuffer(44 + length * 2);
	const view = new DataView(buffer);
	const writeStr = (offset: number, value: string) => {
		for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
	};
	writeStr(0, 'RIFF');
	view.setUint32(4, 36 + length * 2, true);
	writeStr(8, 'WAVE');
	writeStr(12, 'fmt ');
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	writeStr(36, 'data');
	view.setUint32(40, length * 2, true);
	const mono = channels[0] ?? new Float32Array(0);
	let pos = 44;
	for (let i = 0; i < length; i++) {
		const sample = Math.max(-1, Math.min(1, mono[i] ?? 0));
		view.setInt16(pos, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
		pos += 2;
	}
	return new Blob([buffer], { type: 'audio/wav' });
}

const unreadable = (cause: unknown) => new RecordingUnreadable({ message: messageOf(cause) });

/**
 * Turns one or more recorded segments into one uploadable File. A single segment keeps its native compressed container;
 * multiple segments (when resumed across page reloads) are decoded and joined into a single mono WAV.
 */
export const buildRecordingFile = Effect.fnUntraced(function* (
	draft: Pick<PersistedRecording, 'segments' | 'mimeType'>,
	baseName: string
) {
	const nonEmpty = draft.segments.filter((seg) => seg.length > 0);
	const [only, ...later] = nonEmpty;
	if (only === undefined)
		return yield* new RecordingUnreadable({
			code: 'empty',
			message: 'No recorded audio available.'
		});
	if (later.length === 0) {
		const type = draft.mimeType.split(';')[0] || 'audio/webm';
		const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
		return new File([...only], `${baseName}.${ext}`, { type });
	}
	const audioCtx = yield* Effect.acquireRelease(
		Effect.sync(() => new window.AudioContext()),
		(opened) =>
			Effect.tryPromise({ try: () => opened.close(), catch: unreadable }).pipe(
				Effect.tapCause((cause) => Effect.logWarning('Recording decoder close failed', cause)),
				Effect.ignore
			)
	);
	const decoded = yield* Effect.forEach(
		nonEmpty,
		(parts) =>
			Effect.tryPromise({
				try: async () =>
					audioCtx.decodeAudioData(
						await new Blob([...parts], { type: draft.mimeType || 'audio/webm' }).arrayBuffer()
					),
				catch: unreadable
			}),
		{ concurrency: 'unbounded' }
	);
	const targetRate = 16_000;
	const totalSamples = decoded.reduce(
		(sum, buf) => sum + Math.ceil((buf.length * targetRate) / buf.sampleRate),
		0
	);
	const offline = new OfflineAudioContext(1, totalSamples, targetRate);
	let offset = 0;
	for (const buf of decoded) {
		const src = offline.createBufferSource();
		src.buffer = buf;
		src.connect(offline.destination);
		src.start(offset / targetRate);
		offset += Math.ceil((buf.length * targetRate) / buf.sampleRate);
	}
	const rendered = yield* Effect.tryPromise({
		try: () => offline.startRendering(),
		catch: unreadable
	});
	const wav = encodeWav([rendered.getChannelData(0)], targetRate);
	return new File([wav], `${baseName}.wav`, { type: 'audio/wav' });
}, Effect.scoped);
