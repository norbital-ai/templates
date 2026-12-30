<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { ModelPageContext, ModelRecordView, PageContext } from '@norbital-ai/fuselage/page';
	import {
		Field,
		Form,
		RecordForm,
		RecordShell,
		Section,
		Sheet,
		Table,
		type InsertOf
	} from '@norbital-ai/ui';
	import { Column, Grid } from '@norbital-ai/ui/layout';
	import type { IFCViewerFocus } from '../../../lib/viewer/types.js';
	import ActivityTimeline from '../../../lib/ActivityTimeline.svelte';
	import ProjectBimTab from './ProjectBimTab.svelte';
	import ProjectFinanceTab from './ProjectFinanceTab.svelte';
	import ProjectProgrammeTab from './ProjectProgrammeTab.svelte';

	let { view, ctx }: { view: ModelRecordView<'projects'>; ctx: ModelPageContext<'projects'> } =
		$props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const createFileCtx = $derived(ctx.with({ create: ['project_files'] }));
	const createTaskCtx = $derived(ctx.with({ create: ['tasks'] }));
	const createContractCtx = $derived(ctx.with({ create: ['contracts'] }));
	const createAdhocCostCtx = $derived(ctx.with({ create: ['adhoc_costs'] }));
	const createLogCtx = $derived(ctx.with({ create: ['sustainability_logs'] }));
	const day = ctx.clock('day');
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const id = $derived(record?.id);

	type CreateSheet =
		| null
		| { kind: 'file' }
		| { kind: 'task'; values: Partial<InsertOf<'tasks'>> }
		| {
				kind: 'contract';
				direction: 'upstream' | 'downstream';
				contract_type: 'main_contract' | 'subcontract';
		  }
		| { kind: 'adhoc_cost' }
		| { kind: 'sustainability_log' };

	type BimViewerFocus =
		| (IFCViewerFocus & { readonly kind: 'highlight' })
		| (IFCViewerFocus & { readonly kind: 'task'; readonly task: Id<'tasks'> });

	let createSheet = $state<CreateSheet>(null);
	let focus = $state<BimViewerFocus | null>(null);

	const siteSummary = $derived(
		[
			record?.address,
			record?.zones?.length ? t('zones.count_summary', { count: record.zones.length }) : ''
		]
			.filter(Boolean)
			.join(' · ') || undefined
	);
	const complianceSummary = $derived(
		[record?.bca_project_ref, record?.gfa_m2 ? `${record.gfa_m2} m²` : '', record?.bep_version]
			.filter(Boolean)
			.join(' · ') || undefined
	);
</script>

