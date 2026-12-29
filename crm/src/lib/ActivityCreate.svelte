<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Instant, type FileRef } from '@norbital-ai/fuselage';
	import type { FieldEditor, FormProps, FormState, InsertOf, Value } from '@norbital-ai/ui';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { attach } from '@norbital-ai/ui/effect';
	import { Effect, Scope } from 'effect';
	import {
		Alert,
		Badge,
		Button,
		Checkbox,
		Field,
		FieldControl,
		FileInput,
		Form,
		Icon,
		Picker,
		Section,
		SegmentedControl,
		format,
		open_record
	} from '@norbital-ai/ui';
	import { Cluster, Column, Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import type { ActivityKindChoice } from '../service/activity_timeline/+service.js';
	import { AUDIO_UPLOAD_KIND, createRecordingCapture } from './recording-capture.svelte.js';
	import { recordingDraftKey } from './recording-store.js';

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

	const uid = $props.id();
	const t = ctx.t;
	const storageKey = $derived(recordingDraftKey(values));
	let choice = $state<ActivityKindChoice | undefined>(undefined);
	const selectedChoice = $derived<ActivityKindChoice>(choice ?? initial ?? 'recording');
	let allDay = $state(false);
	let uploadedFiles = $state<readonly FileRef[]>([]);

	const capture = createRecordingCapture({
		getLocale: () => ctx.locale,
		getStorageKey: () => storageKey,
		deniedMessage: () => t('meetings.mic_denied'),
		corruptedMessage: () => t('errors.recording_draft_corrupted'),
		emptyMessage: () => t('errors.recording_empty')
	});

	const lifetime = attach(() =>
		Effect.gen(function* () {
			capture.setScope(yield* Scope.Scope);
			yield* Effect.never;
		}).pipe(Effect.ensuring(Effect.sync(() => capture.setScope(undefined))))
	);

	watch(
		() => storageKey,
		(key) => {
			capture.load(key);
			return () => capture.cancelLoad();
		}
	);

	const companyWhere = $derived(
		values.company ? { company_id: { eq: values.company } } : undefined
	);

	const isFileRef = (v: unknown): v is FileRef =>
		typeof v === 'object' && v !== null && 'id' in v && 'name' in v && 'mime' in v;

	function syncUploads(form: FormState, next: Value) {
		const list = Array.isArray(next) ? next.filter(isFileRef) : [];
		uploadedFiles = list;
		const [first] = list;
		if (first !== undefined && blank(form.get('subject'))) {
			form.set('subject', first.name.replace(/(?<=.)\.[^.]+$/, ''));
		}
		form.queue_children(
			'recordings',
			list.map((audio) => ({ action: 'create' as const, values: { title: audio.name, audio } }))
		);
	}

	const blank = (value: unknown) =>
		value == null || (typeof value === 'string' && value.trim() === '');

	function fillRecorded(form: FormState, startedAt: string) {
		const at = Instant.unsafe(startedAt);
		if (blank(form.get('occurred_at'))) form.set('occurred_at', at);
		if (blank(form.get('subject')))
			form.set(
				'subject',
				t('meetings.recorded_subject', {
					at: format({ kind: 'instant' }, at, { locale: ctx.locale })
				})
			);
	}

	function saveRecordedDraft(form: FormState) {
		capture.commit('recording', (file, draft) =>
			Effect.gen(function* () {
				const audio = yield* ctx.upload(file, 'meeting_recordings.audio');
				fillRecorded(form, draft.startedAt);
				const prev = form.children['recordings'] ?? [];
				form.queue_children('recordings', [
					...prev,
					{ action: 'create', values: { title: file.name, audio } }
				]);
				const outcome = yield* form.submit();
				if (outcome?.kind !== 'committed' && outcome?.kind !== 'pending_approval') {
					form.queue_children('recordings', prev);
					return 'keep_draft' as const;
				}
				handleOutcome(outcome);
				return 'committed' as const;
			})
		);
	}

	function formOutcome(outcome: Outcome) {
		if (capture.state.kind !== 'saving') handleOutcome(outcome);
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

	const typeOptions = $derived([
		{ value: 'recording' as const, label: t('activities.choice.recording'), icon: 'lucide:mic' },
		{ value: 'note' as const, label: t('activities.choice.note'), icon: 'lucide:notebook-pen' },
		{
			value: 'meeting' as const,
			label: t('activities.choice.meeting'),
			icon: 'lucide:calendar-days'
		}
	]);
</script>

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

<div class="contents" {@attach lifetime}>
	<Stack gap="md">
		<Cluster align="center" justify="between" gap="sm">
			<SegmentedControl
				label={t('activities.choose_type')}
				options={typeOptions}
				value={selectedChoice}
				disabled={capture.isCapturing || capture.isBusy}
				on_change={(next) => (choice = next)}
			/>
			{#if capture.savedDraft !== null && selectedChoice !== 'recording'}
				<Badge variant="warning">
					{t('activities.draft_saved', {
						duration: capture.formatDuration(capture.savedDraft.elapsedSeconds)
					})}
				</Badge>
			{/if}
		</Cluster>

		{#if selectedChoice === 'recording'}
			<Form
				{ctx}
				of="activities"
				mode="create"
				values={{ ...values, kind: 'recording' }}
				fields={['subject', 'occurred_at', 'contact_id', 'detail']}
				on_outcome={formOutcome}
			>
				{#snippet children(form)}
					<Section
						icon="lucide:mic"
						first
						name="capture"
						title={t('activities.choice.recording')}
						problems={capture.problem === null ? [] : [capture.problem]}
					>
						<Stack gap="sm">
							{#if capture.state.kind === 'draft'}
								<Alert.Root>
									<Alert.Description>
										<Cluster align="center" justify="between" gap="sm">
											<span class="text-sm">
												{t('activities.draft_resume_hint', {
													duration: capture.formatDuration(capture.state.draft.elapsedSeconds)
												})}
											</span>
											<Cluster gap="xs">
												<Button disabled={capture.isBusy} onclick={capture.resume}>
													<Icon name="lucide:play" class="size-3.5" />
													{t('meetings.resume')}
												</Button>
												<Button
													variant="outline"
													disabled={capture.isBusy}
													onclick={() => saveRecordedDraft(form)}
												>
													{t('meetings.save_recording')}
												</Button>
												<Button variant="ghost" disabled={capture.isBusy} onclick={capture.discard}>
													{t('meetings.discard')}
												</Button>
											</Cluster>
										</Cluster>
									</Alert.Description>
								</Alert.Root>
							{:else if capture.state.kind === 'recording' || capture.state.kind === 'paused'}
								<Cluster gap="sm" align="center">
									{#if capture.state.kind === 'paused'}
										<Button disabled={capture.isBusy} onclick={capture.resume}>
											<Icon name="lucide:play" class="size-3.5" />
											{t('meetings.resume')}
										</Button>
									{:else}
										<Button variant="outline" disabled={capture.isBusy} onclick={capture.pause}>
											<Icon name="lucide:pause" class="size-3.5" />
											{t('meetings.pause')}
										</Button>
									{/if}
									<Button disabled={capture.isBusy} onclick={() => saveRecordedDraft(form)}>
										{t('meetings.stop_and_save')}
									</Button>
									<Button variant="ghost" disabled={capture.isBusy} onclick={capture.discard}>
										{t('meetings.discard')}
									</Button>
									<span class="text-sm tabular-nums" role="status">
										{t(capture.state.kind === 'paused' ? 'meetings.paused' : 'meetings.recording')}
										{capture.formatDuration(capture.state.seconds)}
									</span>
								</Cluster>
							{:else}
								<Cluster gap="sm" align="center">
									<Button disabled={capture.isBusy} onclick={() => capture.start(null)}>
										<Icon name="lucide:mic" class="size-3.5" />
										{t('meetings.record')}
									</Button>
								</Cluster>
							{/if}

							<FieldControl id={`${uid}-audio`} label={t('meetings.upload_audio')}>
								<FileInput
									{ctx}
									id={`${uid}-audio`}
									kind={AUDIO_UPLOAD_KIND}
									name="meeting_recordings.audio"
									value={uploadedFiles}
									disabled={capture.isBusy}
									on_change={(next) => syncUploads(form, next)}
								/>
							</FieldControl>

							{#if capture.state.kind === 'saving'}
								<p class="text-meta" role="status">{t('meetings.uploading')}</p>
							{/if}
							<p class="text-meta">{t('meetings.auto_transcribe')}</p>
						</Stack>
					</Section>
					<Section icon="lucide:file-text" name="details" title={t('activities.details')}>
						<Grid minimum="compact">
							<Field {ctx} name="subject" />
							<Field {ctx} name="occurred_at" />
							<Field {ctx} name="contact_id" editor={scopedContact} />
							<Column span="all"><Field {ctx} name="detail" /></Column>
						</Grid>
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
						<Field {ctx} name="contact_id" editor={scopedContact} />
						<Column span="all"><Field {ctx} name="detail" /></Column>
					</Grid>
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
				{#snippet children(form)}
					<Section
						icon="lucide:calendar-days"
						first
						name="meeting"
						title={t('activities.choice.meeting')}
					>
						<Grid minimum="compact">
							<Field {ctx} name="subject" />
							<Field {ctx} name="occurred_at" />
							<Field {ctx} name="contact_id" editor={scopedContact} />
						</Grid>
					</Section>
					<Section icon="lucide:clock" name="schedule" title={t('meetings.schedule')}>
						<Stack gap="sm">
							<Inline gap="xs" align="center">
								<Checkbox
									id={`${uid}-all-day`}
									checked={allDay}
									on_checked_change={(checked) => {
										allDay = checked;
										if (checked) {
											form.set('scheduled_start_at', null);
											form.set('scheduled_end_at', null);
										} else {
											form.set('scheduled_start_on', null);
											form.set('scheduled_end_on', null);
										}
									}}
								/>
								<label for={`${uid}-all-day`} class="text-sm">{t('meetings.all_day')}</label>
							</Inline>
							<Grid minimum="compact">
								{#if allDay}
									<Field {ctx} name="scheduled_start_on" />
									<Field {ctx} name="scheduled_end_on" />
								{:else}
									<Field {ctx} name="scheduled_start_at" />
									<Field {ctx} name="scheduled_end_at" />
								{/if}
								<Field {ctx} name="location" />
								<Field {ctx} name="attendees" />
								<Field {ctx} name="calendar_notify" />
								<Column span="all"><Field {ctx} name="detail" /></Column>
							</Grid>
						</Stack>
					</Section>
				{/snippet}
			</Form>
		{/if}
	</Stack>
</div>
