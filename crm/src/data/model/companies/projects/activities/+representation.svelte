<script lang="ts">
	/**
	 * An activity: meetings and recordings open in `MeetingActivity`; notes, calls, milestones and
	 * messages open in `RecordShell` with any voice-note audio shown inline (no single-file tab).
	 */
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import type { RecordSection } from '@norbital-ai/ui';
	import ActivityCreate from '../../../../../lib/ActivityCreate.svelte';
	import MeetingActivity from '../../../../../lib/MeetingActivity.svelte';
	import { Badge, Field, Form, RecordShell, Section, Show } from '@norbital-ai/ui';
	import { Column, Grid, Inline, Stack } from '@norbital-ai/ui/layout';

	let { view, ctx }: { view: ModelRecordView<'activities'>; ctx: ModelPageContext<'activities'> } =
		$props();
	const t = ctx.t;
	const salesCtx = $derived(ctx.for('sales'));
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const isMessage = $derived(record?.kind === 'message');
	const fields = $derived([
		'subject',
		'kind',
		'occurred_at',
		'company',
		'project_id',
		'contact_id',
		'detail',
		...(isMessage
			? (['transport', 'source_user', 'handle', 'classification', 'reason'] as const)
			: ([] as const))
	] as const);
	const sections = $derived<RecordSection[]>([
		{
			name: 'activity',
			icon: 'lucide:activity',
			title: t('models.activities.singular'),
			fields: ['subject', 'kind', 'occurred_at', 'company', 'project_id', 'contact_id', 'detail']
		},
		...(isMessage
			? [
					{
						name: 'source',
						icon: 'lucide:link',
						title: t('activities.source_details'),
						fields: ['transport', 'source_user', 'handle', 'classification', 'reason'],
						default_open: false
					}
				]
			: [])
	]);

	const voiceNoteQuery = $derived(
		record === null || record.kind === 'meeting' || record.kind === 'recording'
			? null
			: ctx.query.meeting_recordings({
					name: 'row',
					where: { meeting: { eq: record.id } },
					limit: 5,
					omit: ['segments', 'language']
				})
	);
	const voiceRecordings = $derived(voiceNoteQuery?.current?.rows ?? []);
</script>

{#snippet messageBody(shown: { readonly mode: 'create' | 'view' | 'edit' })}
	{#if record !== null}
		<Form
			{ctx}
			of="activities"
			mode="update"
			id={record.id}
			{record}
			{fields}
			readonly={shown.mode !== 'edit'}
		>
			{#snippet children()}
				<Section
					icon="lucide:activity"
					first
					name="activity"
					title={t('models.activities.singular')}
				>
					<Grid minimum="compact">
						<Field {ctx} name="subject" />
						<Field {ctx} name="kind" />
						<Field {ctx} name="occurred_at" />
						<Field {ctx} name="company" />
						<Field {ctx} name="project_id" />
						<Field {ctx} name="contact_id" />
						<Column span="all"><Field {ctx} name="detail" /></Column>
					</Grid>
					{#if voiceRecordings.length > 0}
						<Stack gap="xs">
							{#each voiceRecordings as rec (rec.id)}
								<Inline justify="between" align="center" gap="sm">
									<span class="text-label">{rec.title ?? rec.audio.name}</span>
									<Badge
										variant={rec.transcription === 'done'
											? 'success'
											: rec.transcription === 'failed' || rec.transcription === 'unavailable'
												? 'destructive'
												: 'outline'}
									>
										{t(`models.meetings.fields.transcription.${rec.transcription}`)}
									</Badge>
								</Inline>
								<Show
									{ctx}
									kind={{ kind: 'file', accept: ['audio/*', 'video/*'], max: '20MiB' }}
									value={rec.audio}
									readonly
								/>
							{/each}
						</Stack>
					{/if}
				</Section>
				{#if isMessage}
					<Section
						icon="lucide:link"
						name="source"
						title={t('activities.source_details')}
						default_open={false}
					>
						<Grid minimum="compact">
							<Field {ctx} name="transport" />
							<Field {ctx} name="source_user" />
							<Field {ctx} name="handle" />
							<Field {ctx} name="classification" />
							<Column span="all"><Field {ctx} name="reason" /></Column>
						</Grid>
					</Section>
				{/if}
			{/snippet}
		</Form>
	{/if}
{/snippet}

{#if view.mode !== 'create' && (view.record.kind === 'meeting' || view.record.kind === 'recording')}
	<MeetingActivity {ctx} {view} />
{:else if view.mode !== 'create'}
	<RecordShell {ctx} of="activities" id={view.record.id} {sections} {fields}>
		{#snippet children(shown)}{@render messageBody(shown)}{/snippet}
	</RecordShell>
{:else}
	<RecordShell {ctx} of="activities" mode="create" values={view.values} {sections} {fields}>
		{#snippet children()}
			{#if salesCtx !== null}<ActivityCreate ctx={salesCtx} values={view.values} />{/if}
		{/snippet}
	</RecordShell>
{/if}
