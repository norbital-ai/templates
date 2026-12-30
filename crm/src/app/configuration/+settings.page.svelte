<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import type { RecordSection } from '@norbital-ai/ui';
	import { EmptyState, RecordShell } from '@norbital-ai/ui';
	import { AppShell, Bound } from '@norbital-ai/ui/layout';

	let { ctx }: { ctx: AppPageContext<'configuration', 'settings'> } = $props();
	const t = ctx.t;
	const settings = ctx.query.workspace_settings({ name: 'default', limit: 1 });
	const row = $derived(settings.current?.rows[0] ?? null);
	const fields = [
		'seller_name',
		'offering_summary',
		'research_focus',
		'projects_prompt',
		'email_guidance',
		'sender_name',
		'apollo_projects_variable'
	] as const;
	const sections: RecordSection[] = [
		{
			name: 'seller',
			icon: 'lucide:sparkles',
			title: t('settings.seller_section'),
			fields: ['seller_name', 'offering_summary', 'research_focus']
		},
		{
			name: 'outreach',
			icon: 'lucide:send',
			title: t('settings.outreach_section'),
			fields: ['projects_prompt', 'email_guidance', 'sender_name', 'apollo_projects_variable']
		}
	];
</script>

<AppShell
	icon="lucide:sliders-horizontal"
	title={t('settings.title')}
	description={t('settings.description')}
>
	{#if settings.error}
		<EmptyState tone="danger" title={settings.error.message} />
	{:else if settings.current === undefined}
		<Bound size="fill">
			<p role="status" aria-busy="true" class="text-meta">{t('timeline.loading')}</p>
		</Bound>
	{:else}
		{#key row?.id ?? 'new'}
			<RecordShell
				{ctx}
				of="workspace_settings"
				header={false}
				{fields}
				{sections}
				{...row === null ? { mode: 'create' as const, on_done: () => {} } : { id: row.id }}
			/>
		{/key}
	{/if}
</AppShell>
