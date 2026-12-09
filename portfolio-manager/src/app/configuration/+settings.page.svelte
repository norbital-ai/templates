<script lang="ts">
	/** The owner's settings, one Save: how the book is valued, what the report covers and where it goes. Beside it, its readers. */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { EmptyState, RecordShell, Table, Tabs } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';
	let { ctx }: { ctx: PageContext } = $props();
	const t = ctx.t;

	const read = ctx.query({ portfolio_settings: { limit: 1 } });
	const settings = $derived(read.current?.portfolio_settings.rows[0] ?? null);
</script>

{#snippet bookTab()}
	{#if read.error}
		<EmptyState title={read.error.message} />
	{:else if read.current !== undefined}
		{#key settings?.id ?? 'new'}
			<RecordShell
				{ctx}
				of="portfolio_settings"
				header={false}
				{...settings === null
					? { mode: 'create' as const, values: { base_currency: 'USD' }, on_done: () => {} }
					: { id: settings.id }}
			/>
		{/key}
	{/if}
{/snippet}

{#snippet subscribersTab()}
	<Table
		{ctx}
		of="report_subscription"
		columns={['user']}
		toolbar={{ title: false, description: t('component.subscribers.description') }}
	/>
{/snippet}

<AppShell
	title={t('component.settings.title')}
	description={t('component.settings.description')}
	icon="lucide:sliders-horizontal"
	variant="full"
>
	<Tabs
		landmark="settings"
		tabs={[
			{
				name: 'book',
				title: t('component.settings.tab_book'),
				icon: 'lucide:settings',
				keep_alive: true,
				body: bookTab
			},
			{
				name: 'subscribers',
				title: t('component.subscribers.title'),
				icon: 'lucide:bell',
				body: subscribersTab
			}
		]}
	/>
</AppShell>
