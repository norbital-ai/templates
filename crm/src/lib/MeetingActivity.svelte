<script lang="ts">
	import RunProgress from './RunProgress.svelte';
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import type { FileRef, Id } from '@norbital-ai/fuselage';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { attach, fork } from '@norbital-ai/ui/effect';
	import { Duration, Effect, Exit, Scope, Semaphore } from 'effect';
	import type { FieldEditor, RecordSection, Value } from '@norbital-ai/ui';
	import {
		Badge,
		Button,
		Combobox,
		EmptyState,
		FieldControl,
		FileInput,
		Form,
		Icon,
		Picker,
		ReadonlyMarkdown,
		RecordShell,
		RunStatus,
		Section,
		Show,
		Spinner,
		Table,
		Tooltip,
		confirm_action,
		notify_outcome,
		use_act
	} from '@norbital-ai/ui';
	import { Cluster, Scroll, Split, Stack } from '@norbital-ai/ui/layout';
	import { transcriptMarkdown, type Segment } from '../service/ai/+service.js';
	import MeetingVoices from './MeetingVoices.svelte';
	import { AUDIO_UPLOAD_KIND, createRecordingCapture } from './recording-capture.svelte.js';
	import { loadVoiceModel, VOICE_PROFILE_LIMIT, type VoiceModel } from './voice.js';

	let { view, ctx }: { view: ModelRecordView<'activities'>; ctx: ModelPageContext<'activities'> } =
		$props();
	const uid = $props.id();
	const t = ctx.t;
	const salesCtx = $derived(ctx.for('sales'));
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
	const companyWhere = $derived(
		record?.company ? { company_id: { eq: record.company } } : undefined
	);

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
			: ctx.query.meeting_recordings(
					// fuselage-check:allow page-read-limit -- one meeting's recordings, each shown, and the minutes are written from all of them
					{
						name: 'row',
						where: { meeting: { eq: record.id } },
						order_by: { created_at: 'asc' }
					}
				)
	);

	const contactsQuery = $derived(
		record === null
			? null
			: ctx.query.contacts({
					name: 'card',
					...(record.company ? { where: { company_id: { eq: record.company } } } : {}),
					order_by: { full_name: 'asc' },
					limit: 100
				})
	);

	const speakersQuery = $derived(
		record === null
			? null
			: ctx.query.meeting_speakers({
					name: 'default',
					where: { meeting: { eq: record.id }, recording: { is_null: false } },
					order_by: { label: 'asc' },
					limit: 500,
					omit: ['contact.company_id']
				})
	);
	const speakersByRecording = $derived(
		Map.groupBy(speakersQuery?.current?.rows ?? [], (speaker) => speaker.recording)
	);
	/** The consenting voice profiles compared (the customer's contacts; the most recently enrolled in the workspace without one). */
	const profilesQuery = $derived(
		record === null
			? null
			: ctx.query.contacts({
					name: 'voice',
					where: {
						voice_samples: { gt: 0 },
						voice_consent_at: { is_null: false },
						...(record.company ? { company_id: { eq: record.company } } : {})
					},
					order_by: { voice_enrolled_at: 'desc' },
					limit: VOICE_PROFILE_LIMIT
				})
	);
	const voiceProfiles = $derived(
		(profilesQuery?.current?.rows ?? []).flatMap((p) =>
			p.voice_embedding == null
				? []
				: [{ id: p.id, name: p.full_name, embedding: p.voice_embedding }]
		)
	);
	/** Every consenting profile was read: only then may a voice be assigned without a person confirming it. */
	const voiceProfilesComplete = $derived(profilesQuery?.current?.next === null);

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

	const recordingItems = $derived.by((): readonly RecordingItem[] =>
		(recordingsQuery?.current?.rows ?? []).map((rec) => ({
			id: rec.id,
			title: rec.title ?? rec.audio.name,
			audio: rec.audio,
			transcription: rec.transcription,
			transcription_error: rec.transcription_error ?? null,
			segments: rec.segments ?? [],
			speakers: speakersByRecording.get(rec.id) ?? [],
			revision: rec.revision
		}))
	);

	const hasTranscribed = $derived(recordingItems.some((r) => r.transcription === 'done'));
	const anyTranscribing = $derived(recordingItems.some((r) => r.transcription === 'pending'));
	const readable = $derived(recordingItems.length > 0 || !!record?.notes);

	const notesRuns = $derived(
		record === null
			? null
			: ctx.runs.list({
					automation: 'meeting_notes',
					where: { input: { eq: { meeting: record.id } } },
					limit: 1
				})
	);
	const latestNotesRun = $derived(notesRuns?.current?.rows[0] ?? null);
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

	let run = $state<string | null>(null);
	let uploadRefs = $state<readonly FileRef[]>([]);
	const storageKey = $derived(record === null ? null : `activity:${record.id}`);

	const capture = createRecordingCapture({
		getLocale: () => ctx.locale,
		getStorageKey: () => storageKey,
		deniedMessage: () => t('meetings.mic_denied'),
		corruptedMessage: () => t('errors.recording_draft_corrupted'),
		emptyMessage: () => t('errors.recording_empty')
	});

	watch(
		() => storageKey,
		(key) => {
			capture.load(key);
			return () => capture.cancelLoad();
		}
	);

	let voiceModel = $state.raw<VoiceModel | undefined>(undefined);
	const lifetime = attach(() =>
		Effect.gen(function* () {
			const scope = yield* Scope.Scope;
			capture.setScope(scope);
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
					capture.setScope(undefined);
					voiceModel = undefined;
				})
			)
		)
	);

	const act = use_act(ctx);
	const isFileRef = (v: unknown): v is FileRef =>
		typeof v === 'object' && v !== null && 'id' in v && 'name' in v && 'mime' in v;

	function onAudioUploaded(next: Value) {
		const meeting = record;
		const refs = Array.isArray(next) ? next.filter(isFileRef) : [];
		if (salesCtx === null || meeting === null || refs.length === 0) {
			uploadRefs = [];
			return;
		}
		uploadRefs = [];
		capture.problem = null;
		act.run(
			salesCtx.create.meeting_recordings(
				refs.map((audio) => ({ meeting: meeting.id, title: audio.name, audio }))
			)
		);
	}

	function retryRecording(item: RecordingItem): void {
		if (salesCtx === null) return;
		act.run(
			salesCtx.update.meeting_recordings([
				{
					target: { id: item.id, revision: item.revision },
					set: { transcription: 'pending', transcription_error: null }
				}
			])
		);
	}

	function deleteRecording(item: RecordingItem): void {
		const writer = salesCtx;
		if (writer === null) return;
		fork(
			confirm_action({
				title: t('meetings.delete_recording_confirm'),
				confirm_label: t('meetings.delete_recording'),
				destructive: true
			}).pipe(
				Effect.map((yes) => {
					if (yes)
						act.run(
							writer.delete.meeting_recordings([
								{ target: { id: item.id, revision: item.revision } }
							])
						);
				})
			)
		);
	}

	function assignSpeakerContact(speaker: SpeakerRow, contactId: Id<'contacts'> | null): void {
		if (salesCtx === null) return;
		act.run(
			salesCtx.update.meeting_speakers([
				{
					target: { id: speaker.id, revision: speaker.revision },
					set: { contact: contactId }
				}
			])
		);
	}

	function refreshMinutes(): void {
		if (salesCtx === null || record === null || !hasTranscribed || notesBusy || act.pending) return;
		const handle = salesCtx.run('meeting_notes', { meeting: record.id });
		run = handle.id;
		act.run(handle);
	}

	function saveCaptured(): void {
		const writer = salesCtx;
		const meeting = record;
		if (writer === null || meeting === null) return;
		capture.commit(meeting.subject || 'recording', (file) =>
			Effect.gen(function* () {
				const audio = yield* writer.upload(file, 'meeting_recordings.audio');
				const outcome = yield* writer.create.meeting_recordings([
					{ meeting: meeting.id, title: file.name, audio }
				]);
				if (outcome.kind !== 'committed') {
					notify_outcome(writer, outcome);
					capture.problem = t('meetings.failed');
					return 'keep_draft' as const;
				}
				return 'committed' as const;
			})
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

{#snippet scopedProject(field: FieldEditor)}
	<Picker
		{ctx}
		of="projects"
		id={field.id}
		value={typeof field.value === 'string' ? field.value : null}
		on_change={field.on_change}
		{...companyWhere ? { where: companyWhere } : {}}
		disabled={field.disabled}
	/>
{/snippet}

{#snippet scopedContact(field: FieldEditor)}
	<Picker
		{ctx}
		of="contacts"
		id={field.id}
		value={typeof field.value === 'string' ? field.value : null}
		on_change={field.on_change}
		{...companyWhere ? { where: companyWhere } : {}}
		disabled={field.disabled}
	/>
{/snippet}

{#snippet header()}
	<span class="min-w-0 truncate text-meta" role="status">
		{#if calendar?.status === 'failed'}
			<Tooltip text={calendar.message} side="bottom" align="end">
				{#snippet trigger({ props })}
					<button
						{...props}
						type="button"
						class="hit-expand inline-flex max-w-full cursor-pointer items-center gap-1 text-left text-destructive underline decoration-dotted underline-offset-2 active:opacity-75"
					>
						<Icon name="lucide:alert-circle" class="size-3.5 shrink-0" />
						<span class="truncate">{calendar.message}</span>
					</button>
				{/snippet}
			</Tooltip>
		{:else if calendar?.status === 'pending'}
			{t('meetings.calendar_saving')}
		{:else}
			{headerStatus}
		{/if}
	</span>
	{#if salesCtx !== null}
		<Button
			variant="outline"
			disabled={!hasTranscribed || notesBusy || act.pending}
			onclick={refreshMinutes}
		>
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
		{#if salesCtx !== null}
			<Section
				name="capture"
				icon="lucide:mic"
				title={t('activities.choice.recording')}
				problems={capture.problem === null ? [] : [capture.problem]}
				first
			>
				<Stack gap="sm">
					<Cluster gap="sm" align="center">
						{#if capture.state.kind === 'draft'}
							<Button disabled={capture.isBusy} onclick={capture.resume}>
								{t('meetings.resume')}
							</Button>
							<Button variant="outline" disabled={capture.isBusy} onclick={saveCaptured}>
								{t('meetings.save_recording')}
							</Button>
							<Button variant="ghost" disabled={capture.isBusy} onclick={capture.discard}>
								{t('meetings.discard')}
							</Button>
							<span class="text-sm tabular-nums" role="status">
								{t('meetings.paused')}
								{capture.formatDuration(capture.state.draft.elapsedSeconds)}
							</span>
						{:else if capture.state.kind === 'recording' || capture.state.kind === 'paused'}
							{#if capture.state.kind === 'paused'}
								<Button disabled={capture.isBusy} onclick={capture.resume}>
									{t('meetings.resume')}
								</Button>
							{:else}
								<Button variant="outline" disabled={capture.isBusy} onclick={capture.pause}>
									{t('meetings.pause')}
								</Button>
							{/if}
							<Button disabled={capture.isBusy} onclick={saveCaptured}>
								{t('meetings.stop_and_save')}
							</Button>
							<Button variant="ghost" disabled={capture.isBusy} onclick={capture.discard}>
								{t('meetings.discard')}
							</Button>
							<span class="text-sm tabular-nums" role="status">
								{t(capture.state.kind === 'paused' ? 'meetings.paused' : 'meetings.recording')}
								{capture.formatDuration(capture.state.seconds)}
							</span>
						{:else}
							<Button disabled={capture.isBusy} onclick={() => capture.start(null)}>
								<Icon name="lucide:mic" class="size-3.5" />
								{t('meetings.record_start')}
							</Button>
						{/if}
						{#if capture.state.kind === 'saving'}
							<span class="text-meta" role="status">{t('meetings.uploading')}</span>
						{/if}
					</Cluster>
					<FieldControl id={`${uid}-upload`} label={t('meetings.upload_audio')}>
						<FileInput
							ctx={salesCtx}
							id={`${uid}-upload`}
							kind={AUDIO_UPLOAD_KIND}
							name="meeting_recordings.audio"
							value={uploadRefs}
							disabled={capture.isBusy || act.pending}
							on_change={onAudioUploaded}
						/>
					</FieldControl>
				</Stack>
			</Section>
		{/if}

		{#each recordingItems as item (item.id)}
			{@const labelMap = speakerLabels(item.speakers)}
			{@const namesMap = resolvedSpeakerNames(item.speakers, labelMap)}
			{@const contacts = contactsQuery?.current?.rows ?? []}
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
					{#if salesCtx !== null}
						{#if item.transcription === 'failed'}
							<Button variant="outline" disabled={act.pending} onclick={() => retryRecording(item)}>
								{t('meetings.retry')}
							</Button>
						{/if}
						<Button
							variant="ghost"
							size="icon"
							aria-label={t('meetings.delete_recording')}
							disabled={act.pending}
							onclick={() => deleteRecording(item)}
						>
							<Icon name="lucide:trash-2" class="size-3.5" />
						</Button>
					{/if}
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
						{#if salesCtx !== null && voiceModel !== undefined}
							<MeetingVoices
								ctx={salesCtx}
								audio={item.audio}
								segments={item.segments}
								speakers={speakersByRecording.get(item.id) ?? []}
								known={voiceProfiles}
								knownComplete={voiceProfilesComplete}
								{voiceModel}
								{labelMap}
							/>
						{/if}
						<Cluster gap="sm" align="end">
							{#each item.speakers as sp (sp.id)}
								{@const speakerLabel = labelMap.get(sp.label) ?? sp.label}
								<FieldControl id={`${uid}-sp-${sp.id}`} label={speakerLabel} dense>
									<Combobox
										id={`${uid}-sp-${sp.id}`}
										variant={salesCtx !== null ? 'default' : 'ghost'}
										clearable
										placeholder={sp.name ?? t('meetings.pick_speaker')}
										value={sp.contact?.id ?? null}
										disabled={act.pending || salesCtx === null}
										options={contacts.map((c) => ({ value: c.id, label: c.full_name }))}
										on_change={(value) => assignSpeakerContact(sp, value ?? null)}
									/>
								</FieldControl>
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
			<Cluster gap="sm" align="center" justify="center">
				<Spinner class="size-4" />
				<span class="text-meta" role="status">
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
			editors={{ project_id: scopedProject, contact_id: scopedContact }}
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
