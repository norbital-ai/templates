<script lang="ts">
	/**
	 * A company — a lead in the pipeline or a converted client: its general view (customer details, contacts,
	 * uploaded files, cited Markdown research & formatted use cases, profile, and notes), plus its Jobs,
	 * Activities, Document (its Google Doc), Potential projects, and Tasks tabs.
	 */
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Predicate } from 'effect';
	import type { RecordView } from '@norbital-ai/ui';
	import {
		Button,
		Field,
		Form,
		Icon,
		RecordShell,
		Section,
		Sheet,
		Table,
		use_act
	} from '@norbital-ai/ui';
	import { Column, Grid } from '@norbital-ai/ui/layout';
	import ActivityTimeline from '../../../lib/ActivityTimeline.svelte';
	import GoogleDoc from '../../../lib/GoogleDoc.svelte';
	import ResearchView from '../../../lib/ResearchView.svelte';

	let { view, ctx }: { view: RecordView<'companies'>; ctx: PageContext } = $props();
	const t = ctx.t;
	let creating = $state<'contact' | 'project' | 'potential_project' | 'task' | null>(null);

	const customerFields = [
		'name',
		'stage',
		'owner',
		'progress',
		'uen',
		'address',
		'website',
		'domain',
		'region',
		'follow_up_days',
		'google_doc'
	] as const;
	const fields = [
		...customerFields,
		'documents',
		'industry',
		'description',
		'preferences',
		'research',
		'use_cases',
		'notes'
	] as const;
	const record = $derived(view.mode !== 'create' ? view.record : null);

	const act = use_act(ctx);
	const research = () => {
		if (record === null || act.pending) return;
		act.run(ctx.run('research_lead', { company: record.id, force: true }));
	};
	const setPotentialProjectStatus = (
		row: { readonly id: Id<'potential_projects'>; readonly revision: number },
		status: 'kept' | 'discarded'
	) =>
		ctx.act({
			'potential_projects.update': [
				{ target: { id: row.id, revision: row.revision }, set: { status } }
			]
		});
	const createTitle = $derived(
		creating === 'project'
			? t('customer.new_job')
			: creating === 'potential_project'
				? t('customer.new_potential_project')
				: creating === 'task'
					? t('customer.new_task')
					: t('customer.new_contact')
	);
</script>

