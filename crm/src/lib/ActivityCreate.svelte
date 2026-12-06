<script lang="ts">
	/**
	 * Typed-union activity creation flow:
	 * 1. Choose the activity type (`Recording`, `Manual notes`, or `Scheduled meeting`).
	 * 2. Show only that type's tailored form, with persistent pause/resume local audio capture
	 *    and multi-file audio upload for recordings (creating `meeting_recordings` child entities).
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { id_of, Instant, type Id } from '@norbital-ai/fuselage';
	import type { FormProps, InsertOf } from '@norbital-ai/ui';
	import { attach, fork } from '@norbital-ai/ui/effect';
	import { Duration, Effect, Option, Schema, Scope } from 'effect';
	import {
		Alert,
		Button,
		Field,
		Form,
		Icon,
		Section,
		format,
		notify_outcome,
		open_record
	} from '@norbital-ai/ui';
	import { Cluster, Grid, Stack } from '@norbital-ai/ui/layout';
	import type { ActivityKindChoice } from './activity-create.js';
	import { captureMeetingAudio } from './meeting-capture.js';
	import {
		buildRecordingFile,
		clearRecordingDraft,
		loadRecordingDraft,
		saveRecordingDraft,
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
	const storageKey = $derived(
		`create:${values.company ?? 'global'}:${values.project_id ?? 'none'}`
	);
	let choice = $state<ActivityKindChoice | null>(null);
	$effect.pre(() => {
		if (initial !== undefined && choice === null) choice = initial;
	});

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
		| { readonly kind: 'saving'; readonly draft: PersistedRecording | null };

	let captureState = $state<CaptureState>({ kind: 'idle' });
	let problem = $state<string | null>(null);
	let queuedFiles = $state<File[]>([]);
	let fileInput = $state<HTMLInputElement | null>(null);
	let activeParts: Blob[] = [];
	let activeMime = '';
	let startedAtIso = '';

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
	const isBusy = $derived(captureState.kind === 'starting' || captureState.kind === 'saving');
	const isCapturing = $derived(captureState.kind === 'recording' || captureState.kind === 'paused');

	$effect(() => {
		const key = storageKey;
		void loadRecordingDraft(key).then((res) => {
			if (storageKey !== key) return;
			if (!res.ok) {
				if (res.kind === 'failed') problem = res.message;
				return;
			}
			if (captureState.kind === 'idle' || captureState.kind === 'draft') {
				captureState = res.value !== null ? { kind: 'draft', draft: res.value } : { kind: 'idle' };
			}
		});
	});

	const formatDuration = (secs: number) =>
		new Intl.DurationFormat(ctx.locale, { style: 'digital', hoursDisplay: 'auto' }).format(
			Duration.parts(Duration.seconds(secs))
		);

	async function persistCurrent(extraSegments: readonly (readonly Blob[])[] = []) {
		const segments = [...extraSegments, ...(activeParts.length > 0 ? [activeParts] : [])];
		if (segments.length === 0) return;
		const elapsedSeconds =
			captureState.kind === 'recording' || captureState.kind === 'paused'
				? captureState.seconds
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
		const res = await saveRecordingDraft(draft);
		if (!res.ok && res.kind === 'failed') problem = res.message;
	}

	function startCapture(existing: PersistedRecording | null = null) {
		if (owner === undefined || (captureState.kind !== 'idle' && captureState.kind !== 'draft'))
			return;
		problem = null;
		captureState = { kind: 'starting', priorDraft: existing };
		const priorSegments = existing?.segments ?? [];
		const baseSeconds = existing?.elapsedSeconds ?? 0;
		startedAtIso = existing?.startedAt ?? new Date().toISOString();
		activeParts = [];
		activeMime = existing?.mimeType ?? '';

		const capture = captureMeetingAudio({
			denied: t('meetings.mic_denied'),
			ready: (next) => {
				activeMime = next.mimeType || activeMime || 'audio/webm';
				captureState = {
					kind: 'recording',
					recorder: next,
					seconds: baseSeconds,
					draft: existing
				};
			},
			tick: () => {
				if (captureState.kind === 'recording') {
					captureState = { ...captureState, seconds: captureState.seconds + 1 };
				}
			},
			chunk: (part) => {
				activeParts.push(part);
				void persistCurrent(priorSegments);
			}
		}).pipe(
			Effect.ensuring(
				Effect.sync(() => {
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
			activeMime = audio.mimeType || activeMime;
			if (audio.parts.length > 0) activeParts = [...audio.parts];
			yield* Effect.promise(() => persistCurrent(priorSegments));
		})();

		fork(
			operation.pipe(
				Effect.catch((error) =>
					Effect.sync(() => {
						problem = error.message;
					})
				),
				Effect.forkIn(owner)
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
			void persistCurrent(captureState.draft?.segments.slice(0, -1) ?? []);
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

	async function discardCapture() {
		if (
			(captureState.kind === 'recording' || captureState.kind === 'paused') &&
			captureState.recorder.state !== 'inactive'
		) {
			captureState.recorder.stop();
		}
		activeParts = [];
		captureState = { kind: 'idle' };
		const res = await clearRecordingDraft(storageKey);
		if (!res.ok && res.kind === 'failed') problem = res.message;
	}

	async function uploadRecordingsForActivity(
		activityId: Id<'activities'>,
		files: readonly File[]
	): Promise<Outcome | null> {
		if (files.length === 0) return null;
		return await new Promise<Outcome>((resolve, reject) => {
			fork(
				Effect.gen(function* () {
					const uploaded = yield* Effect.all(
						files.map((file) =>
							ctx
								.upload(file, 'meeting_recordings.audio')
								.pipe(Effect.map((audio) => ({ meeting: activityId, title: file.name, audio })))
						),
						{ concurrency: 2 }
					);
					return yield* ctx.act({ 'meeting_recordings.create': uploaded });
				}).pipe(
					Effect.tap((outcome) => Effect.sync(() => resolve(outcome))),
					Effect.catch((err) => Effect.sync(() => reject(err)))
				)
			);
		});
	}

	async function saveRecordedDraft(formValues: Record<string, unknown>) {
		if (
			owner === undefined ||
			(captureState.kind !== 'draft' &&
				captureState.kind !== 'recording' &&
				captureState.kind !== 'paused')
		)
			return;
		problem = null;
		const activeRecorder =
			captureState.kind === 'recording' || captureState.kind === 'paused'
				? captureState.recorder
				: null;
		const elapsedSeconds =
			captureState.kind === 'recording' || captureState.kind === 'paused'
				? captureState.seconds
				: captureState.draft.elapsedSeconds;
		const priorDraft = captureState.draft;
		captureState = { kind: 'saving', draft: priorDraft };
		let draft: PersistedRecording | null = priorDraft;
		try {
			if (activeRecorder !== null && activeRecorder.state !== 'inactive') {
				await new Promise<void>((resolve) => {
					const prev = activeRecorder.onstop;
					activeRecorder.onstop = (ev) => {
						prev?.call(activeRecorder, ev);
						resolve();
					};
					activeRecorder.stop();
				});
			}
			draft =
				priorDraft ??
				(activeParts.length > 0
					? {
							key: storageKey,
							startedAt: startedAtIso || new Date().toISOString(),
							elapsedSeconds,
							mimeType: activeMime || 'audio/webm',
							segments: [activeParts],
							updatedAt: new Date().toISOString()
						}
					: null);
			if (draft === null) {
				captureState = { kind: 'idle' };
				return;
			}
			const recordedDraft = draft;
			const file = await buildRecordingFile(recordedDraft, 'recording');
			const allFiles = [file, ...queuedFiles];
			const result = await new Promise<{
				readonly activity: Outcome;
				readonly recordings: Outcome | null;
			}>((resolve, reject) => {
				fork(
					Effect.gen(function* () {
						const at =
							(typeof formValues['occurred_at'] === 'string' && formValues['occurred_at'] !== ''
								? Instant.parse(formValues['occurred_at'])
								: undefined) ?? Instant.unsafe(recordedDraft.startedAt);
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
						const created = yield* ctx.act({
							'activities.create': [
								{
									...values,
									kind: 'recording',
									subject,
									occurred_at: at,
									...(contact_id !== null ? { contact_id } : {}),
									...(detail !== null ? { detail } : {})
								}
							]
						});
						if (created.kind !== 'committed') {
							return { activity: created, recordings: null };
						}
						const row = created.records.find(
							(r: { model: string; id: string }) => r.model === 'activities'
						);
						if (row === undefined) {
							return { activity: created, recordings: null };
						}
						const meeting = yield* Schema.decodeUnknownEffect(id_of('activities'))(row.id);
						const uploaded = yield* Effect.all(
							allFiles.map((f) =>
								ctx.upload(f, 'meeting_recordings.audio').pipe(
									Effect.map((audio) => ({
										meeting,
										title: f.name,
										audio
									}))
								)
							),
							{ concurrency: 2 }
						);
						const recordings = yield* ctx.act({ 'meeting_recordings.create': uploaded });
						return { activity: created, recordings };
					}).pipe(
						Effect.tap((outcome) => Effect.sync(() => resolve(outcome))),
						Effect.catch((err) => Effect.sync(() => reject(err)))
					)
				);
			});
			notify_outcome(ctx, result.activity);
			if (
				result.activity.kind === 'committed' &&
				result.recordings !== null &&
				result.recordings.kind === 'committed'
			) {
				const cleared = await clearRecordingDraft(storageKey);
				if (!cleared.ok && cleared.kind === 'failed') problem = cleared.message;
				activeParts = [];
				queuedFiles = [];
				captureState = { kind: 'idle' };
				if (on_done) on_done(result.activity);
				else {
					const created = result.activity.records.find(
						(r: { model: string; id: string }) => r.model === 'activities'
					);
					if (created !== undefined) open_record('activities', created.id);
				}
			} else {
				captureState = { kind: 'draft', draft };
				if (result.recordings !== null && result.recordings.kind !== 'committed') {
					notify_outcome(ctx, result.recordings);
					problem = t('meetings.failed');
				} else if (result.activity.kind === 'refused') {
					problem = result.activity.message;
				} else {
					problem = t('meetings.failed');
				}
			}
		} catch (error) {
			problem = error instanceof Error ? error.message : String(error);
			captureState = draft !== null ? { kind: 'draft', draft } : { kind: 'idle' };
		}
	}

	const handleOutcome = (outcome: Outcome) => {
		if (outcome.kind !== 'committed' && outcome.kind !== 'pending_approval') return;
		if (on_done) on_done(outcome);
		else {
			const created = outcome.records.find(
				(r: { model: string; id: string }) => r.model === 'activities'
			);
			if (created !== undefined) open_record('activities', created.id);
		}
	};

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
	{#if choice === null}
		<Stack gap="md">
			<p class="text-sm text-muted-foreground">{t('activities.choose_type')}</p>
			<Stack gap="sm">
				{#each options as option (option.type)}
					<button
						type="button"
						class="flex w-full items-start gap-3 rounded-lg border bg-card p-3.5 text-left transition-colors hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring"
						onclick={() => (choice = option.type)}
					>
						<div class="mt-0.5 rounded-md border bg-muted/40 p-2 text-foreground">
							<Icon name={option.icon} class="size-4" />
						</div>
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

			{#if choice === 'recording'}
				<Form
					{ctx}
					of="activities"
					mode="create"
					values={{ ...values, kind: 'recording' }}
					fields={['subject', 'occurred_at', 'contact_id', 'detail']}
					on_outcome={async (outcome) => {
						if (outcome.kind === 'committed') {
							const created = outcome.records.find(
								(r: { model: string; id: string }) => r.model === 'activities'
							);
							if (created !== undefined && queuedFiles.length > 0) {
								try {
									const recOutcome = await uploadRecordingsForActivity(
										Schema.decodeUnknownSync(id_of('activities'))(created.id),
										queuedFiles
									);
									if (recOutcome === null || recOutcome.kind === 'committed') {
										queuedFiles = [];
									} else {
										notify_outcome(ctx, recOutcome);
										problem = t('meetings.failed');
										return;
									}
								} catch (error) {
									problem = error instanceof Error ? error.message : String(error);
									return;
								}
							}
						}
						handleOutcome(outcome);
					}}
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
													onclick={() => void saveRecordedDraft(form.values)}
												>
													{t('meetings.save_recording')}
												</Button>
												<Button
													variant="ghost"
													disabled={isBusy}
													onclick={() => void discardCapture()}
												>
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
											onclick={() => void saveRecordedDraft(form.values)}
										>
											{t('meetings.stop_and_save')}
										</Button>
										<Button variant="ghost" disabled={isBusy} onclick={() => void discardCapture()}>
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
									<div class="flex flex-col gap-1.5 rounded-md border bg-muted/20 p-2.5">
										{#each queuedFiles as qf, i (`${qf.name}:${i}`)}
											<div class="flex items-center justify-between gap-2 text-xs">
												<span class="truncate font-medium">{qf.name}</span>
												<button
													type="button"
													class="text-muted-foreground hover:text-foreground"
													onclick={() => (queuedFiles = queuedFiles.filter((_, idx) => idx !== i))}
												>
													{t('meetings.discard')}
												</button>
											</div>
										{/each}
									</div>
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
			{:else if choice === 'note'}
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
