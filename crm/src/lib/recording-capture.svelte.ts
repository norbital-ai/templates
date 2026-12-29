import { Duration, Effect, Exit, Fiber, Result, Schedule, Schema, Scope } from 'effect';
import { async_action, fork } from '@norbital-ai/ui/effect';
import {
	buildRecordingFile,
	clearRecordingDraft,
	loadRecordingDraft,
	RecordingUnreadable,
	saveRecordingDraft,
	type DraftStoreFailed,
	type DraftStoreUnavailable,
	type PersistedRecording
} from './recording-store.js';

const CAPTURE_TYPES = [
	'audio/mp4',
	'audio/ogg;codecs=opus',
	'audio/webm;codecs=opus',
	'audio/webm'
];
const MAX_CAPTURE_BYTES = 19.5 * 1024 * 1024;

export class MeetingCaptureFailed extends Schema.TaggedError<MeetingCaptureFailed>()(
	'MeetingCaptureFailed',
	{
		message: Schema.String,
		cause: Schema.optional(Schema.Defect())
	}
) {}

/** Browser capture only. Scoped release owns microphone, recorder and elapsed-time schedule. */
const captureMeetingAudio = Effect.fn('Meeting.captureAudio')(
	(options: {
		denied: string;
		ready(recorder: MediaRecorder): void;
		tick(): void;
		chunk?(part: Blob): void;
	}) =>
		Effect.scoped(
			Effect.gen(function* () {
				const stream = yield* Effect.acquireRelease(
					Effect.tryPromise({
						try: (signal) =>
							navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
								if (signal.aborted) stream.getTracks().forEach((track) => track.stop());
								return stream;
							}),
						catch: (cause) => new MeetingCaptureFailed({ message: options.denied, cause })
					}),
					(stream) => Effect.sync(() => stream.getTracks().forEach((track) => track.stop()))
				);
				const recorder = yield* Effect.acquireRelease(
					Effect.try({
						try: () => {
							const mimeType =
								CAPTURE_TYPES.find((type) => MediaRecorder.isTypeSupported(type)) ?? '';
							return new MediaRecorder(stream, {
								...(mimeType ? { mimeType } : {}),
								audioBitsPerSecond: 32_000
							});
						},
						catch: (cause) => new MeetingCaptureFailed({ message: options.denied, cause })
					}),
					(recorder) =>
						Effect.sync(() => {
							recorder.ondataavailable = null;
							recorder.onstop = null;
							recorder.onerror = null;
							if (recorder.state !== 'inactive') recorder.stop();
						})
				);
				const parts: Blob[] = [];
				let size = 0;
				yield* Effect.sync(() => {
					if (recorder.state === 'recording') options.tick();
				}).pipe(
					Effect.repeat(Schedule.spaced('1 second')),
					Effect.delay('1 second'),
					Effect.forkScoped
				);
				yield* Effect.callback<void, MeetingCaptureFailed>((resume) => {
					recorder.ondataavailable = (event) => {
						if (event.data.size > 0) {
							parts.push(event.data);
							options.chunk?.(event.data);
						}
						size += event.data.size;
						if (size >= MAX_CAPTURE_BYTES && recorder.state === 'recording') recorder.stop();
					};
					recorder.onstop = () => resume(Effect.void);
					recorder.onerror = (event) =>
						resume(
							Effect.fail(new MeetingCaptureFailed({ message: options.denied, cause: event }))
						);
					const started = Result.try({
						try: () => {
							recorder.start(2_000);
							options.ready(recorder);
						},
						catch: (cause) => new MeetingCaptureFailed({ message: options.denied, cause })
					});
					if (Result.isFailure(started)) resume(Effect.fail(started.failure));
				});
				return { parts, mimeType: recorder.mimeType };
			})
		)
);