{#snippet projectSections()}
	<Section icon="lucide:building-2" first name="project" title={t('section.project')}>
		<Grid minimum="compact">
			<Field {ctx} name="project_name" />
			<Field {ctx} name="project_number" />
			<Field {ctx} name="project_role" />
			{#if record !== null}
				<Field {ctx} name="status" />
			{/if}
			<Field {ctx} name="client_id" />
			<Field {ctx} name="project_manager" />
			<Field {ctx} name="schedule_range" />
			<Field {ctx} name="currency" />
			<Field {ctx} name="autodesk_project_id" />
			<Column span="all"><Field {ctx} name="description" /></Column>
		</Grid>
	</Section>
	<Section
		icon="lucide:shield-check"
		name="sustainability_compliance"
		title={t('section.sustainability_compliance')}
		default_open={false}
		{...complianceSummary ? { summary: complianceSummary } : {}}
	>
		<Grid minimum="compact">
			<Field {ctx} name="gfa_m2" />
			<Field {ctx} name="building_typology" />
			<Field {ctx} name="green_mark_target" />
			<Field {ctx} name="sustainability_assessor" />
			<Field {ctx} name="bca_project_ref" />
			<Field {ctx} name="submission_gateway" />
			<Field {ctx} name="qualified_person" />
			<Field {ctx} name="bim_manager" />
			<Field {ctx} name="bep_version" />
			<Field {ctx} name="conquas_band_target" />
		</Grid>
	</Section>
	<Section
		icon="lucide:map-pin"
		name="site"
		title={t('section.site')}
		default_open={false}
		{...siteSummary ? { summary: siteSummary } : {}}
	>
		<Grid minimum="compact">
			<Column span="all"><Field {ctx} name="location" address="address" /></Column>
			<Column span="all"><Field {ctx} name="zones" /></Column>
		</Grid>
	</Section>
{/snippet}

{#snippet programmeTab()}
	{#if record}
		<ProjectProgrammeTab
			{ctx}
			{record}
			today={day.today}
			onInspectBim={(expressIds, label) =>
				(focus = { kind: 'highlight', label, expressIds: [...expressIds] })}
			onCreateTask={(values) => (createSheet = { kind: 'task', values })}
		/>
	{/if}
{/snippet}

{#snippet bimTab()}
	{#if record && view.mode !== 'create'}
		<ProjectBimTab
			{ctx}
			{record}
			today={day.today}
			{focus}
			onFocusChange={(next) => (focus = next)}
			onCreateTask={(values) => (createSheet = { kind: 'task', values })}
			onCreateSustainabilityLog={() => (createSheet = { kind: 'sustainability_log' })}
		/>
	{/if}
{/snippet}

{#snippet financeTab()}
	{#if record}
		<ProjectFinanceTab
			{ctx}
			{record}
			today={day.today}
			onCreateContract={(direction, contract_type) =>
				(createSheet = { kind: 'contract', direction, contract_type })}
			onCreateAdhocCost={() => (createSheet = { kind: 'adhoc_cost' })}
		/>
	{/if}
{/snippet}

{#snippet documentsTab()}
	{#if id}
		<Table
			{ctx}
			of="project_files"
			key={`project:files:${id}`}
			where={{ project_id: { eq: id } }}
			order_by={{ updated_at: 'desc' }}
			toolbar={{
				title: t('project_files.register_title'),
				new: createFileCtx ? () => (createSheet = { kind: 'file' }) : false
			}}
			columns={[
				'document_number',
				'title',
				'kind',
				'discipline',
				'current_version',
				'status',
				'zone'
			]}
		/>
	{/if}
{/snippet}

{#snippet activityTab()}
	{#if id}
		<ActivityTimeline {ctx} about={{ model: 'projects', id }} />
	{/if}
{/snippet}

{#if record}
	<RecordShell
		{ctx}
		of="projects"
		mode={view.mode}
		id={record.id}
		subtitle={['project_role', 'client_id', 'status']}
		tabs={[
			{
				name: 'programme',
				title: t('programme.tasks_title'),
				icon: 'lucide:gantt-chart',
				body: programmeTab
			},
			{
				name: 'bim',
				title: t('project.tab_bim'),
				icon: 'lucide:box',
				keep_alive: true,
				body: bimTab
			},
			{
				name: 'finance',
				title: t('project.tab_finance'),
				icon: 'lucide:banknote',
				body: financeTab
			},
			{
				name: 'documents',
				title: t('project_files.register_title'),
				icon: 'lucide:file-text',
				body: documentsTab
			},
			{
				name: 'activity',
				title: t('tasks.tab_activity'),
				icon: 'lucide:activity',
				body: activityTab
			}
		]}
	>
		<Form {ctx} of="projects" mode={view.mode} id={record.id} {record} size="content">
			{@render projectSections()}
		</Form>
	</RecordShell>
{:else}
	<RecordForm {ctx} {view} subtitle={['project_role', 'client_id', 'status']}>
		{@render projectSections()}
	</RecordForm>
{/if}

<Sheet open={createSheet !== null} on_open_change={(open) => !open && (createSheet = null)}>
	{#if createSheet?.kind === 'file' && id && createFileCtx}
		<RecordShell
			ctx={createFileCtx}
			of="project_files"
			mode="create"
			values={{ project_id: id }}
			on_done={() => (createSheet = null)}
		/>
	{:else if createSheet?.kind === 'task' && createTaskCtx}
		<RecordShell
			ctx={createTaskCtx}
			of="tasks"
			mode="create"
			values={createSheet.values}
			on_done={() => (createSheet = null)}
		/>
	{:else if createSheet?.kind === 'contract' && id && createContractCtx}
		<RecordShell
			ctx={createContractCtx}
			of="contracts"
			mode="create"
			values={{
				project_id: id,
				direction: createSheet.direction,
				contract_type: createSheet.contract_type,
				currency: record?.currency ?? 'SGD'
			}}
			on_done={() => (createSheet = null)}
		/>
	{:else if createSheet?.kind === 'adhoc_cost' && id && createAdhocCostCtx}
		<RecordShell
			ctx={createAdhocCostCtx}
			of="adhoc_costs"
			mode="create"
			values={{ project_id: id }}
			on_done={() => (createSheet = null)}
		/>
	{:else if createSheet?.kind === 'sustainability_log' && id && createLogCtx}
		<RecordShell
			ctx={createLogCtx}
			of="sustainability_logs"
			mode="create"
			values={{ project_id: id }}
			on_done={() => (createSheet = null)}
		/>
	{/if}
</Sheet>
