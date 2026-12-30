<script lang="ts">
	import { ConnectionBadge, type AppPageContext } from '@norbital-ai/fuselage/page';
	let { ctx }: { ctx: AppPageContext<'partners', 'parties'> } = $props();
	import { EmptyState, Table } from '@norbital-ai/ui';
	import { AppShell, Stack } from '@norbital-ai/ui/layout';
	import { ledgersRead } from '../../integration/kingdee/ledger.js';

	const ledgers = $derived(ctx.query.sys_integration(ledgersRead));
	const disconnected = $derived(
		ledgers.current?.rows.every(({ state }) => state !== 'connected') === true
	);
	const mode = $derived(
		ctx.match({
			commercial: [
				'admin',
				'manager',
				'finance',
				'sales',
				'sales_all_orders',
				'procurement',
				'procurement_all_orders'
			],
			logistics: ['logistics']
		})
	);
</script>

{#snippet emptyParties()}
	<EmptyState
		title={ctx.t('component.parties_empty')}
		{...disconnected ? { description: ctx.t('component.kingdee_empty_connect_hint') } : {}}
	/>
{/snippet}

<AppShell
	description={ctx.t('app.partners.description')}
	icon="lucide:building-2"
	title={ctx.t('component.partners')}
>
	{#snippet actions()}
		<ConnectionBadge {ctx} of="kingdee" name={ctx.t('component.kingdee')} />
	{/snippet}
	<Stack size="fill" gap="sm">
		{#if mode.kind === 'commercial'}
			<Table
				ctx={mode.ctx}
				of="parties"
				columns={['name', 'kind', 'related_party', 'source_number', 'active', 'source_updated_at']}
				toolbar={{ new: false }}
				empty={emptyParties}
			/>
		{:else}
			<Table
				ctx={mode.ctx}
				of="parties"
				columns={['name', 'kind', 'source_number', 'active', 'source_updated_at']}
				toolbar={{ new: false }}
				empty={emptyParties}
			/>
		{/if}
	</Stack>
</AppShell>
