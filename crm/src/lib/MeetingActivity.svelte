<script lang="ts">
	/**
	 * One meeting or recording activity. Once it has a recording, what was said (each recording's audio, speakers and
	 * transcript) reads beside what was made of it: the minutes, written from every transcript and again on demand once
	 * speakers are named, and the activity's own fields. `Action items` are the tasks it led to. A recording is captured
	 * here (pause and resume, kept in IndexedDB until it is saved) or uploaded, as many as the meeting has.
	 */
	import RunProgress from './RunProgress.svelte';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { FileRef, Id } from '@norbital-ai/fuselage';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { async_action, attach, fork, observe } from '@norbital-ai/ui/effect';
	import { Duration, Effect, Exit, Fiber, Scope, Semaphore } from 'effect';
	import { captureMeetingAudio } from './meeting-capture.js';
	import type { RecordSection, RecordView } from '@norbital-ai/ui';
	import {
		Badge,
		Button,
		Combobox,
		EmptyState,
		Form,
		Icon,
		ReadonlyMarkdown,
		RecordShell,
		RunStatus,
		Section,
		Show,
		Spinner,
		Table,
		confirm_action,
		notify_outcome,
		use_act
	} from '@norbital-ai/ui';
	import { Cluster, Inline, Scroll, Split, Stack } from '@norbital-ai/ui/layout';
	import { transcriptMarkdown, type Segment } from './ai.js';
	import MeetingVoices from './MeetingVoices.svelte';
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
	import { loadVoiceModel, VOICE_PROFILE_LIMIT, type VoiceModel } from './voice.js';

	let { view, ctx }: { view: RecordView<'activities'>; ctx: PageContext } = $props();
	const t = ctx.t;
	const clock = $derived(
		new Intl.DurationFormat(ctx.locale, { style: 'digital', hoursDisplay: 'auto' })
	);
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const isMeeting = $derived(record?.kind === 'meeting');
	const SCHEDULE = [
		'scheduled_start_at',
		'scheduled_end_at',
		'scheduled_start_on',
		'scheduled_end_on',
		'location',
		'attendees',
		'detail',
		'status',
		'calendar_notify'
	] as const;
	const calendar = $derived(isMeeting ? record?.$sync?.['google_calendar'] : undefined);

	const sections = $derived<RecordSection[]>([
		{
			name: 'meeting',
			icon: isMeeting ? 'lucide:video' : 'lucide:mic',
			title: t(isMeeting ? 'models.meetings.singular' : 'activities.choice.recording'),
			fields: isMeeting
				? ['subject', 'occurred_at', 'company', 'project_id']
				: ['subject', 'occurred_at', 'company', 'project_id', 'contact_id', 'detail']
		},
		...(isMeeting
			? [
					{
						name: 'schedule',
						icon: 'lucide:calendar-days',
						title: t('meetings.schedule'),
						fields: [...SCHEDULE]
					}
				]
			: [])
	]);

	const recordingsQuery = $derived(
		record === null
			? null
			: ctx.query({
					// fuselage-check:allow page-read-limit -- one meeting's recordings, each shown, and the minutes are written from all of them
					meeting_recordings: {
						where: { meeting: { eq: record.id } },
						fields: [
							'title',
							'audio',
							'transcription',
							'transcription_error',
							'segments',
							'revision'
						],
						order_by: { created_at: 'asc' },
						speakers: {
							fields: ['label', 'name', 'contact', 'voice_enrolled_at', 'revision'],
							order_by: { label: 'asc' },
							contact: { fields: ['full_name'] }
						}
					}
				})
	);

	const contactsQuery = $derived(
		record === null
			? null
			: ctx.query({
					contacts: {
						...(record.company ? { where: { company_id: { eq: record.company } } } : {}),
						fields: ['full_name'],
						order_by: { full_name: 'asc' },
						limit: 100
					}
				})
	);

	/**
	 * Read once for every recording on the page: each separated speaker with its contact's consent, and the consenting
	 * voice profiles compared (the customer's contacts; the most recently enrolled in the workspace without one).
	 */
	const voicesQuery = $derived(
		record === null
			? null
			: ctx.query({
					meeting_speakers: {
						where: { meeting: { eq: record.id }, recording: { is_null: false } },
						fields: ['label', 'recording', 'voice_enrolled_at', 'revision'],
						order_by: { label: 'asc' },
						limit: 500,
						contact: { fields: ['full_name', 'voice_consent_at'] }
					},
					contacts: {
						where: {
							voice_samples: { gt: 0 },
							voice_consent_at: { is_null: false },
							...(record.company ? { company_id: { eq: record.company } } : {})
						},
						fields: ['full_name', 'voice_embedding'],
						order_by: { voice_enrolled_at: 'desc' },
						limit: VOICE_PROFILE_LIMIT
					}
				})
	);
	const voicesByRecording = $derived(
		Map.groupBy(voicesQuery?.current?.meeting_speakers.rows ?? [], (speaker) => speaker.recording)
	);
	const voiceProfiles = $derived(
		(voicesQuery?.current?.contacts.rows ?? []).flatMap((p) =>
			p.voice_embedding == null
				? []
				: [{ id: p.id, name: p.full_name, embedding: p.voice_embedding }]
		)
	);
	/** Every consenting profile was read: only then may a voice be assigned without a person confirming it. */
	const voiceProfilesComplete = $derived(voicesQuery?.current?.contacts.next == null);

	type SpeakerRow = {
		readonly id: Id<'meeting_speakers'>;
		readonly label: string;
		readonly name: string | null;
		readonly contact: { readonly id: Id<'contacts'>; readonly full_name: string } | null;
		readonly revision: number;
	};

	type RecordingItem = {
		readonly id: Id<'meeting_recordings'>;
		readonly title: string;
		readonly audio: FileRef;
		readonly transcription: 'pending' | 'done' | 'failed' | 'unavailable';
		readonly transcription_error: string | null;
		readonly segments: readonly Segment[];
		readonly speakers: readonly SpeakerRow[];
		readonly revision: number;
	};

	const recordingItems = $derived.by((): readonly RecordingItem[] => {
		const list: RecordingItem[] = [];
		for (const rec of recordingsQuery?.current?.meeting_recordings.rows ?? []) {
			list.push({
				id: rec.id,
				title: rec.title ?? rec.audio.name,
				audio: rec.audio,
				transcription: rec.transcription,
				transcription_error: rec.transcription_error ?? null,
				segments: rec.segments ?? [],
				speakers: rec.speakers,
				revision: rec.revision
			});
		}
		return list;
	});

	const hasTranscribed = $derived(recordingItems.some((r) => r.transcription === 'done'));
	const anyTranscribing = $derived(recordingItems.some((r) => r.transcription === 'pending'));
	const readable = $derived(recordingItems.length > 0 || !!record?.notes);

	const notesRuns = observe(() =>
		record === null
			? null
			: ctx.runs('meeting_notes', {
					where: { input: { eq: { meeting: record.id } } },
					limit: 1
				})
	);
	const latestNotesRun = $derived(notesRuns.current?.rows[0] ?? null);
	const notesBusy = $derived(
		latestNotesRun?.status === 'queued' || latestNotesRun?.status === 'running'
	);

	const headerStatus = $derived(
		recordingItems.length === 0
			? t('meetings.no_recording_short')
			: anyTranscribing
				? t('meetings.step.transcribing')
				: notesBusy
					? t('meetings.notes_generating')
					: hasTranscribed
						? record?.notes
							? t('meetings.step.done')
							: t('meetings.minutes_ready')
						: t('meetings.step.failed')
	);

	/** Maps raw diarizer UUID/hash labels to readable `Speaker 1`, `Speaker 2`, etc. */
	function speakerLabels(speakers: readonly SpeakerRow[]): ReadonlyMap<string, string> {
		const map = new Map<string, string>();
		let n = 1;
		for (const s of speakers) {
			const opaque =
				/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(s.label) || /^[0-9a-f]{16,}$/i.test(s.label);
			map.set(s.label, opaque ? t('meetings.speaker_n', { n }) : s.label);
			n += 1;
		}
		return map;
	}

	function resolvedSpeakerNames(
		speakers: readonly SpeakerRow[],
		labelMap: ReadonlyMap<string, string>
	): Record<string, string> {
		return Object.fromEntries(
			speakers.map((s): [string, string] => [
				s.label,
				s.contact?.full_name ?? s.name ?? labelMap.get(s.label) ?? s.label
			])
		);
	}

	type CaptureState =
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
		| { readonly kind: 'uploading'; readonly priorDraft: PersistedRecording | null }
		| { readonly kind: 'discarding' };

	type CaptureSession = {
		discarded: boolean;
		readonly priorSegments: readonly (readonly Blob[])[];
	};

	let run = $state<string | null>(null);
	let captureState = $state<CaptureState>({ kind: 'idle' });
	let problem = $state<string | null>(null);
	let fileInput = $state<HTMLInputElement | null>(null);
	let activeParts: Blob[] = [];
	let activeMime = '';
	let startedAtIso = '';
	let activeSeconds = 0;
	let activeSession: CaptureSession | null = null;
	let activeCapture: Fiber.Fiber<PersistedRecording | null> | null = null;
	let owner = $state.raw<Scope.Scope | undefined>(undefined);
	const storageKey = $derived(record === null ? null : `activity:${record.id}`);
	const isBusy = $derived(
		captureState.kind === 'starting' ||
			captureState.kind === 'uploading' ||
			captureState.kind === 'discarding'
	);

	/** No IndexedDB here keeps no draft; a store that refuses says why. */
	const reportStore = <A,>(effect: Effect.Effect<A, DraftStoreUnavailable | DraftStoreFailed>) =>
		effect.pipe(
			Effect.catchTags({
				DraftStoreUnavailable: () => Effect.void,
				DraftStoreFailed: (error) =>
					Effect.sync(() => {
						problem =
							error.code === 'corrupted' ? t('errors.recording_draft_corrupted') : error.message;
					})
			})
		);

	const draftLoader = async_action((key: string) =>
		reportStore(
			loadRecordingDraft(key).pipe(
				Effect.tap((draft) =>
					Effect.sync(() => {
						if (storageKey !== key) return;
						if (captureState.kind === 'idle' || captureState.kind === 'draft')
							captureState = draft !== null ? { kind: 'draft', draft } : { kind: 'idle' };
					})
				)
			)
		)
	);

	watch(
		() => storageKey,
		(key) => {
			if (key === null) {
				draftLoader.cancel();
				return;
			}
			draftLoader.run(key);
			return () => draftLoader.cancel();
		}
	);

	/** The voice model, loaded on first use and shared by every recording on the page until it closes. */
	let voiceModel = $state.raw<VoiceModel | undefined>(undefined);
	const lifetime = attach(() =>
		Effect.gen(function* () {
			const scope = yield* Scope.Scope;
			owner = scope;
			const session = yield* Effect.cachedWithTTL(
				loadVoiceModel().pipe(Scope.provide(scope)),
				(exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero)
			);
			const inference = yield* Semaphore.make(1);
			voiceModel = (use) => inference.withPermits(1)(Effect.flatMap(session, use));
			yield* Effect.never;
		}).pipe(
			Effect.ensuring(
				Effect.sync(() => {
					owner = undefined;
					voiceModel = undefined;
				})
			)
		)
	);

	const act = use_act(ctx);

	function retryRecording(item: RecordingItem): void {
		act.run(
			ctx.act({
				'meeting_recordings.update': [
					{
						target: { id: item.id, revision: item.revision },
						set: { transcription: 'pending', transcription_error: null }
					}
				]
			})
		);
	}

	function deleteRecording(item: RecordingItem): void {
		fork(
			confirm_action({
				title: t('meetings.delete_recording_confirm'),
				confirm_label: t('meetings.delete_recording'),
				destructive: true
			}).pipe(
				Effect.map((yes) => {
					if (yes)
						act.run(
							ctx.act({
								'meeting_recordings.delete': [{ target: { id: item.id, revision: item.revision } }]
							})
						);
				})
			)
		);
	}

	function assignSpeakerContact(speaker: SpeakerRow, contactId: Id<'contacts'> | null): void {
		act.run(
			ctx.act({
				'meeting_speakers.update': [
					{
						target: { id: speaker.id, revision: speaker.revision },
						set: { contact: contactId }
					}
				]
			})
		);
	}

	function refreshMinutes(): void {
		if (record === null) return;
		const handle = ctx.run('meeting_notes', { meeting: record.id });
		run = handle.id;
		act.run(handle);
	}

	const persistMeetingDraft = Effect.fnUntraced(function* (
		extraSegments: readonly (readonly Blob[])[],
		session: CaptureSession | null
	) {
		if (storageKey === null || session?.discarded) return null;
		const segments = [...extraSegments, ...(activeParts.length > 0 ? [[...activeParts]] : [])];
		if (segments.length === 0) return null;
		const currentDraft =
			captureState.kind === 'draft'
				? captureState.draft
				: captureState.kind === 'recording' || captureState.kind === 'paused'
					? captureState.draft
					: captureState.kind === 'uploading'
						? captureState.priorDraft
						: null;
		const elapsedSeconds =
			session !== null
				? activeSeconds
				: captureState.kind === 'recording' || captureState.kind === 'paused'
					? captureState.seconds
					: captureState.kind === 'uploading'
						? activeSeconds
						: (currentDraft?.elapsedSeconds ?? 0);
		const draft: PersistedRecording = {
			key: storageKey,
			startedAt: startedAtIso || new Date().toISOString(),
			elapsedSeconds,
			mimeType: activeMime || currentDraft?.mimeType || 'audio/webm',
			segments,
			updatedAt: new Date().toISOString()
		};
		if (captureState.kind === 'recording' || captureState.kind === 'paused') {
			captureState = { ...captureState, draft };
		} else if (captureState.kind === 'idle' || captureState.kind === 'draft') {
			captureState = { kind: 'draft', draft };
		}
		yield* reportStore(saveRecordingDraft(draft));
		return session?.discarded ? null : draft;
	});

	function record_(existing: PersistedRecording | null = null): void {
		const meeting = record;
		const scope = owner;
		const key = storageKey;
		if (
			meeting === null ||
			scope === undefined ||
			key === null ||
			(captureState.kind !== 'idle' && captureState.kind !== 'draft')
		)
			return;
		problem = null;
		captureState = { kind: 'starting', priorDraft: existing };
		const priorSegments = existing?.segments ?? [];
		const baseSeconds = existing?.elapsedSeconds ?? 0;
		const session: CaptureSession = { discarded: false, priorSegments };
		activeSession = session;
		activeSeconds = baseSeconds;
		startedAtIso = existing?.startedAt ?? new Date().toISOString();
		activeParts = [];
		activeMime = existing?.mimeType ?? '';
		const capture = captureMeetingAudio({
			denied: t('meetings.mic_denied'),
			ready: (next) => {
				if (session.discarded) {
					if (next.state !== 'inactive') next.stop();
					return;
				}
				activeMime = next.mimeType || activeMime || 'audio/webm';
				captureState = {
					kind: 'recording',
					recorder: next,
					seconds: baseSeconds,
					draft: existing
				};
			},
			tick: () => {
				if (!session.discarded && captureState.kind === 'recording') {
					activeSeconds += 1;
					captureState = { ...captureState, seconds: activeSeconds };
				}
			},
			chunk: (part) => {
				if (session.discarded) return;
				activeParts.push(part);
				fork(persistMeetingDraft(priorSegments, session));
			}
		}).pipe(
			Effect.ensuring(
				Effect.sync(() => {
					if (session.discarded) return;
					if (
						captureState.kind === 'starting' ||
						captureState.kind === 'recording' ||
						captureState.kind === 'paused'
					) {
						const restDraft =
							captureState.kind === 'starting' ? captureState.priorDraft : captureState.draft;
						captureState =
							restDraft !== null ? { kind: 'draft', draft: restDraft } : { kind: 'idle' };
					}
				})
			)
		);
		const operation = Effect.fn('Meeting.recordCapture')(function* () {
			const audio = yield* capture;
			if (session.discarded) return null;
			activeMime = audio.mimeType || activeMime;
			if (audio.parts.length > 0) activeParts = [...audio.parts];
			return yield* persistMeetingDraft(priorSegments, session);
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

	function pause_(): void {
		if (captureState.kind === 'recording' && captureState.recorder.state === 'recording') {
			captureState.recorder.pause();
			captureState = {
				kind: 'paused',
				recorder: captureState.recorder,
				seconds: captureState.seconds,
				draft: captureState.draft
			};
			fork(persistMeetingDraft(activeSession?.priorSegments ?? [], activeSession));
		}
	}

	function resume_(): void {
		if (captureState.kind === 'paused' && captureState.recorder.state === 'paused') {
			captureState.recorder.resume();
			captureState = {
				kind: 'recording',
				recorder: captureState.recorder,
				seconds: captureState.seconds,
				draft: captureState.draft
			};
			return;
		}
		if (captureState.kind === 'draft') {
			record_(captureState.draft);
		}
	}

	/** Stops the live capture as it is now; the effect answers its last stored draft once that chunk is saved. */
	function stopCapture(): Effect.Effect<PersistedRecording | null> {
		const recorder =
			captureState.kind === 'recording' || captureState.kind === 'paused'
				? captureState.recorder
				: null;
		const pending = activeCapture;
		return Effect.gen(function* () {
			if (recorder !== null && recorder.state !== 'inactive') recorder.stop();
			if (pending === null) return null;
			const exit = yield* Fiber.await(pending);
			return Exit.isSuccess(exit) ? exit.value : null;
		});
	}

	function discard_(): void {
		if (captureState.kind === 'discarding' || captureState.kind === 'uploading') return;
		const key = storageKey;
		if (activeSession !== null) activeSession.discarded = true;
		const stopping = stopCapture();
		captureState = { kind: 'discarding' };
		activeParts = [];
		fork(
			Effect.gen(function* () {
				yield* stopping;
				if (key !== null) yield* reportStore(clearRecordingDraft(key));
			}).pipe(
				Effect.ensuring(
					Effect.sync(() => {
						captureState = { kind: 'idle' };
						if (storageKey !== key && storageKey !== null) draftLoader.run(storageKey);
					})
				)
			)
		);
	}

	function uploadFiles(files: readonly File[]): void {
		const meeting = record;
		if (
			meeting === null ||
			files.length === 0 ||
			(captureState.kind !== 'idle' && captureState.kind !== 'draft')
		)
			return;
		const priorDraft = captureState.kind === 'draft' ? captureState.draft : null;
		problem = null;
		captureState = { kind: 'uploading', priorDraft };
		fork(
			Effect.forEach(
				files,
				(file) =>
					ctx
						.upload(file, 'meeting_recordings.audio')
						.pipe(Effect.map((audio) => ({ meeting: meeting.id, title: file.name, audio }))),
				{ concurrency: 2 }
			).pipe(
				Effect.flatMap((rows) => ctx.act({ 'meeting_recordings.create': rows })),
				Effect.tap((outcome) =>
					Effect.sync(() => {
						if (outcome.kind === 'committed') return;
						notify_outcome(ctx, outcome);
						problem = t('meetings.failed');
					})
				),
				Effect.ensuring(
					Effect.sync(() => {
						captureState =
							priorDraft !== null ? { kind: 'draft', draft: priorDraft } : { kind: 'idle' };
					})
				)
			),
			(error) => {
				problem = error.message;
			}
		);
	}

	function save_(): void {
		const meeting = record;
		const key = storageKey;
		if (
			meeting === null ||
			key === null ||
			(captureState.kind !== 'draft' &&
				captureState.kind !== 'recording' &&
				captureState.kind !== 'paused')
		)
			return;
		problem = null;
		const elapsedSeconds =
			captureState.kind === 'recording' || captureState.kind === 'paused'
				? captureState.seconds
				: captureState.draft.elapsedSeconds;
		const priorDraft = captureState.draft;
		const stopping = stopCapture();
		captureState = { kind: 'uploading', priorDraft };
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
					captureState = { kind: 'idle' };
					return;
				}
				captureState = { kind: 'uploading', priorDraft: draft };
				const file = yield* buildRecordingFile(draft, meeting.subject || 'recording');
				const audio = yield* ctx.upload(file, 'meeting_recordings.audio');
				const outcome = yield* ctx.act({
					'meeting_recordings.create': [{ meeting: meeting.id, title: file.name, audio }]
				});
				if (outcome.kind !== 'committed') {
					notify_outcome(ctx, outcome);
					problem = t('meetings.failed');
					captureState = { kind: 'draft', draft };
					return;
				}
				yield* reportStore(clearRecordingDraft(key));
				activeParts = [];
				captureState = { kind: 'idle' };
			}),
			(error) => {
				problem =
					error instanceof RecordingUnreadable && error.code === 'empty'
						? t('errors.recording_empty')
						: error.message;
				const draft = captureState.kind === 'uploading' ? captureState.priorDraft : null;
				captureState = draft !== null ? { kind: 'draft', draft } : { kind: 'idle' };
			}
		);
	}

	const fields = $derived(
		isMeeting
			? ([
					'subject',
					'occurred_at',
					'company',
					'project_id',
					'scheduled_start_at',
					'scheduled_end_at',
					'scheduled_start_on',
					'scheduled_end_on',
					'location',
					'attendees',
					'detail',
					'status',
					'calendar_notify'
				] as const)
			: (['subject', 'occurred_at', 'company', 'project_id', 'contact_id', 'detail'] as const)
	);