const durationFormatters = new Map<string, Intl.DurationFormat>();
function durationFormat(locale: string): Intl.DurationFormat {
	let fmt = durationFormatters.get(locale);
	if (fmt === undefined) {
		fmt = new Intl.DurationFormat(locale, { style: 'digital', hoursDisplay: 'auto' });
		durationFormatters.set(locale, fmt);
	}
	return fmt;
}

export const AUDIO_UPLOAD_KIND = {
	kind: 'file',
	accept: ['audio/*', 'video/*'],
	max: '20MiB',
	many: true
} as const;

export type CaptureState =
	| { readonly kind: 'idle' }
	| { readonly kind: 'draft'; readonly draft: PersistedRecording }
	| { readonly kind: 'starting'; readonly priorDraft: PersistedRecording | null }
	| {
			readonly kind: 'recording';
			readonly recorder: MediaRecorder;
			readonly seconds: number;
			readonly draft: PersistedRecording | null;
	  }
	| {
			readonly kind: 'paused';
			readonly recorder: MediaRecorder;
			readonly seconds: number;
			readonly draft: PersistedRecording | null;
	  }
	| { readonly kind: 'saving'; readonly draft: PersistedRecording | null }
	| { readonly kind: 'discarding' };

type CaptureSession = {
	discarded: boolean;
	readonly priorSegments: readonly (readonly Blob[])[];
};

