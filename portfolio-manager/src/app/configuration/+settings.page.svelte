<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { EmptyState, RecordShell, Surface, Table, TableSkeleton, Tabs } from '@norbital-ai/ui';
	import { AppShell, Bound, Scroll } from '@norbital-ai/ui/layout';

	let { ctx }: { ctx: AppPageContext<'configuration', 'settings'> } = $props();
	const t = ctx.t;

	const read = ctx.query.portfolio_settings({ name: 'default', limit: 1 });
	const settings = $derived(read.current?.rows[0] ?? null);
</script>

{#snippet bookTab()}
	{#if read.error}
		<EmptyState title={read.error.message} />
	{:else if read.current === undefined}
		<Scroll name="settings-loading" size="fill" inset>
			<Surface
				tone="card"
				padding="md"
				role="status"
				aria-busy="true"
				aria-label={t('component.settings.loading')}
			>
				<Bound height="16rem">
					<TableSkeleton />
				</Bound>
			</Surface>
		</Scroll>
	{:else}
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
