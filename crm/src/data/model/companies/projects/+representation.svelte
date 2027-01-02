<script lang="ts">
	import RunProgress from '../../../../lib/RunProgress.svelte';
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { id_of, type Id } from '@norbital-ai/fuselage';
	import { Option, Schema } from 'effect';
	import * as Predicate from 'effect/Predicate';
	import type { FieldEditor, RecordSection } from '@norbital-ai/ui';
	import {
		Badge,
		Button,
		EmptyState,
		Field,
		Form,
		Picker,
		ReadonlyMarkdown,
		RecordShell,
		RunStatus,
		Section,
		Sheet,
		Surface,
		Table,
		use_act
	} from '@norbital-ai/ui';
	import { Cluster, Column, Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import ActivityTimeline from '../../../../lib/ActivityTimeline.svelte';
	import Documents from '../../../../lib/Documents.svelte';

	let { view, ctx }: { view: ModelRecordView<'projects'>; ctx: ModelPageContext<'projects'> } =
		$props();
	const t = ctx.t;
	const salesCtx = $derived(ctx.for('sales'));
	let creating = $state(false);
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
	const jobFields = [
		'name',
		'status',
		'target_on',
		'lead_contact_id',
		'signatory',
		'summary'
	] as const;
	const scopedCompany = $derived(view.mode === 'create' ? (view.values.company_id ?? null) : null);
	let pickedCompany = $state<Id<'companies'> | null>(null);
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const activeCompany = $derived(record?.company_id ?? scopedCompany ?? pickedCompany);
	const contactWhere = $derived(
		activeCompany === null ? undefined : { company_id: { eq: activeCompany } }
	);
	const createFields = $derived(
		scopedCompany === null
			? (['company_id', ...jobFields, 'capture_rules'] as const)
			: ([...jobFields, 'capture_rules'] as const)
	);
	const fields = [...jobFields, 'capture_rules', ...sowFields] as const;
	const jobSection = $derived<RecordSection>({
		name: 'job',
		icon: 'lucide:briefcase',
		title: t('models.projects.singular'),
		fields: [...jobFields, 'capture_rules']
	});
	const sections = $derived<RecordSection[]>([
		jobSection,
		{
			name: 'sow',
			icon: 'lucide:file-text',
			title: t('jobs.sow_content'),
			hint: t('jobs.generate_help'),
			fields: [...sowFields]
		}
	]);
	let run = $state<string | null>(null);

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
	const citedActivities = $derived(
		record === null || sources.length === 0
			? null
			: ctx.query.activities({
					name: 'timeline',
					where: { project_id: { eq: record.id }, id: { in: idsOf('activities') } },
					limit: sources.length,
					omit: ['company', 'project_id']
				})
	);
	const citedDocuments = $derived(
		record === null || sources.length === 0
			? null
			: ctx.query.project_documents({
					name: 'card',
					where: { project_id: { eq: record.id }, id: { in: idsOf('project_documents') } },
					limit: sources.length
				})
	);
	const names = $derived(
		new Map<string, string>([
			...(citedActivities?.current?.rows ?? []).map((r): [string, string] => [r.id, r.subject]),
			...(citedDocuments?.current?.rows ?? []).map((r): [string, string] => [r.id, r.title])
		])
	);

	type Cited = {
		readonly origin?: 'generated' | 'manual' | null;
		readonly sources?: readonly string[] | null;
	};
	type SowEntry = {
		readonly id: string;
		readonly heading: string;
		readonly badge?: string;
		readonly details: readonly { readonly label: string; readonly value: string }[];
		readonly manual: boolean;
		readonly cites: string;
	};
	const join = (values: readonly string[] | null | undefined) => (values ?? []).join(' · ');
	const cites = (item: Cited) =>
		(item.sources ?? [])
			.map((source) => names.get(source))
			.filter((name): name is string => name !== undefined)
			.join('; ');
	const entry = (
		prefix: string,
		idx: number,
		item: Cited,
		heading: string,
		details: readonly { readonly label: string; readonly value: string | null | undefined }[],
		badge?: string
	): SowEntry => ({
		id: `${prefix}-${idx}`,
		heading,
		...(badge ? { badge } : {}),
		details: details.flatMap((d) =>
			d.value != null && d.value.trim() !== '' ? [{ label: d.label, value: d.value }] : []
		),
		manual: item.origin === 'manual',
		cites: cites(item)
	});

	const sowLists = $derived(
		record === null
			? []
			: [
					{
						field: 'definitions' as const,
						entries: (record.definitions ?? []).map((i, idx) =>
							entry('definitions', idx, i, i.term, [
								{ label: t('jobs.column.meaning'), value: i.meaning }
							])
						)
					},
					{
						field: 'implementation_scope' as const,
						entries: (record.implementation_scope ?? []).map((i, idx) =>
							entry('implementation_scope', idx, i, i.feature, [
								{ label: t('jobs.column.included'), value: join(i.included) },
								{ label: t('jobs.column.dependencies'), value: join(i.dependencies) }
							])
						)
					},
					{
						field: 'data_migration' as const,
						entries: (record.data_migration ?? []).map((i, idx) =>
							entry('data_migration', idx, i, i.data, [
								{ label: t('jobs.column.included'), value: join(i.included) },
								{ label: t('jobs.column.format'), value: i.format }
							])
						)
					},
					{
						field: 'milestones' as const,
						entries: (record.milestones ?? []).map((i, idx) =>
							entry(
								'milestones',
								idx,
								i,
								i.milestone,
								[
									{ label: t('jobs.column.due_on'), value: i.due_on },
									{ label: t('jobs.column.client_review'), value: i.client_review }
								],
								i.timeline
							)
						)
					},
					{
						field: 'uat_tests' as const,
						entries: (record.uat_tests ?? []).map((i, idx) =>
							entry(
								'uat_tests',
								idx,
								i,
								i.name,
								[
									{ label: t('jobs.column.objective'), value: i.objective },
									{ label: t('jobs.column.expected_result'), value: i.expected_result }
								],
								i.ref
							)
						)
					},
					{
						field: 'fees' as const,
						entries: (record.fees ?? []).map((i, idx) =>
							entry(
								'fees',
								idx,
								i,
								i.item,
								[{ label: t('jobs.column.includes'), value: i.includes }],
								i.fee
							)
						)
					},
					{
						field: 'decisions' as const,
						entries: (record.decisions ?? []).map((i, idx) =>
							entry('decisions', idx, i, i.decision, [], i.decided_on ?? undefined)
						)
					}
				]
	);
	const act = use_act(ctx);
	const extract = () => {
		if (salesCtx === null || record === null || act.pending) return;
		const handle = salesCtx.run('update_requirements', { project: record.id });
		run = handle.id;
		act.run(handle);
	};
</script>

{#snippet header()}
	{#if salesCtx !== null}
		<Button variant="outline" disabled={act.pending} onclick={extract}>{t('jobs.generate')}</Button>
	{/if}

	<RunProgress label={t('jobs.generate')} {run}>
		{#if run}<RunStatus {ctx} automation="update_requirements" {run} />{/if}
	</RunProgress>
{/snippet}

{#snippet originBadge(manual: boolean)}
	<Badge variant={manual ? 'default' : 'outline'} class="shrink-0">
		{t(manual ? 'jobs.origin.manual' : 'jobs.origin.generated')}
	</Badge>
{/snippet}

{#snippet sowListView({ name }: { name: string })}
	{@const list = sowLists.find((one) => one.field === name)}
	{#if list === undefined || list.entries.length === 0}
		<p class="text-meta">—</p>
	{:else}
		<Surface tone="subtle" padding="sm" radius="control">
			<Stack gap="sm" divided>
				{#each list.entries as item (item.id)}
					<Stack gap="xs">
						<Inline justify="between" align="start" gap="sm">
							<Cluster gap="xs" align="center" class="min-w-0">
								{#if item.badge}<Badge variant="outline">{item.badge}</Badge>{/if}
								<span class="min-w-0 break-words text-sm font-medium">{item.heading}</span>
							</Cluster>
							{@render originBadge(item.manual)}
						</Inline>
						{#if item.details.length > 0}
							<Grid minimum="compact" gap="xs">
								{#each item.details as detail (detail.label)}
									<Stack gap="none">
										<span class="text-label">{detail.label}</span>
										<span class="text-sm">{detail.value}</span>
									</Stack>
								{/each}
							</Grid>
						{/if}
						{#if item.cites}
							<p class="text-meta">{t('jobs.sources')}: {item.cites}</p>
						{/if}
					</Stack>
				{/each}
			</Stack>
		</Surface>
	{/if}
{/snippet}

{#snippet overviewView({ value }: { value: unknown })}
	{#if Predicate.isString(value) && value !== ''}
		<Stack gap="xs">
			<Inline>{@render originBadge(record?.manual_fields?.includes('overview') ?? false)}</Inline>
			<ReadonlyMarkdown {value} />
		</Stack>
	{:else}
		<p class="text-meta">—</p>
	{/if}
{/snippet}

{#snippet scopedContactEditor(field: FieldEditor)}
	<Picker
		{ctx}
		of="contacts"
		id={field.id}
		value={typeof field.value === 'string' ? field.value : null}
		on_change={field.on_change}
		{...contactWhere ? { where: contactWhere } : {}}
		disabled={field.disabled || activeCompany === null}
	/>
{/snippet}

{#snippet issueOwnerEditor(field: FieldEditor)}
	<Picker
		{ctx}
		of="contacts"
		id={field.id}
		value={typeof field.value === 'string' ? field.value : null}
		on_change={field.on_change}
		{...record?.company_id ? { where: { company_id: { eq: record.company_id } } } : {}}
		disabled={field.disabled}
	/>
{/snippet}

{#snippet body(shown: { readonly mode: 'create' | 'view' | 'edit' })}
	{#if record !== null}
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
						<Field {ctx} name="name" />
						<Field {ctx} name="status" />
						<Field {ctx} name="target_on" />
						<Field {ctx} name="lead_contact_id" editor={scopedContactEditor} />
						<Field {ctx} name="signatory" editor={scopedContactEditor} />
						<Column span="all"><Field {ctx} name="summary" /></Column>
						<Column span="all"><Field {ctx} name="capture_rules" /></Column>
					</Grid>
				</Section>
				<Section
					icon="lucide:file-text"
					name="sow"
					title={t('jobs.sow_content')}
					hint={t('jobs.generate_help')}
					problems={record.generation_error ? [record.generation_error] : []}
				>
					{#if shown.mode !== 'edit' && !record.overview && sowLists.every((list) => list.entries.length === 0)}
						<EmptyState variant="inset" title={t('jobs.outputs_empty')} />
					{:else}
						<Field {ctx} name="overview" view={overviewView} />
						{#each sowLists as list (list.field)}
							<Field {ctx} name={list.field} view={sowListView} />
						{/each}
					{/if}
				</Section>
			{/snippet}
		</Form>
	{/if}
{/snippet}

{#snippet createBody()}
	<Form
		{ctx}
		of="projects"
		mode="create"
		values={view.mode === 'create' ? view.values : {}}
		fields={[...createFields]}
	>
		{#snippet children(form)}
			<Section icon="lucide:briefcase" first name="job" title={t('models.projects.singular')}>
				<Grid minimum="compact">
					{#if scopedCompany === null}
						<Field {ctx} name="company_id">
							{#snippet editor(field)}
								<Picker
									{ctx}
									of="companies"
									id={field.id}
									value={typeof field.value === 'string' ? field.value : null}
									on_change={(next) => {
										pickedCompany = next;
										field.on_change(next);
										form.set('lead_contact_id', null);
										form.set('signatory', null);
									}}
									disabled={field.disabled}
								/>
							{/snippet}
						</Field>
					{/if}
					<Field {ctx} name="name" />
					<Field {ctx} name="status" />
					<Field {ctx} name="target_on" />
					<Field {ctx} name="lead_contact_id" editor={scopedContactEditor} />
					<Field {ctx} name="signatory" editor={scopedContactEditor} />
					<Column span="all"><Field {ctx} name="summary" /></Column>
					<Column span="all"><Field {ctx} name="capture_rules" /></Column>
				</Grid>
			</Section>
		{/snippet}
	</Form>
{/snippet}

{#snippet activities()}
	{#if record?.company_id}{#key record.id}<ActivityTimeline
				{ctx}
				company={record.company_id}
				project={record.id}
			/>{/key}{/if}
{/snippet}
{#snippet documents()}
	{#if record}{#key record.id}<Documents
				{ctx}
				company={record.company_id}
				project={record.id}
			/>{/key}{/if}
{/snippet}
{#snippet issues()}
	{#if record}<Table
			{ctx}
			of="issues"
			key="job-issues"
			toolbar={{ title: false, new: () => (creating = true) }}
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
		fields={[...createFields]}
		children={createBody}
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
				name: 'documents',
				title: t('models.project_documents.label'),
				icon: 'lucide:file-pen-line',
				body: documents,
				keep_alive: true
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

<Sheet open={creating} on_open_change={(open) => (creating = open)} title={t('jobs.new_issue')}>
	{#if record?.company_id && creating}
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
			editors={{ owner_id: issueOwnerEditor }}
			on_done={() => (creating = false)}
		/>
	{/if}
</Sheet>