export function createRecordingCapture(options: {
	readonly getLocale: () => string;
	readonly getStorageKey: () => string | null;
	readonly deniedMessage: () => string;
	readonly corruptedMessage: () => string;
	readonly emptyMessage: () => string;
}) {
	let state = $state<CaptureState>({ kind: 'idle' });
	let problem = $state<string | null>(null);
	let owner = $state.raw<Scope.Scope | undefined>(undefined);

	let activeParts: Blob[] = [];
	let activeMime = '';
	let startedAtIso = '';
	let activeSeconds = 0;
	let activeSession: CaptureSession | null = null;
	let activeCapture: Fiber.Fiber<PersistedRecording | null> | null = null;

	const clock = $derived(durationFormat(options.getLocale()));

	const savedDraft = $derived(
		state.kind === 'draft'
			? state.draft
			: state.kind === 'starting'
				? state.priorDraft
				: state.kind === 'recording' || state.kind === 'paused' || state.kind === 'saving'
					? state.draft
					: null
	);

	const isBusy = $derived(
		state.kind === 'starting' || state.kind === 'saving' || state.kind === 'discarding'
	);

	const isCapturing = $derived(state.kind === 'recording' || state.kind === 'paused');

	const reportStore = <A>(effect: Effect.Effect<A, DraftStoreUnavailable | DraftStoreFailed>) =>
		effect.pipe(
			Effect.catchTags({
				DraftStoreUnavailable: () => Effect.void,
				DraftStoreFailed: (error) =>
					Effect.sync(() => {
						problem = error.code === 'corrupted' ? options.corruptedMessage() : error.message;
					})
			})
		);

	const draftLoader = async_action((key: string) =>
		reportStore(
			loadRecordingDraft(key).pipe(
				Effect.tap((draft) =>
					Effect.sync(() => {
						if (options.getStorageKey() !== key) return;
						if (state.kind === 'idle' || state.kind === 'draft') {
							state = draft !== null ? { kind: 'draft', draft } : { kind: 'idle' };
						}
					})
				)
			)
		)
	);

	const persistCurrent = Effect.fnUntraced(function* (
		extraSegments: readonly (readonly Blob[])[],
		session: CaptureSession | null
	) {
		const key = options.getStorageKey();
		if (key === null || session?.discarded) return null;
		const segments = [...extraSegments, ...(activeParts.length > 0 ? [[...activeParts]] : [])];
		if (segments.length === 0) return null;
		const elapsedSeconds =
			session !== null
				? activeSeconds
				: state.kind === 'recording' || state.kind === 'paused'
					? state.seconds
					: state.kind === 'saving'
						? activeSeconds
						: (savedDraft?.elapsedSeconds ?? 0);
		const draft: PersistedRecording = {
			key,
			startedAt: startedAtIso || new Date().toISOString(),
			elapsedSeconds,
			mimeType: activeMime || savedDraft?.mimeType || 'audio/webm',
			segments,
			updatedAt: new Date().toISOString()
		};
		if (state.kind === 'recording' || state.kind === 'paused') {
			state = { ...state, draft };
		} else if (state.kind === 'idle' || state.kind === 'draft') {
			state = { kind: 'draft', draft };
		}
		yield* reportStore(saveRecordingDraft(draft));
		return session?.discarded ? null : draft;
	});

	function stopCapture(): Effect.Effect<PersistedRecording | null> {
		const recorder = state.kind === 'recording' || state.kind === 'paused' ? state.recorder : null;
		const pending = activeCapture;
		return Effect.gen(function* () {
			if (recorder !== null && recorder.state !== 'inactive') recorder.stop();
			if (pending === null) return null;
			const exit = yield* Fiber.await(pending);
			return Exit.isSuccess(exit) ? exit.value : null;
		});
	}

	function start(existing: PersistedRecording | null = null) {
		const scope = owner;
		const key = options.getStorageKey();
		if (scope === undefined || key === null || (state.kind !== 'idle' && state.kind !== 'draft'))
			return;
		problem = null;
		state = { kind: 'starting', priorDraft: existing };
		const priorSegments = existing?.segments ?? [];
		const baseSeconds = existing?.elapsedSeconds ?? 0;
		const session: CaptureSession = { discarded: false, priorSegments };
		activeSession = session;
		activeSeconds = baseSeconds;
		startedAtIso = existing?.startedAt ?? new Date().toISOString();
		activeParts = [];
		activeMime = existing?.mimeType ?? '';

		const capture = captureMeetingAudio({
			denied: options.deniedMessage(),
			ready: (next) => {
				if (session.discarded) {
					if (next.state !== 'inactive') next.stop();
					return;
				}
				activeMime = next.mimeType || activeMime || 'audio/webm';
				state = {
					kind: 'recording',
					recorder: next,
					seconds: baseSeconds,
					draft: existing
				};
			},
			tick: () => {
				if (!session.discarded && state.kind === 'recording') {
					activeSeconds += 1;
					state = { ...state, seconds: activeSeconds };
				}
			},
			chunk: (part) => {
				if (session.discarded) return;
				activeParts.push(part);
				fork(persistCurrent(priorSegments, session));
			}
		}).pipe(
			Effect.ensuring(
				Effect.sync(() => {
					if (session.discarded) return;
					if (state.kind === 'starting' || state.kind === 'recording' || state.kind === 'paused') {
						const restDraft = state.kind === 'starting' ? state.priorDraft : state.draft;
						state = restDraft !== null ? { kind: 'draft', draft: restDraft } : { kind: 'idle' };
					}
				})
			)
		);

		const operation = Effect.fn('RecordingCapture.record')(function* () {
			const audio = yield* capture;
			if (session.discarded) return null;
			activeMime = audio.mimeType || activeMime;
			if (audio.parts.length > 0) activeParts = [...audio.parts];
			return yield* persistCurrent(priorSegments, session);
		})().pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					problem = error.message;
					return null;
				})
			),
			Effect.ensuring(
				Effect.sync(() => {
					if (activeSession === session) {
						activeSession = null;
						activeCapture = null;
					}
				})
			)
		);

		fork(
			operation.pipe(
				Effect.forkIn(scope),
				Effect.tap((fiber) =>
					Effect.sync(() => {
						if (activeSession === session) activeCapture = fiber;
					})
				)
			)
		);
	}

	function pause() {
		if (state.kind !== 'recording' || state.recorder.state !== 'recording') return;
		state.recorder.pause();
		state = {
			kind: 'paused',
			recorder: state.recorder,
			seconds: state.seconds,
			draft: state.draft
		};
		fork(persistCurrent(activeSession?.priorSegments ?? [], activeSession));
	}

	function resume() {
		if (state.kind === 'paused' && state.recorder.state === 'paused') {
			state.recorder.resume();
			state = {
				kind: 'recording',
				recorder: state.recorder,
				seconds: state.seconds,
				draft: state.draft
			};
			return;
		}
		if (state.kind === 'draft') start(state.draft);
	}

	function discard() {
		if (state.kind === 'discarding' || state.kind === 'saving') return;
		const key = options.getStorageKey();
		if (activeSession !== null) activeSession.discarded = true;
		const stopping = stopCapture();
		state = { kind: 'discarding' };
		activeParts = [];
		fork(
			Effect.gen(function* () {
				yield* stopping;
				if (key !== null) yield* reportStore(clearRecordingDraft(key));
			}).pipe(
				Effect.ensuring(
					Effect.sync(() => {
						state = { kind: 'idle' };
						const currentKey = options.getStorageKey();
						if (currentKey !== null && currentKey !== key) draftLoader.run(currentKey);
					})
				)
			)
		);
	}

	function commit<E extends { readonly message: string }>(
		baseName: string,
		persist: (file: File, draft: PersistedRecording) => Effect.Effect<'committed' | 'keep_draft', E>
	) {
		const key = options.getStorageKey();
		if (
			owner === undefined ||
			key === null ||
			(state.kind !== 'draft' && state.kind !== 'recording' && state.kind !== 'paused')
		)
			return;
		problem = null;
		const elapsedSeconds =
			state.kind === 'recording' || state.kind === 'paused'
				? state.seconds
				: state.draft.elapsedSeconds;
		const priorDraft = state.draft;
		const stopping = stopCapture();
		state = { kind: 'saving', draft: priorDraft };
		fork(
			Effect.gen(function* () {
				const draft: PersistedRecording | null =
					(yield* stopping) ??
					priorDraft ??
					(activeParts.length > 0
						? {
								key,
								startedAt: startedAtIso || new Date().toISOString(),
								elapsedSeconds,
								mimeType: activeMime || 'audio/webm',
								segments: [[...activeParts]],
								updatedAt: new Date().toISOString()
							}
						: null);
				if (draft === null) {
					state = { kind: 'idle' };
					return;
				}
				state = { kind: 'saving', draft };
				const file = yield* buildRecordingFile(draft, baseName);
				const result = yield* persist(file, draft);
				if (result === 'keep_draft') {
					state = { kind: 'draft', draft };
					return;
				}
				yield* reportStore(clearRecordingDraft(key));
				activeParts = [];
				state = { kind: 'idle' };
			}),
			(error) => {
				problem =
					error instanceof RecordingUnreadable && error.code === 'empty'
						? options.emptyMessage()
						: error.message;
				const currentDraft = state.kind === 'saving' ? state.draft : savedDraft;
				state = currentDraft !== null ? { kind: 'draft', draft: currentDraft } : { kind: 'idle' };
			}
		);
	}

	return {
		get state() {
			return state;
		},
		get problem() {
			return problem;
		},
		set problem(value: string | null) {
			problem = value;
		},
		get savedDraft() {
			return savedDraft;
		},
		get isBusy() {
			return isBusy;
		},
		get isCapturing() {
			return isCapturing;
		},
		setScope(scope: Scope.Scope | undefined) {
			owner = scope;
		},
		formatDuration(seconds: number) {
			return clock.format(Duration.parts(Duration.seconds(seconds)));
		},
		load(key: string | null) {
			if (key === null) {
				draftLoader.cancel();
				return;
			}
			draftLoader.run(key);
		},
		cancelLoad() {
			draftLoader.cancel();
		},
		start,
		pause,
		resume,
		discard,
		commit
	};
}
