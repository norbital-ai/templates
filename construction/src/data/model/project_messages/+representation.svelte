<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { Column, Grid } from '@norbital-ai/ui/layout';
	import {
		Button,
		enum_text,
		Field,
		Form,
		Icon,
		RecordForm,
		RecordShell,
		Section,
		Table,
		use_act
	} from '@norbital-ai/ui';
	import { refile } from '../../../service/message_intake/+service.js';

	let {
		view,
		ctx
	}: { view: ModelRecordView<'project_messages'>; ctx: ModelPageContext<'project_messages'> } =
		$props();
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const extractCtx = $derived(ctx.with({ update: ['project_messages'] }));
	const made = $derived.by(() => {
		if (!record) return null;
		const count = {
			name: 'default',
			where: { source_message_id: { eq: record.id } },
			aggregate: { count: true }
		} as const;
		return {
			tasks: ctx.query.tasks(count),
			activities: ctx.query.activities(count),
			contracts: ctx.query.contracts(count),
			commercial_documents: ctx.query.commercial_documents(count)
		};
	});
	const madeModels = $derived(
		(['tasks', 'activities', 'contracts', 'commercial_documents'] as const).filter(
			(model) => (made?.[model].current?.count ?? 0) > 0
		)
	);
	const extract = use_act(ctx);
	const again = $derived(record && refile(record));

	const rawT = (key: string): string => {
		const words: { t(k: string): string } = ctx;
		return words.t(key);
	};

	const transcriptionLabel = $derived(
		record?.transcription && record.transcription !== 'none'
			? enum_text(record.transcription, {
					t: rawT,
					model: 'project_messages',
					field: 'transcription'
				})
			: undefined
	);
	const routingSummary = $derived(
		record
			? `${enum_text(record.classification, {
					t: rawT,
					model: 'project_messages',
					field: 'classification'
				})} · ${enum_text(record.extraction_status, {
					t: rawT,
					model: 'project_messages',
					field: 'extraction_status'
				})}`
			: undefined
	);
</script>

{#snippet madeTasks()}
	{#if record}
		<Table
			{ctx}
			of="tasks"
			key={`message:${record.id}:tasks`}
			where={{ source_message_id: { eq: record.id } }}
			toolbar={{ new: false, select: false, filter: false, export: false }}
			columns={['task_code', 'title', 'status', 'progress_pct']}
		/>
	{/if}
{/snippet}

{#snippet madeActivities()}
	{#if record}
		<Table
			{ctx}
			of="activities"
			key={`message:${record.id}:activities`}
			where={{ source_message_id: { eq: record.id } }}
			toolbar={{ new: false, select: false, filter: false, export: false }}
			columns={['title', 'occurred_at', 'about', 'description']}
		/>
	{/if}
{/snippet}

{#snippet madeContracts()}
	{#if record}
		<Table
			{ctx}
			of="contracts"
			key={`message:${record.id}:contracts`}
			where={{ source_message_id: { eq: record.id } }}
			toolbar={{ new: false, select: false, filter: false, export: false }}
			columns={['contract_number', 'title', 'direction', 'contract_value', 'status']}
		/>
	{/if}
{/snippet}

{#snippet madeDocuments()}
	{#if record}
		<Table
			{ctx}
			of="commercial_documents"
			key={`message:${record.id}:commercial_documents`}
			where={{ source_message_id: { eq: record.id } }}
			toolbar={{ new: false, select: false, filter: false, export: false }}
			columns={['doc_type', 'external_reference', 'direction', 'subtotal', 'status']}
		/>
	{/if}
{/snippet}

{#snippet headerActions()}
	{#if extractCtx && record && again}
		<Button
			variant="outline"
			disabled={extract.pending}
			onclick={() =>
				extract.run(
					extractCtx.update.project_messages([
						{ target: { id: record.id, revision: record.revision }, set: again }
					]),
					{ saved: ctx.t('messages.retry_queued') }
				)}
		>
			<Icon name="lucide:wand-sparkles" class="size-3.5" />
			{ctx.t(
				record.project_id === null ? 'messages.retry_transcription' : 'messages.reextract_now'
			)}
		</Button>
	{/if}
{/snippet}

{#snippet messageSections()}
	<Section icon="lucide:message-square-text" first name="message" title={ctx.t('section.message')}>
		<Grid minimum="compact">
			<Field {ctx} name="subject" />
			<Field {ctx} name="transport" />
			<Field {ctx} name="direction" />
			<Field {ctx} name="sender_name" />
			<Field {ctx} name="handle" />
			<Field {ctx} name="occurred_at" />
			<Field {ctx} name="project_id" />
			<Field {ctx} name="contact_id" />
			<Column span="all"><Field {ctx} name="detail" /></Column>
		</Grid>
	</Section>

	<Section
		icon="lucide:paperclip"
		name="media"
		title={ctx.t('section.attachments_and_voice')}
		default_open={(record?.attachments?.length ?? 0) > 0 || record?.recording != null}
		{...transcriptionLabel ? { summary: transcriptionLabel } : {}}
	>
		<Grid minimum="compact">
			<Field {ctx} name="recording" />
			<Field {ctx} name="transcription" />
			{#if record?.transcription_error}
				<Column span="all"><Field {ctx} name="transcription_error" readonly /></Column>
			{/if}
			<Column span="all"><Field {ctx} name="attachments" /></Column>
		</Grid>
	</Section>

	<Section
		icon="lucide:sparkles"
		name="routing"
		title={ctx.t('section.routing_and_extraction')}
		default_open={false}
		{...routingSummary ? { summary: routingSummary } : {}}
	>
		<Grid minimum="compact">
			<Field {ctx} name="classification" />
			{#if record?.classified_by != null}
				<Field {ctx} name="classified_by" readonly />
			{/if}
			<Field {ctx} name="extraction_status" />
			{#if record?.extracted_at != null}
				<Field {ctx} name="extracted_at" readonly />
			{/if}
			<Column span="all"><Field {ctx} name="reason" /></Column>
			{#if record?.extraction_summary}
				<Column span="all"><Field {ctx} name="extraction_summary" readonly /></Column>
			{/if}
		</Grid>
	</Section>
{/snippet}

{#if record}
	<RecordShell
		{ctx}
		of="project_messages"
		mode={view.mode}
		id={record.id}
		subtitle={['transport', 'sender_name', 'classification']}
		actions={headerActions}
		tabs={madeModels.map((model) => ({
			name: model,
			title: ctx.t(`models.${model}.label`),
			count: made?.[model].current?.count ?? 0,
			body: {
				tasks: madeTasks,
				activities: madeActivities,
				contracts: madeContracts,
				commercial_documents: madeDocuments
			}[model]
		}))}
	>
		<Form {ctx} of="project_messages" mode={view.mode} id={record.id} {record}>
			{@render messageSections()}
		</Form>
	</RecordShell>
{:else}
	<RecordForm
		{ctx}
		{view}
		subtitle={['transport', 'sender_name', 'classification']}
		actions={headerActions}
	>
		{@render messageSections()}
	</RecordForm>
{/if}
