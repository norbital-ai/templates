<script lang="ts">
	/**
	 * A job. Its Record is the scope of work and decisions extracted from its activities (images and voice notes
	 * included) and documents: each item says whether it was extracted or edited and which activities it came from;
	 * editing makes it manual, which re-extraction keeps. The Documents tab renders the job's catalogue documents (the SOW)
	 * from those values; Activities is where meetings are recorded.
	 */
	import RunProgress from '../../../../lib/RunProgress.svelte';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { id_of } from '@norbital-ai/fuselage';
	import { Option, Schema } from 'effect';
	import * as Predicate from 'effect/Predicate';
	import type { RecordSection, RecordView } from '@norbital-ai/ui';
	import {
		Button,
		EmptyState,
		Field,
		Form,
		ReadonlyMarkdown,
		RecordShell,
		RunStatus,
		Section,
		Sheet,
		Table,
		use_act
	} from '@norbital-ai/ui';
	import { Column, Grid, Stack } from '@norbital-ai/ui/layout';
	import ActivityTimeline from '../../../../lib/ActivityTimeline.svelte';
	import DocumentTab from '../../../../lib/DocumentTab.svelte';
	let { view, ctx }: { view: RecordView<'projects'>; ctx: PageContext } = $props();
	const t = ctx.t;
	let creating = $state<'document' | 'issue' | null>(null);
	const sowFields = [
		'overview',
		'definitions',
		'implementation_scope',
		'data_migration',
		'milestones',
		'uat_tests',
		'fees',
		'decisions'
	] as const;
	/** The job's own facts; its customer is picked on create only (the update refuses moving a job). */
	const jobFields = ['name', 'lead_contact_id', 'signatory', 'status', 'target_on'] as const;
	const createFields = ['company_id', ...jobFields] as const;
	const fields = [...jobFields, 'capture_rules', ...sowFields] as const;
	const jobSection: RecordSection = {
		name: 'job',
		icon: 'lucide:briefcase',
		title: t('models.projects.singular'),
		fields: [...jobFields, 'capture_rules']
	};
	const sections: RecordSection[] = [
		jobSection,
		{
			name: 'sow',
			icon: 'lucide:file-text',
			title: t('jobs.sow_content'),
			hint: t('jobs.generate_help'),
			fields: [...sowFields]
		}
	];
	let run = $state<string | null>(null);
	const record = $derived(view.mode !== 'create' ? view.record : null);
	/** The activities and documents the scope of work cites, by id. */
	const sources = $derived(
		record === null
			? []
			: [
					...new Set(
						[
							...(record.definitions ?? []),
							...(record.implementation_scope ?? []),
							...(record.data_migration ?? []),
							...(record.milestones ?? []),
							...(record.uat_tests ?? []),
							...(record.fees ?? []),
							...(record.decisions ?? [])
						].flatMap((item) => item.sources ?? [])
					)
				]
	);
	const idsOf = <C extends 'activities' | 'project_documents'>(model: C) =>
		sources.flatMap((source) => Option.toArray(Schema.decodeUnknownOption(id_of(model))(source)));
	// Citations name the cited activities and documents of the job by subject and title.
	const cited = $derived(
		record === null || sources.length === 0
			? null
			: ctx.query({
					activities: {
						where: { project_id: { eq: record.id }, id: { in: idsOf('activities') } },
						fields: ['subject'],
						limit: sources.length
					},
					project_documents: {
						where: { project_id: { eq: record.id }, id: { in: idsOf('project_documents') } },
						fields: ['title'],
						limit: sources.length
					}
				})
	);
	const names = $derived(
		new Map<string, string>([
			...(cited?.current?.activities.rows ?? []).map((r): [string, string] => [r.id, r.subject]),
			...(cited?.current?.project_documents.rows ?? []).map((r): [string, string] => [
				r.id,
				r.title
			])
		])
	);
	type Cited = { origin?: 'generated' | 'manual' | null; sources?: readonly string[] | null };
	type SowRow = {
		readonly id: string;
		readonly _manual: boolean;
		readonly _cites: string;
		readonly [key: string]: string | boolean;
	};
	const join = (values: readonly string[] | null | undefined) => (values ?? []).join(' · ');
	const cites = (item: Cited) =>
		(item.sources ?? []).map((source) => names.get(source)).filter((name) => name !== undefined);
	const makeRow = (
		prefix: string,
		index: number,
		item: Cited,
		entries: Record<string, string>
	): SowRow => ({
		id: `${prefix}-${index}`,
		_manual: item.origin === 'manual',
		_cites: cites(item).join('; '),
		...entries
	});
	/** Each scope-of-work list as its table: the columns a reader scans, in reading order, and each item's cells. */
	const sowLists = $derived(
		record === null
			? []
			: [
					{
						field: 'definitions' as const,
						columns: ['term', 'meaning'] as const,
						rows: (record.definitions ?? []).map((i, idx) =>
							makeRow('definitions', idx, i, { term: i.term, meaning: i.meaning })
						)
					},
					{
						field: 'implementation_scope' as const,
						columns: ['feature', 'included', 'dependencies'] as const,
						rows: (record.implementation_scope ?? []).map((i, idx) =>
							makeRow('implementation_scope', idx, i, {
								feature: i.feature,
								included: join(i.included),
								dependencies: join(i.dependencies)
							})
						)
					},
					{
						field: 'data_migration' as const,
						columns: ['data', 'included', 'format'] as const,
						rows: (record.data_migration ?? []).map((i, idx) =>
							makeRow('data_migration', idx, i, {
								data: i.data,
								included: join(i.included),
								format: i.format
							})
						)
					},
					{
						field: 'milestones' as const,
						columns: ['timeline', 'milestone', 'due_on', 'client_review'] as const,
						rows: (record.milestones ?? []).map((i, idx) =>
							makeRow('milestones', idx, i, {
								timeline: i.timeline,
								milestone: i.milestone,
								due_on: i.due_on ?? '',
								client_review: i.client_review ?? ''
							})
						)
					},
					{
						field: 'uat_tests' as const,
						columns: ['ref', 'name', 'objective', 'expected_result'] as const,
						rows: (record.uat_tests ?? []).map((i, idx) =>
							makeRow('uat_tests', idx, i, {
								ref: i.ref,
								name: i.name,
								objective: i.objective,
								expected_result: i.expected_result
							})
						)
					},
					{
						field: 'fees' as const,
						columns: ['item', 'includes', 'fee'] as const,
						rows: (record.fees ?? []).map((i, idx) =>
							makeRow('fees', idx, i, { item: i.item, includes: i.includes, fee: i.fee })
						)
					},
					{
						field: 'decisions' as const,
						columns: ['decision', 'decided_on'] as const,
						rows: (record.decisions ?? []).map((i, idx) =>
							makeRow('decisions', idx, i, {
								decision: i.decision,
								decided_on: i.decided_on ?? ''
							})
						)
					}
				]
	);
	const act = use_act(ctx);
	const extract = () => {
		if (record === null) return;
		const handle = ctx.run('update_requirements', { project: record.id });
		run = handle.id;
		act.run(handle);
	};