</script>

{#snippet header()}
	<span class="w-44 max-w-full truncate text-meta" role="status">
		{#if calendar?.status === 'failed'}
			<span class="text-destructive" title={calendar.message}>{calendar.message}</span>
		{:else if calendar?.status === 'pending'}
			{t('meetings.calendar_saving')}
		{:else}
			{headerStatus}
		{/if}
	</span>
	{#if hasTranscribed && !notesBusy}
		<Button variant="outline" disabled={act.pending} onclick={refreshMinutes}>
			{t('meetings.refresh_minutes')}
		</Button>
	{/if}
	<RunProgress
		label={t('meetings.notes')}
		run={run ?? (notesBusy ? (latestNotesRun?.id ?? null) : null)}
	>
		{#if run !== null}
			<RunStatus {ctx} automation="meeting_notes" {run} />
		{:else if latestNotesRun !== null && notesBusy}
			<RunStatus {ctx} automation="meeting_notes" run={latestNotesRun.id} />
		{/if}
	</RunProgress>
{/snippet}

{#snippet recordings()}
	<Stack gap="md">
		<input
			bind:this={fileInput}
			type="file"
			accept="audio/*,video/*"
			multiple
			class="hidden"
			onchange={(event) => {
				const list = event.currentTarget.files;
				if (list && list.length > 0) {
					uploadFiles(Array.from(list));
					event.currentTarget.value = '';
				}
			}}
		/>
		<Section
			name="capture"
			icon="lucide:mic"
			title={t('activities.choice.recording')}
			problems={problem === null ? [] : [problem]}
			first
		>
			<Cluster gap="sm" align="center">
				{#if captureState.kind === 'draft'}
					<Button disabled={isBusy} onclick={resume_}>{t('meetings.resume')}</Button>
					<Button variant="outline" disabled={isBusy} onclick={save_}>
						{t('meetings.save_recording')}
					</Button>
					<Button variant="ghost" disabled={isBusy} onclick={discard_}>
						{t('meetings.discard')}
					</Button>
					<span class="text-sm tabular-nums" role="status">
						{t('meetings.paused')}
						{clock.format(Duration.parts(Duration.seconds(captureState.draft.elapsedSeconds)))}
					</span>
				{:else if captureState.kind === 'recording' || captureState.kind === 'paused'}
					{#if captureState.kind === 'paused'}
						<Button disabled={isBusy} onclick={resume_}>{t('meetings.resume')}</Button>
					{:else}
						<Button variant="outline" disabled={isBusy} onclick={pause_}>
							{t('meetings.pause')}
						</Button>
					{/if}
					<Button disabled={isBusy} onclick={save_}>
						{t('meetings.stop_and_save')}
					</Button>
					<Button variant="ghost" disabled={isBusy} onclick={discard_}>
						{t('meetings.discard')}
					</Button>
					<span class="text-sm tabular-nums" role="status">
						{t(captureState.kind === 'paused' ? 'meetings.paused' : 'meetings.recording')}
						{clock.format(Duration.parts(Duration.seconds(captureState.seconds)))}
					</span>
				{:else}
					<Button disabled={isBusy} onclick={() => record_(null)}>
						<Icon name="lucide:mic" class="mr-1.5 size-3.5" />
						{t('meetings.record_start')}
					</Button>
					<Button variant="outline" disabled={isBusy} onclick={() => fileInput?.click()}>
						<Icon name="lucide:upload" class="mr-1.5 size-3.5" />
						{t('meetings.upload_audio')}
					</Button>
				{/if}
				{#if captureState.kind === 'uploading'}<span class="text-meta" role="status">
						{t('meetings.uploading')}
					</span>{/if}
			</Cluster>
		</Section>

		{#each recordingItems as item (item.id)}
			{@const labelMap = speakerLabels(item.speakers)}
			{@const namesMap = resolvedSpeakerNames(item.speakers, labelMap)}
			{@const contacts = contactsQuery?.current?.contacts.rows ?? []}
			<Section name={`recording-${item.id}`} icon="lucide:audio-lines" title={item.title}>
				{#snippet trailing()}
					<Badge
						variant={item.transcription === 'done'
							? 'success'
							: item.transcription === 'failed' || item.transcription === 'unavailable'
								? 'destructive'
								: 'outline'}
					>
						{t(`models.meetings.fields.transcription.${item.transcription}`)}
					</Badge>
				{/snippet}
				{#snippet actions()}
					{#if item.transcription === 'failed'}
						<Button variant="outline" disabled={act.pending} onclick={() => retryRecording(item)}>
							{t('meetings.retry')}
						</Button>
					{/if}
					<Button
						variant="ghost"
						aria-label={t('meetings.delete_recording')}
						disabled={act.pending}
						onclick={() => deleteRecording(item)}
					>
						<Icon name="lucide:trash-2" class="size-3.5" />
					</Button>
				{/snippet}
				<Show
					{ctx}
					kind={{ kind: 'file', accept: ['audio/*', 'video/*'], max: '20MiB' }}
					value={item.audio}
				/>
				{#if item.transcription === 'pending'}
					<EmptyState variant="inset" title={t('meetings.transcribing')} />
				{:else if item.transcription === 'unavailable'}
					<EmptyState
						variant="inset"
						title={t('meetings.unavailable')}
						hint={item.transcription_error ?? t('meetings.unavailable_hint')}
					/>
				{:else if item.transcription === 'failed'}
					<EmptyState
						variant="inset"
						tone="danger"
						title={t('meetings.failed')}
						hint={item.transcription_error ?? ''}
					/>
				{:else if item.transcription === 'done'}
					{#if item.speakers.length > 0}
						{#if voiceModel !== undefined}
							<MeetingVoices
								{ctx}
								audio={item.audio}
								segments={item.segments}
								speakers={voicesByRecording.get(item.id) ?? []}
								known={voiceProfiles}
								knownComplete={voiceProfilesComplete}
								{voiceModel}
								{labelMap}
							/>
						{/if}
						<Cluster gap="sm" align="center">
							{#each item.speakers as sp (sp.id)}
								<Inline gap="xs" align="center">
									<span class="text-meta">{labelMap.get(sp.label) ?? sp.label}</span>
									<Combobox
										variant="ghost"
										clearable
										aria-label={labelMap.get(sp.label) ?? sp.label}
										placeholder={sp.name ?? t('meetings.pick_speaker')}
										value={sp.contact?.id ?? null}
										disabled={act.pending}
										options={contacts.map((c) => ({ value: c.id, label: c.full_name }))}
										on_change={(value) => assignSpeakerContact(sp, value ?? null)}
									/>
								</Inline>
							{/each}
						</Cluster>
					{/if}
					{#if item.segments.length === 0}
						<EmptyState variant="inset" title={t('meetings.no_speech')} />
					{:else}
						<ReadonlyMarkdown value={transcriptMarkdown(item.segments, namesMap)} />
					{/if}
				{/if}
			</Section>
		{/each}
	</Stack>
{/snippet}

{#snippet minutes()}
	<Stack gap="md">
		{#if record?.notes}
			<ReadonlyMarkdown value={record.notes} />
		{:else if anyTranscribing || notesBusy}
			<Cluster gap="sm" align="center" justify="center" class="py-10">
				<Spinner class="size-4" />
				<span class="text-sm text-muted-foreground">
					{t(anyTranscribing ? 'meetings.transcribing' : 'meetings.notes_generating')}
				</span>
			</Cluster>
		{:else if latestNotesRun?.status === 'failed'}
			<EmptyState
				variant="inset"
				tone="danger"
				title={t('meetings.failed')}
				hint={latestNotesRun.detail === 'summary'
					? (latestNotesRun.error?.code ?? '')
					: (latestNotesRun.error?.message ?? latestNotesRun.error?.code ?? '')}
			/>
		{:else}
			<EmptyState variant="inset" title={t('meetings.notes_empty')} />
		{/if}
	</Stack>
{/snippet}

{#snippet form(editing: boolean)}
	{#if record}
		<Form
			{ctx}
			of="activities"
			mode="update"
			readonly={!editing}
			id={record.id}
			{record}
			{fields}
			{sections}
			size="content"
		/>
	{/if}
{/snippet}

{#snippet said()}
	<Scroll name={t('meetings.recordings')} size="fill" inset>{@render recordings()}</Scroll>
{/snippet}

{#snippet madeOfIt()}
	<Scroll name={t('meetings.notes')} size="fill" inset>
		<Stack gap="lg">
			<Section name="minutes" icon="lucide:notebook-pen" title={t('meetings.notes')} first>
				{@render minutes()}
			</Section>
			{@render form(false)}
		</Stack>
	</Scroll>
{/snippet}

{#snippet actions()}
	{#if record}
		<Table
			{ctx}
			of="tasks"
			key="meeting-actions"
			where={{ meeting: { eq: record.id } }}
			toolbar={{ title: t('meetings.action_items'), new: false }}
			order_by={{ due_on: 'asc' }}
			columns={['subject', 'due_on', 'owner', 'status']}
		/>
	{/if}
{/snippet}

<div class="contents" {@attach lifetime}>
	{#if record === null}
		<RecordShell
			{ctx}
			of="activities"
			mode="create"
			values={view.mode === 'create' ? view.values : {}}
			{sections}
		/>
	{:else}
		<RecordShell
			{ctx}
			of="activities"
			id={record.id}
			subtitle={['occurred_at']}
			{fields}
			{sections}
			actions={header}
			tabs={[
				{
					name: 'actions',
					title: t('meetings.action_items'),
					icon: 'lucide:list-checks',
					body: actions
				}
			]}
		>
			{#snippet children(shown)}
				{#if readable && shown.mode !== 'edit'}
					<Split
						ratio="half"
						collapse="switch"
						collapse_at="compact"
						size="fill"
						start={said}
						end={madeOfIt}
						switch_labels={[t('meetings.recordings'), t('meetings.notes')]}
					/>
				{:else}
					{@const editing = shown.mode === 'edit'}
					<Stack gap="lg">
						{#if editing}{@render form(true)}{/if}
						<Section
							name="recordings"
							icon="lucide:mic"
							title={t('meetings.recordings')}
							first={!editing}
						>
							{@render recordings()}
						</Section>
						{#if !editing}{@render form(false)}{/if}
					</Stack>
				{/if}
			{/snippet}
		</RecordShell>
	{/if}
</div>
