<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import {
		Field,
		Form,
		Picker,
		RecordShell,
		Section,
		type FieldEditor,
		type RecordAction
	} from '@norbital-ai/ui';
	import { Column, Grid } from '@norbital-ai/ui/layout';

	let { view, ctx }: { view: ModelRecordView<'tasks'>; ctx: ModelPageContext<'tasks'> } = $props();
	const t = ctx.t;
	const salesCtx = $derived(ctx.for('sales'));
	const record = $derived(view.mode === 'create' ? null : view.record);
	const scopedCompany = $derived(view.mode === 'create' ? (view.values.company ?? null) : null);
	let pickedCompany = $state<Id<'companies'> | null>(null);
	const activeCompany = $derived(record?.company ?? scopedCompany ?? pickedCompany);
	const companyWhere = $derived(
		activeCompany === null ? undefined : { company_id: { eq: activeCompany } }
	);

	const moves = $derived(
		view.mode === 'view'
			? [
					...(view.capabilities?.moves.status ?? []),
					...(view.capabilities?.proposal_moves.status ?? [])
				]
			: []
	);
	const transitions = [
		['done', 'tasks.complete', 'lucide:circle-check'],
		['open', 'tasks.reopen', 'lucide:rotate-ccw'],
		['cancelled', 'tasks.cancel', 'lucide:ban']
	] as const;
	const recordActions = $derived<readonly RecordAction[]>(
		record === null || salesCtx === null
			? []
			: transitions
					.filter(([status]) => moves.includes(status))
					.map(([status, label, icon]) => ({
						key: status,
						icon,
						label: t(label),
						...(status === 'cancelled' ? { group: 'danger' as const, destructive: true } : {}),
						run: () => salesCtx.update.tasks([{ target: record, set: { status } }])
					}))
	);

	const baseFields = [
		'subject',
		'kind',
		'due_on',
		'owner',
		'status',
		'detail',
		'attachments'
	] as const;
	const createContextFields = $derived(
		scopedCompany === null
			? (['company', 'project_id', 'contact_id', 'meeting'] as const)
			: (['project_id', 'contact_id', 'meeting'] as const)
	);
	const updateFields = [...baseFields, 'company', 'project_id', 'contact_id', 'meeting'] as const;
	const createFields = $derived([
		'subject',
		'kind',
		'due_on',
		'owner',
		'detail',
		'attachments',
		...createContextFields
	] as const);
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

{#snippet body(shown: { readonly mode: 'create' | 'view' | 'edit' })}
	{#if record === null}
		<Form
			{ctx}
			of="tasks"
			mode="create"
			values={view.mode === 'create' ? view.values : {}}
			fields={[...createFields]}
		>
			{#snippet children(form)}
				<Section first name="task" icon="lucide:list-checks" title={t('models.tasks.singular')}>
					<Grid minimum="compact">
						<Field {ctx} name="subject" />
						<Field {ctx} name="kind" />
						<Field {ctx} name="due_on" />
						<Field {ctx} name="owner" />
						<Column span="all"><Field {ctx} name="detail" /></Column>
						<Column span="all"><Field {ctx} name="attachments" /></Column>
					</Grid>
				</Section>
				<Section name="context" icon="lucide:link" title={t('tasks.context')}>
					<Grid minimum="compact">
						{#if scopedCompany === null}
							<Field {ctx} name="company">
								{#snippet editor(field)}
									<Picker
										{ctx}
										of="companies"
										id={field.id}
										value={typeof field.value === 'string' ? field.value : null}
										on_change={(next) => {
											pickedCompany = next;
											field.on_change(next);
											form.set('project_id', null);
											form.set('contact_id', null);
										}}
										disabled={field.disabled}
									/>
								{/snippet}
							</Field>
						{/if}
						<Field {ctx} name="project_id" editor={scopedProject} />
						<Field {ctx} name="contact_id" editor={scopedContact} />
						<Field {ctx} name="meeting" />
					</Grid>
				</Section>
			{/snippet}
		</Form>
	{:else}
		<Form
			{ctx}
			of="tasks"
			mode="update"
			id={record.id}
			{record}
			fields={[...updateFields]}
			readonly={shown.mode !== 'edit'}
		>
			{#snippet children(form)}
				<Section first name="task" icon="lucide:list-checks" title={t('models.tasks.singular')}>
					<Grid minimum="compact">
						<Field {ctx} name="subject" />
						<Field {ctx} name="kind" />
						<Field {ctx} name="due_on" />
						<Field {ctx} name="owner" />
						<Field {ctx} name="status" />
						<Column span="all"><Field {ctx} name="detail" /></Column>
						<Column span="all"><Field {ctx} name="attachments" /></Column>
					</Grid>
				</Section>
				<Section name="context" icon="lucide:link" title={t('tasks.context')}>
					<Grid minimum="compact">
						<Field {ctx} name="company">
							{#snippet editor(field)}
								<Picker
									{ctx}
									of="companies"
									id={field.id}
									value={typeof field.value === 'string' ? field.value : null}
									on_change={(next) => {
										pickedCompany = next;
										field.on_change(next);
										form.set('project_id', null);
										form.set('contact_id', null);
									}}
									disabled={field.disabled}
								/>
							{/snippet}
						</Field>
						<Field {ctx} name="project_id" editor={scopedProject} />
						<Field {ctx} name="contact_id" editor={scopedContact} />
						<Field {ctx} name="meeting" />
					</Grid>
				</Section>
			{/snippet}
		</Form>
	{/if}
{/snippet}

<RecordShell
	{ctx}
	of="tasks"
	{...view.mode === 'create'
		? { mode: 'create' as const, values: view.values, fields: [...createFields] }
		: { id: view.record.id, fields: [...updateFields] }}
	record_actions={recordActions}
	children={body}
/>
