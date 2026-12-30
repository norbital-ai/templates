<script lang="ts">
	import type { AppPageContext, PageContext } from '@norbital-ai/fuselage/page';
	import type { Id, ListRow } from '@norbital-ai/fuselage';
	import { Table } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';

	let { ctx }: { ctx: AppPageContext<'configuration', 'providers'> } = $props();
	const t = (...args: Parameters<PageContext['t']>) => ctx.t(...args);
	const deactivateCtx = $derived(ctx.with({ run: ['providers_deactivate'] }));

	let deactivating = $state<{ readonly id: Id<'providers'>; readonly name: string } | null>(null);

	const providerActions = $derived(
		deactivateCtx
			? [
					{
						run: (row: ListRow<'providers'>) => {
							deactivating = { id: row.id, name: row.name };
						},
						label: t('app.providers.deactivate')
					}
				]
			: []
	);
</script>

<AppShell
	icon="lucide:users"
	title={t('app.providers.title')}
	description={t('app.providers.description')}
>
	<Table
		{ctx}
		of="providers"
		landmark="providers"
		initial_filter={{ status: { eq: 'active' } }}
		order_by={{ name: 'asc' }}
		toolbar={{ title: t('app.providers.tab_profiles') }}
		columns={['name', 'phone', 'skills', 'work_days', 'day_start', 'day_end', 'status']}
		actions={providerActions}
	/>
</AppShell>

{#if deactivating !== null && deactivateCtx !== null}
	{#await import('../../lib/DeactivateProviderDialog.svelte') then { default: DeactivateProviderDialog }}
		<DeactivateProviderDialog
			ctx={deactivateCtx}
			provider={deactivating}
			on_close={() => {
				deactivating = null;
			}}
		/>
	{/await}
{/if}