{#snippet headerActions()}
	{#if record !== null}
		<Button variant="outline" disabled={act.pending} onclick={research}>
			<Icon name="lucide:sparkles" class="size-3.5" />
			{t(record.researched_at == null ? 'lead.research_action' : 'lead.research_again')}
		</Button>
	{/if}
{/snippet}

{#snippet researchFieldView({ value }: { value: unknown })}
	<ResearchView
		mode="research"
		research={Predicate.isString(value) ? value : null}
		emptyText="—"
		copyLabel={t('common.copy')}
		copiedLabel={t('common.copied')}
		openSourceLabel={t('component.open_source')}
	/>
{/snippet}

{#snippet useCasesFieldView({ value }: { value: unknown })}
	<ResearchView
		mode="use_cases"
		research={record?.research}
		useCases={Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : null}
		emptyText="—"
		copyLabel={t('common.copy')}
		copiedLabel={t('common.copied')}
		openSourceLabel={t('component.open_source')}
	/>
{/snippet}

{#snippet body(shown: RecordView)}
	{#if record !== null}
		<Form
			{ctx}
			of="companies"
			mode="update"
			id={record.id}
			{record}
			{fields}
			readonly={shown.mode !== 'edit'}
		>
			{#snippet children()}
				<Section
					icon="lucide:user-round"
					first
					name="customer"
					title={t('models.companies.singular')}
				>
					<Grid minimum="compact">
						{#each customerFields as name (name)}<Field {ctx} {name} />{/each}
					</Grid>
				</Section>
				<Section icon="lucide:contact-round" name="contacts" title={t('crm.section.contacts')}>
					<Table
						{ctx}
						of="contacts"
						key="customer-contacts-main"
						toolbar={{ title: false, new: () => (creating = 'contact') }}
						where={{ company_id: { eq: record.id } }}
						columns={['full_name', 'job_title', 'seniority', 'email', 'phone', 'company_signatory']}
					/>
				</Section>
				<Section
					icon="lucide:file-text"
					name="documents"
					title={t('models.companies.fields.documents')}
				>
					<Field {ctx} name="documents" />
				</Section>
				<Section
					icon="lucide:search"
					name="research"
					title={t('lead.research')}
					hint={t('lead.research_hint')}
				>
					{#if record.research_error}<p role="alert" class="text-sm text-destructive">
							{record.research_error}
						</p>{/if}
					<Field {ctx} name="research" view={researchFieldView} />
					<Field {ctx} name="use_cases" view={useCasesFieldView} />
				</Section>
				<Section
					icon="lucide:user-check"
					name="profile"
					title={t('customer.profile')}
					hint={t('customer.profile_hint')}
				>
					{#if record.profile_error}<p role="alert" class="text-sm text-destructive">
							{record.profile_error}
						</p>{/if}
					<Grid minimum="compact">
						<Field {ctx} name="industry" />
						<Field {ctx} name="description" />
						<Column span="all"><Field {ctx} name="preferences" /></Column>
						<Column span="all"><Field {ctx} name="notes" /></Column>
					</Grid>
				</Section>
			{/snippet}
		</Form>
	{/if}
{/snippet}

{#snippet projects()}
	{#if record}
		<Table
			{ctx}
			of="projects"
			key="company-projects"
			toolbar={{ title: false, new: () => (creating = 'project') }}
			where={{ company_id: { eq: record.id } }}
			order_by={{ target_on: 'asc' }}
			columns={['name', 'status', 'lead_contact_id', 'signatory', 'target_on']}
		/>
	{/if}
{/snippet}

{#snippet activities()}
	{#if record}{#key record.id}<ActivityTimeline {ctx} company={record.id} />{/key}{/if}
{/snippet}

{#snippet document()}
	{#if record}<GoogleDoc {ctx} link={record.google_doc} name={record.name} />{/if}
{/snippet}

{#snippet potentialProjects()}
	{#if record}
		<Table
			{ctx}
			of="potential_projects"
			key="company-potential-projects"
			toolbar={{ title: false, new: () => (creating = 'potential_project') }}
			where={{ company: { eq: record.id } }}
			order_by={{ rank: 'asc' }}
			reorder_by="rank"
			columns={['rank', 'summary', 'status']}
			actions={[
				{
					label: t('potential_projects.keep'),
					run: (row) => setPotentialProjectStatus(row, 'kept')
				},
				{
					label: t('potential_projects.discard'),
					run: (row) => setPotentialProjectStatus(row, 'discarded')
				}
			]}
		/>
	{/if}
{/snippet}

{#snippet tasks()}
	{#if record}
		<Table
			{ctx}
			of="tasks"
			key="company-tasks"
			toolbar={{ title: false, new: () => (creating = 'task') }}
			where={{ company: { eq: record.id } }}
			initial_filter={{ status: { eq: 'open' } }}
			order_by={{ due_on: 'asc' }}
			columns={['subject', 'kind', 'project_id', 'contact_id', 'owner', 'due_on', 'status']}
		/>
	{/if}
{/snippet}

{#if record === null}
	<RecordShell
		{ctx}
		of="companies"
		mode="create"
		values={view.mode === 'create' ? view.values : {}}
		{fields}
		sections={[
			{
				name: 'customer',
				icon: 'lucide:user-round',
				title: t('models.companies.singular'),
				fields: [...customerFields, 'notes']
			},
			{
				name: 'documents',
				icon: 'lucide:file-text',
				title: t('models.companies.fields.documents'),
				fields: ['documents']
			}
		]}
	/>
{:else}
	<RecordShell
		{ctx}
		of="companies"
		id={record.id}
		{fields}
		actions={headerActions}
		tabs={[
			{
				name: 'projects',
				title: t('models.projects.label'),
				icon: 'lucide:folder-kanban',
				body: projects
			},
			{
				name: 'activities',
				title: t('crm.section.activities'),
				icon: 'lucide:activity',
				body: activities
			},
			{
				name: 'google_doc',
				title: t('google_doc.title'),
				icon: 'lucide:file-pen-line',
				body: document,
				keep_alive: true
			},
			{
				name: 'potential_projects',
				title: t('models.potential_projects.plural'),
				icon: 'lucide:lightbulb',
				body: potentialProjects
			},
			{
				name: 'tasks',
				title: t('models.tasks.label'),
				icon: 'lucide:list-checks',
				body: tasks
			}
		]}
	>
		{#snippet children(shown)}{@render body(shown)}{/snippet}
	</RecordShell>
{/if}

<Sheet
	open={creating !== null}
	on_open_change={(open) => {
		if (!open) creating = null;
	}}
	title={createTitle}
>
	{#if record && creating === 'contact'}
		<RecordShell
			{ctx}
			of="contacts"
			mode="create"
			values={{ company_id: record.id }}
			on_done={() => (creating = null)}
		/>
	{:else if record && creating === 'project'}
		<RecordShell
			{ctx}
			of="projects"
			mode="create"
			values={{ company_id: record.id }}
			on_done={() => (creating = null)}
		/>
	{:else if record && creating === 'potential_project'}
		<RecordShell
			{ctx}
			of="potential_projects"
			mode="create"
			values={{ company: record.id, status: 'kept' }}
			fields={['summary', 'rank', 'status']}
			on_done={() => (creating = null)}
		/>
	{:else if record && creating === 'task'}
		<RecordShell
			{ctx}
			of="tasks"
			mode="create"
			values={{ company: record.id }}
			on_done={() => (creating = null)}
		/>
	{/if}
</Sheet>
