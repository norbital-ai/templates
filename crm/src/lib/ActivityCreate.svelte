<script lang="ts">
	/**
	 * Typed-union activity creation flow:
	 * 1. Choose the activity type (`Recording`, `Manual notes`, or `Scheduled meeting`).
	 * 2. Show only that type's tailored form, with persistent pause/resume local audio capture
	 *    and multi-file audio upload for recordings (creating `meeting_recordings` child entities).
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { id_of, Instant, new_id } from '@norbital-ai/fuselage';
	import type { FormProps, InsertOf } from '@norbital-ai/ui';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { async_action, attach, fork } from '@norbital-ai/ui/effect';
	import { Duration, Effect, Exit, Fiber, Option, Schema, Scope } from 'effect';
	import {
		Alert,
		Button,
		Field,
		Form,
		Icon,
		Section,
		Surface,
		format,
		notify_outcome,
		open_record,
		toast
	} from '@norbital-ai/ui';
	import { Cluster, Grid, Stack } from '@norbital-ai/ui/layout';
	import type { ActivityKindChoice } from './activity-create.js';
	import { captureMeetingAudio } from './meeting-capture.js';
	import {
		buildRecordingFile,
		clearRecordingDraft,
		loadRecordingDraft,
		recordingDraftKey,
		saveRecordingDraft,
		type DraftStoreFailed,
		type DraftStoreUnavailable,
		type PersistedRecording
	} from './recording-store.js';

	type Outcome = Parameters<NonNullable<FormProps['on_outcome']>>[0];

	let {
		ctx,
		values = {},
		initial = undefined,
		on_done
	}: {
		ctx: PageContext;
		values?: Partial<InsertOf<'activities'>>;
		initial?: ActivityKindChoice | undefined;
		on_done?: (outcome: Outcome) => void;
	} = $props();

	const t = ctx.t;
	const storageKey = $derived(recordingDraftKey(values));
	let choice = $state<ActivityKindChoice | null | undefined>(undefined);
	const selectedChoice = $derived(choice === undefined ? (initial ?? null) : choice);

	let owner = $state.raw<Scope.Scope | undefined>(undefined);
	const lifetime = attach(() =>
		Effect.gen(function* () {
			owner = yield* Scope.Scope;
			yield* Effect.never;
		}).pipe(Effect.ensuring(Effect.sync(() => (owner = undefined))))
	);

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
		| { readonly kind: 'saving'; readonly draft: PersistedRecording | null }
		| { readonly kind: 'discarding' };

	type CaptureSession = {
		discarded: boolean;
		readonly priorSegments: readonly (readonly Blob[])[];
	};

	let captureState = $state<CaptureState>({ kind: 'idle' });
	let problem = $state<string | null>(null);
	let queuedFiles = $state<File[]>([]);
	let fileInput = $state<HTMLInputElement | null>(null);
	let activeParts: Blob[] = [];
	let activeMime = '';
	let startedAtIso = '';
	let activeSeconds = 0;
	let activeSession: CaptureSession | null = null;
	let activeCapture: Fiber.Fiber<PersistedRecording | null> | null = null;

	const savedDraft = $derived(
		captureState.kind === 'draft'
			? captureState.draft
			: captureState.kind === 'starting'
				? captureState.priorDraft
				: captureState.kind === 'recording' ||
					  captureState.kind === 'paused' ||
					  captureState.kind === 'saving'
					? captureState.draft
					: null
	);
	const isBusy = $derived(
		captureState.kind === 'starting' ||
			captureState.kind === 'saving' ||
			captureState.kind === 'discarding'
	);
	const isCapturing = $derived(captureState.kind === 'recording' || captureState.kind === 'paused');

	/** No IndexedDB here keeps no draft; a store that refuses says why. */
	const reportStore = <A,>(effect: Effect.Effect<A, DraftStoreUnavailable | DraftStoreFailed>) =>
		effect.pipe(
			Effect.catchTags({
				DraftStoreUnavailable: () => Effect.void,
				DraftStoreFailed: (error) =>
					Effect.sync(() => {
						problem = error.message;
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
			draftLoader.run(key);
			return () => draftLoader.cancel();
		}
	);

	const formatDuration = (secs: number) =>
		new Intl.DurationFormat(ctx.locale, { style: 'digital', hoursDisplay: 'auto' }).format(
			Duration.parts(Duration.seconds(secs))
		);

	const persistCurrent = Effect.fnUntraced(function* (
		extraSegments: readonly (readonly Blob[])[],
		session: CaptureSession | null
	) {
		if (session?.discarded) return null;
		const segments = [...extraSegments, ...(activeParts.length > 0 ? [[...activeParts]] : [])];
		if (segments.length === 0) return null;
		const elapsedSeconds =
			session !== null
				? activeSeconds
				: captureState.kind === 'recording' || captureState.kind === 'paused'
					? captureState.seconds
					: captureState.kind === 'saving'
						? activeSeconds
						: (savedDraft?.elapsedSeconds ?? 0);
		const draft: PersistedRecording = {
			key: storageKey,
			startedAt: startedAtIso || new Date().toISOString(),
			elapsedSeconds,
			mimeType: activeMime || savedDraft?.mimeType || 'audio/webm',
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

	function startCapture(existing: PersistedRecording | null = null) {
		const scope = owner;
		if (scope === undefined || (captureState.kind !== 'idle' && captureState.kind !== 'draft'))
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
				fork(persistCurrent(priorSegments, session));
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

		const operation = Effect.fn('ActivityCreate.recordCapture')(function* () {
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

	function pauseCapture() {
		if (captureState.kind !== 'recording') return;
		if (captureState.recorder.state === 'recording') {
			captureState.recorder.pause();
			captureState = {
				kind: 'paused',
				recorder: captureState.recorder,
				seconds: captureState.seconds,
				draft: captureState.draft
			};
			fork(persistCurrent(activeSession?.priorSegments ?? [], activeSession));
		}
	}

	function resumeCapture() {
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
			startCapture(captureState.draft);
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

	function discardCapture() {
		if (captureState.kind === 'discarding' || captureState.kind === 'saving') return;
		const key = storageKey;
		if (activeSession !== null) activeSession.discarded = true;
		const stopping = stopCapture();
		captureState = { kind: 'discarding' };
		activeParts = [];
		fork(
			Effect.gen(function* () {
				yield* stopping;
				yield* reportStore(clearRecordingDraft(key));
			}).pipe(
				Effect.ensuring(
					Effect.sync(() => {
						captureState = { kind: 'idle' };
						if (storageKey !== key) draftLoader.run(storageKey);
					})
				)
			)
		);
	}

	/** Who the form names and what it says, as the recording's activity carries them. */
	const activityOf = (formValues: Record<string, unknown>, startedAt: string) => {
		const at =
			(typeof formValues['occurred_at'] === 'string' && formValues['occurred_at'] !== ''
				? Instant.parse(formValues['occurred_at'])
				: undefined) ?? Instant.unsafe(startedAt);
		const subject =
			typeof formValues['subject'] === 'string' && formValues['subject'].trim() !== ''
				? formValues['subject'].trim()
				: t('meetings.recorded_subject', {
						at: format({ kind: 'instant' }, at, { locale: ctx.locale })
					});
		const detail =
			typeof formValues['detail'] === 'string' && formValues['detail'].trim() !== ''
				? formValues['detail']
				: null;
		const contact_id = Option.getOrNull(
			Schema.decodeUnknownOption(id_of('contacts'))(formValues['contact_id'])
		);
		return {
			...values,
			kind: 'recording' as const,
			subject,
			occurred_at: at,
			...(contact_id !== null ? { contact_id } : {}),
			...(detail !== null ? { detail } : {})
		};
	};

	const uploadAll = (files: readonly File[]) =>
		Effect.forEach(
			files,
			(file) =>
				ctx
					.upload(file, 'meeting_recordings.audio')
					.pipe(Effect.map((audio) => ({ title: file.name, audio }))),
			{ concurrency: 2 }
		);

	/**
	 * Stops the capture, uploads its audio and every queued file, then creates the activity and its recordings in one
	 * act: a failure anywhere leaves no activity behind, so saving again never makes a second one.
	 */
	function saveRecordedDraft(formValues: Record<string, unknown>) {
		const key = storageKey;
		if (
			owner === undefined ||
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
		captureState = { kind: 'saving', draft: priorDraft };
		const files = [...queuedFiles];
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
				captureState = { kind: 'saving', draft };
				const recording = yield* buildRecordingFile(draft, 'recording');
				const audio = yield* uploadAll([recording, ...files]);
				const meeting = new_id('activities');
				const outcome = yield* ctx.act({
					'activities.create': [{ id: meeting, ...activityOf(formValues, draft.startedAt) }],
					'meeting_recordings.create': audio.map((row) => ({ meeting, ...row }))
				});
				notify_outcome(ctx, outcome);
				if (outcome.kind !== 'committed' && outcome.kind !== 'pending_approval') {
					captureState = { kind: 'draft', draft };
					return;
				}
				yield* reportStore(clearRecordingDraft(key));
				activeParts = [];
				queuedFiles = [];
				captureState = { kind: 'idle' };
				handleOutcome(outcome);
			}),
			(error) => {
				problem = error.message;
				captureState =
					savedDraft !== null ? { kind: 'draft', draft: savedDraft } : { kind: 'idle' };
			}
		);
	}

	/**
	 * The Form created the activity; its queued files join it. The activity is handed over either way, so a failed
	 * upload is retried on that activity and never by creating it again.
	 */
	function attachQueued(outcome: Outcome) {
		const created =
			outcome.kind === 'committed'
				? outcome.records.find((r: { model: string; id: string }) => r.model === 'activities')
				: undefined;
		const files = [...queuedFiles];
		if (created === undefined || files.length === 0) return handleOutcome(outcome);
		const meeting = Schema.decodeUnknownSync(id_of('activities'))(created.id);
		fork(
			uploadAll(files).pipe(
				Effect.flatMap((audio) =>
					ctx.act({ 'meeting_recordings.create': audio.map((row) => ({ meeting, ...row })) })
				),
				Effect.tap((recorded) =>
					Effect.sync(() => {
						if (recorded.kind !== 'committed') notify_outcome(ctx, recorded);
					})
				),
				Effect.ensuring(
					Effect.sync(() => {
						queuedFiles = [];
						handleOutcome(outcome);
					})
				)
			),
			(error) => toast.error(error.message)
		);
	}

	function handleOutcome(outcome: Outcome) {
		if (outcome.kind !== 'committed' && outcome.kind !== 'pending_approval') return;
		if (on_done) on_done(outcome);
		else {
			const created = outcome.records.find(
				(r: { model: string; id: string }) => r.model === 'activities'
			);
			if (created !== undefined) open_record('activities', created.id);
		}
	}

	const options = [
		{
			type: 'recording' as const,
			icon: 'lucide:mic',
			title: t('activities.choice.recording'),
			hint: t('activities.choice.recording_hint')
		},
		{
			type: 'note' as const,
			icon: 'lucide:notebook-pen',
			title: t('activities.choice.note'),
			hint: t('activities.choice.note_hint')
		},
		{
			type: 'meeting' as const,
			icon: 'lucide:calendar-days',
			title: t('activities.choice.meeting'),
			hint: t('activities.choice.meeting_hint')
		}
	];
</script>

<div class="contents" {@attach lifetime}>
	{#if selectedChoice === null}
		<Stack gap="md">
			<p class="text-sm text-muted-foreground">{t('activities.choose_type')}</p>
			<Stack gap="sm">
				{#each options as option (option.type)}
					<button
						type="button"
						class="flex w-full items-start gap-3 rounded-lg border bg-card p-3.5 text-left transition-colors hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring"
						onclick={() => (choice = option.type)}
					>
						<Surface tone="muted" padding="xs" radius="control" class="mt-0.5">
							<Icon name={option.icon} class="size-4" />
						</Surface>
						<div class="min-w-0 flex-1">
							<div class="flex items-center gap-2">
								<span class="text-sm font-medium">{option.title}</span>
								{#if option.type === 'recording' && savedDraft !== null}
									<span
										class="rounded-full bg-tone-warning-bg px-2 py-0.5 text-xs font-medium text-tone-warning-text"
									>
										{t('activities.draft_saved', {
											duration: formatDuration(savedDraft.elapsedSeconds)
										})}
									</span>
								{/if}
							</div>
							<p class="mt-0.5 text-xs text-muted-foreground">{option.hint}</p>
						</div>
						<Icon name="lucide:chevron-right" class="mt-1 size-4 shrink-0 text-muted-foreground" />
					</button>
				{/each}
			</Stack>
		</Stack>
	{:else}
		<Stack gap="md">
			<Cluster align="center" justify="between">
				<Button variant="ghost" disabled={isCapturing || isBusy} onclick={() => (choice = null)}>
					<Icon name="lucide:arrow-left" class="mr-1.5 size-3.5" />
					{t('activities.change_type')}
				</Button>
			</Cluster>

			{#if selectedChoice === 'recording'}
				<Form
					{ctx}
					of="activities"
					mode="create"
					values={{ ...values, kind: 'recording' }}
					fields={['subject', 'occurred_at', 'contact_id', 'detail']}
					on_outcome={attachQueued}
				>
					{#snippet children(form)}
						<Section
							icon="lucide:mic"
							first
							name="capture"
							title={t('activities.choice.recording')}
						>
							<Stack gap="sm">
								<input
									bind:this={fileInput}
									type="file"
									accept="audio/*,video/*"
									multiple
									class="hidden"
									onchange={(event) => {
										const list = event.currentTarget.files;
										if (list && list.length > 0) {
											queuedFiles = [...queuedFiles, ...Array.from(list)];
											event.currentTarget.value = '';
										}
									}}
								/>
								{#if captureState.kind === 'draft'}
									<Alert.Root>
										<Alert.Description class="flex flex-wrap items-center justify-between gap-2">
											<span class="text-sm">
												{t('activities.draft_resume_hint', {
													duration: formatDuration(captureState.draft.elapsedSeconds)
												})}
											</span>
											<Cluster gap="xs">
												<Button disabled={isBusy} onclick={resumeCapture}>
													<Icon name="lucide:play" class="mr-1 size-3.5" />
													{t('meetings.resume')}
												</Button>
												<Button
													variant="outline"
													disabled={isBusy}
													onclick={() => saveRecordedDraft(form.values)}
												>
													{t('meetings.save_recording')}
												</Button>
												<Button variant="ghost" disabled={isBusy} onclick={discardCapture}>
													{t('meetings.discard')}
												</Button>
											</Cluster>
										</Alert.Description>
									</Alert.Root>
								{:else if captureState.kind === 'recording' || captureState.kind === 'paused'}
									<Cluster gap="sm" align="center">
										{#if captureState.kind === 'paused'}
											<Button disabled={isBusy} onclick={resumeCapture}>
												<Icon name="lucide:play" class="mr-1.5 size-3.5" />
												{t('meetings.resume')}
											</Button>
										{:else}
											<Button variant="outline" disabled={isBusy} onclick={pauseCapture}>
												<Icon name="lucide:pause" class="mr-1.5 size-3.5" />
												{t('meetings.pause')}
											</Button>
										{/if}
										<Button
											variant="default"
											disabled={isBusy}
											onclick={() => saveRecordedDraft(form.values)}
										>
											{t('meetings.stop_and_save')}
										</Button>
										<Button variant="ghost" disabled={isBusy} onclick={discardCapture}>
											{t('meetings.discard')}
										</Button>
										<span class="text-sm tabular-nums" role="status">
											{t(captureState.kind === 'paused' ? 'meetings.paused' : 'meetings.recording')}
											{formatDuration(captureState.seconds)}
										</span>
									</Cluster>
								{:else}
									<Cluster gap="sm" align="center">
										<Button disabled={isBusy} onclick={() => startCapture(null)}>
											<Icon name="lucide:mic" class="mr-1.5 size-3.5" />
											{t('meetings.record')}
										</Button>
										<Button variant="outline" disabled={isBusy} onclick={() => fileInput?.click()}>
											<Icon name="lucide:upload" class="mr-1.5 size-3.5" />
											{t('meetings.upload_audio')}
										</Button>
									</Cluster>
								{/if}
								{#if queuedFiles.length > 0}
									<Surface tone="subtle" padding="xs" radius="control">
										<Stack gap="xs">
											{#each queuedFiles as qf, i (`${qf.name}:${i}`)}
												<div class="flex items-center justify-between gap-2 text-xs">
													<span class="truncate font-medium">{qf.name}</span>
													<button
														type="button"
														class="text-muted-foreground hover:text-foreground"
														onclick={() =>
															(queuedFiles = queuedFiles.filter((_, idx) => idx !== i))}
													>
														{t('meetings.discard')}
													</button>
												</div>
											{/each}
										</Stack>
									</Surface>
								{/if}
								{#if captureState.kind === 'saving'}
									<p class="text-xs text-muted-foreground" role="status">
										{t('meetings.uploading')}
									</p>
								{/if}
								{#if problem !== null}
									<p role="alert" class="text-sm text-destructive">{problem}</p>
								{/if}
								<p class="text-xs text-muted-foreground">{t('meetings.auto_transcribe')}</p>
							</Stack>
						</Section>
						<Section icon="lucide:file-text" name="details" title={t('activities.details')}>
							<Grid minimum="compact">
								<Field {ctx} name="subject" />
								<Field {ctx} name="occurred_at" />
								<Field {ctx} name="contact_id" />
							</Grid>
							<Field {ctx} name="detail" />
						</Section>
					{/snippet}
				</Form>
			{:else if selectedChoice === 'note'}
				<Form
					{ctx}
					of="activities"
					mode="create"
					values={{ ...values, kind: 'note' }}
					fields={['subject', 'occurred_at', 'contact_id', 'detail']}
					on_outcome={handleOutcome}
				>
					<Section icon="lucide:notebook-pen" first name="note" title={t('activities.choice.note')}>
						<Grid minimum="compact">
							<Field {ctx} name="subject" />
							<Field {ctx} name="occurred_at" />
							<Field {ctx} name="contact_id" />
						</Grid>
						<Field {ctx} name="detail" />
					</Section>
				</Form>
			{:else}
				<Form
					{ctx}
					of="activities"
					mode="create"
					values={{ ...values, kind: 'meeting' }}
					fields={[
						'subject',
						'occurred_at',
						'contact_id',
						'scheduled_start_at',
						'scheduled_end_at',
						'scheduled_start_on',
						'scheduled_end_on',
						'location',
						'attendees',
						'detail',
						'calendar_notify'
					]}
					on_outcome={handleOutcome}
				>
					<Section
						icon="lucide:calendar-days"
						first
						name="meeting"
						title={t('activities.choice.meeting')}
					>
						<Grid minimum="compact">
							<Field {ctx} name="subject" />
							<Field {ctx} name="occurred_at" />
							<Field {ctx} name="contact_id" />
						</Grid>
					</Section>
					<Section icon="lucide:clock" name="schedule" title={t('meetings.schedule')}>
						<Grid minimum="compact">
							<Field {ctx} name="scheduled_start_at" />
							<Field {ctx} name="scheduled_end_at" />
							<Field {ctx} name="scheduled_start_on" />
							<Field {ctx} name="scheduled_end_on" />
							<Field {ctx} name="location" />
							<Field {ctx} name="attendees" />
							<Field {ctx} name="calendar_notify" />
						</Grid>
						<Field {ctx} name="detail" />
					</Section>
				</Form>
			{/if}
		</Stack>
	{/if}
</div>