</script>

{#snippet header()}
	<Button variant="outline" onclick={extract}>{t('jobs.generate')}</Button>

	<RunProgress label={t('jobs.generate')} {run}>
		{#if run}<RunStatus {ctx} automation="update_requirements" {run} />{/if}
	</RunProgress>
{/snippet}
{#snippet origin(manual: boolean)}
	<span class="text-meta">{t(manual ? 'jobs.origin.manual' : 'jobs.origin.generated')}</span>
{/snippet}
{#snippet sourcesCell({ row }: { row: SowRow })}
	<Stack gap="none">
		{@render origin(row._manual)}
		{#if row._cites}<p class="text-meta">{row._cites}</p>{/if}
	</Stack>
{/snippet}
{#snippet sowTable({ name }: { name: string })}
	{@const list = sowLists.find((one) => one.field === name)}
	{#if list === undefined || list.rows.length === 0}
		<p class="text-meta">—</p>
	{:else}
		<Table
			{ctx}
			of={list.rows}
			key={`sow-${name}`}
			controlled
			embedded
			toolbar={false}
			columns={[
				...list.columns.map((column) => ({
					field: column,
					label: t(`jobs.column.${column}`),
					kind: { kind: 'text' as const }
				})),
				{
					field: '_cites',
					label: t('jobs.sources'),
					kind: { kind: 'text' as const },
					cell: sourcesCell
				}
			]}
		/>
	{/if}
{/snippet}
{#snippet overviewView({ value }: { value: unknown })}
	{#if Predicate.isString(value) && value !== ''}
		{@render origin(record?.manual_fields?.includes('overview') ?? false)}
		<ReadonlyMarkdown {value} />
	{:else}<p class="text-meta">—</p>{/if}
{/snippet}
{#snippet body(shown: RecordView)}
	{#if record !== null}
		<!-- one form either way: read, every scope-of-work list is its table; editing, the same lists edit as tables -->
		<Form
			{ctx}
			of="projects"
			mode="update"
			id={record.id}
			{record}
			{fields}
			readonly={shown.mode !== 'edit'}
		>
			{#snippet children()}
				<Section icon="lucide:briefcase" first name="job" title={t('models.projects.singular')}>
					<Grid minimum="compact">
						{#each jobFields as name (name)}<Field {ctx} {name} />{/each}
						<Column span="all"><Field {ctx} name="capture_rules" /></Column>
					</Grid>
				</Section>
				<Section
					icon="lucide:file-text"
					name="sow"
					title={t('jobs.sow_content')}
					hint={t('jobs.generate_help')}
				>
					{#if record.generation_error}
						<p role="alert" class="text-sm text-destructive">{record.generation_error}</p>
					{/if}
					{#if shown.mode !== 'edit' && !record.overview && sowLists.every((list) => list.rows.length === 0)}
						<EmptyState variant="inset" title={t('jobs.outputs_empty')} />
					{:else}
						<Field {ctx} name="overview" view={overviewView} />
						{#each sowLists as list (list.field)}
							<Field {ctx} name={list.field} view={sowTable} />
						{/each}
					{/if}
				</Section>
			{/snippet}
		</Form>
	{/if}
{/snippet}
{#snippet activities()}
	{#if record?.company_id}{#key record.id}<ActivityTimeline
				{ctx}
				company={record.company_id}
				project={record.id}
			/>{/key}{/if}
{/snippet}
{#snippet job_documents()}
	{#if record?.company_id}{#key record.id}<DocumentTab
				{ctx}
				company={record.company_id}
				project={record.id}
			/>{/key}{/if}
{/snippet}
{#snippet documents()}
	{#if record}<Table
			{ctx}
			of="project_documents"
			key="job-documents"
			toolbar={{ new: () => (creating = 'document') }}
			where={{ project_id: { eq: record.id } }}
			columns={['title', 'kind', 'received_on']}
		/>{/if}
{/snippet}
{#snippet issues()}
	{#if record}<Table
			{ctx}
			of="issues"
			key="job-issues"
			toolbar={{ title: false, new: () => (creating = 'issue') }}
			where={{ project_id: { eq: record.id } }}
			order_by={{ raised_on: 'desc' }}
			columns={['title', 'severity', 'status', 'owner_id', 'raised_on', 'resolved_on']}
		/>{/if}
{/snippet}
{#if record === null}
	<RecordShell
		{ctx}
		of="projects"
		mode="create"
		values={view.mode === 'create' ? view.values : {}}
		fields={[...createFields, 'capture_rules']}
		sections={[{ ...jobSection, fields: [...createFields, 'capture_rules'] }]}
	/>
{:else}
	<RecordShell
		{ctx}
		of="projects"
		id={record.id}
		subtitle={['company_id']}
		{fields}
		{sections}
		actions={header}
		tabs={[
			{
				name: 'activities',
				title: t('crm.section.activities'),
				icon: 'lucide:activity',
				body: activities
			},
			{
				name: 'job_documents',
				title: t('customer.documents'),
				icon: 'lucide:file-signature',
				body: job_documents
			},
			{
				name: 'documents',
				title: t('crm.section.documents'),
				icon: 'lucide:file-text',
				body: documents
			},
			{
				name: 'issues',
				title: t('models.issues.label'),
				icon: 'lucide:circle-alert',
				body: issues
			}
		]}
		children={body}
	/>
{/if}

<Sheet
	open={creating !== null}
	on_open_change={(open) => {
		if (!open) creating = null;
	}}
	title={creating === 'issue' ? t('jobs.new_issue') : t('crm.section.documents')}
>
	{#if record?.company_id && creating === 'document'}
		<RecordShell
			{ctx}
			of="project_documents"
			mode="create"
			values={{ company: record.company_id, project_id: record.id }}
			fields={['title', 'kind', 'attachment', 'markdown_body', 'received_on']}
			on_done={() => (creating = null)}
		/>
	{:else if record?.company_id && creating === 'issue'}
		<RecordShell
			{ctx}
			of="issues"
			mode="create"
			values={{ company: record.company_id, project_id: record.id }}
			fields={[
				'title',
				'severity',
				'status',
				'owner_id',
				'raised_on',
				'resolved_on',
				'description'
			]}
			on_done={() => (creating = null)}
		/>
	{/if}
</Sheet>
