<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Form, Sheet, Table, use_act } from '@norbital-ai/ui';
	import DocumentPreviewSheet from '../../lib/DocumentPreviewSheet.svelte';
	import { LATEST_VERSIONS, latestWhere } from '../../lib/documents.js';

	let { ctx }: { ctx: PageContext } = $props();
	const t = ctx.t;
	const act = use_act(ctx);
	let activeSheet = $state<
		| { readonly kind: 'closed' }
		| { readonly kind: 'panel'; readonly panel: 'import' | 'cohorts' | 'logs' }
		| { readonly kind: 'export'; readonly company: Id<'companies'>; readonly key: string }
	>({ kind: 'closed' });

	const versions = ctx.query({
		template_documents: {
			where: { kind: { eq: 'document' }, scope: { eq: 'company' } },
			aggregate: LATEST_VERSIONS
		}
	});
	const latest = $derived(latestWhere(versions.current?.template_documents.rows ?? []));
	const catalogue = $derived(
		latest === null
			? null
			: ctx.query({ template_documents: { where: latest, fields: ['title', 'key', 'version'] } })
	);
	const catalogueError = $derived(versions.error ?? catalogue?.error);
	const exportTemplates = $derived(
		catalogueError ? [] : (catalogue?.current?.template_documents.rows ?? [])
	);
</script>

<AppShell
	icon="lucide:building-2"
	title={t('companies.title')}
	description={t('companies.description')}
>
	{#if catalogueError}
		<p role="alert" class="mb-2 text-sm text-destructive">{t('documents.preview_failed')}</p>
	{/if}
	<Table
		{ctx}
		of="companies"
		order_by={{ name: 'asc' }}
		columns={['name', 'stage', 'owner', 'domain', 'cohort_memberships', 'follow_up_days']}
		toolbar={{
			title: false,
			actions: [
				{
					icon: 'lucide:sparkles',
					name: t('lead.research_sweep'),
					run: (ids: readonly Id<'companies'>[]) => {
						act.run(ctx.run('research_lead', ids.length > 0 ? { companies: [...ids] } : {}));
					}
				},
				{
					icon: 'lucide:upload',
					name: t('leads.import'),
					run: () => {
						activeSheet = { kind: 'panel', panel: 'import' };
					}
				},
				{
					icon: 'lucide:users-round',
					name: t('cohorts.title'),
					run: () => {
						activeSheet = { kind: 'panel', panel: 'cohorts' };
					}
				},
				{
					icon: 'lucide:list-filter',
					name: t('configuration.logs'),
					run: () => {
						activeSheet = { kind: 'panel', panel: 'logs' };
					}
				},
				...exportTemplates.map((template) => ({
					icon: 'lucide:file-down',
					name: t('documents.export_named', { title: template.title }),
					requires_selection: true as const,
					disabled: (ids: readonly Id<'companies'>[]) =>
						ids.length === 1 ? null : t('crm.select_one_company'),
					run: (ids: readonly Id<'companies'>[]) => {
						const company = ids[0];
						if (company === undefined) return;
						activeSheet = { kind: 'export', company, key: template.key };
					}
				}))
			]
		}}
	/>
</AppShell>

{#if activeSheet.kind === 'export'}
	<DocumentPreviewSheet
		{ctx}
		company={activeSheet.company}
		templateKey={activeSheet.key}
		open={true}
		on_open_change={(open) => {
			if (!open) activeSheet = { kind: 'closed' };
		}}
	/>
{/if}

<Sheet
	open={activeSheet.kind === 'panel'}
	on_open_change={(open) => {
		if (!open) activeSheet = { kind: 'closed' };
	}}
	title={t(
		activeSheet.kind === 'panel' && activeSheet.panel === 'cohorts'
			? 'cohorts.title'
			: activeSheet.kind === 'panel' && activeSheet.panel === 'logs'
				? 'configuration.logs'
				: 'leads.import'
	)}
>
	{#if activeSheet.kind === 'panel' && activeSheet.panel === 'import'}
		<Form {ctx} of={{ automation: 'import_leads' }} fields={['file', 'owner']} />
	{:else if activeSheet.kind === 'panel' && activeSheet.panel === 'cohorts'}
		<Table
			{ctx}
			of="cohorts"
			order_by={{ created_at: 'desc' }}
			columns={['name', 'sequence', 'status', 'member_count', 'replied_count', 'meeting_count']}
			toolbar={{ title: false }}
		/>
	{:else if activeSheet.kind === 'panel' && activeSheet.panel === 'logs'}
		<Table
			{ctx}
			of="activities"
			toolbar={{ title: false, new: false }}
			where={{
				kind: { eq: 'message' },
				...(ctx.actor?.kind === 'member' ? { source_user: { eq: ctx.actor.id } } : {})
			}}
			order_by={{ occurred_at: 'desc' }}
			columns={['subject', 'transport', 'company', 'occurred_at', 'classification', 'reason']}
		/>
	{/if}
</Sheet>
