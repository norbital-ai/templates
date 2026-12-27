<script lang="ts">
	import { ConnectionBadge, type PageContext } from '@norbital-ai/fuselage/page';
	let { ctx }: { ctx: PageContext } = $props();
	import { EmptyState, Table } from '@norbital-ai/ui';
	import { AppShell, Stack } from '@norbital-ai/ui/layout';
	import { ledgersRead } from '../../../integration/kingdee/ledger.js';

	const ledgers = $derived(
		ctx.catalog?.sys_integration ? ctx.query.sys_integration(ledgersRead) : null
	);
	const disconnected = $derived(
		ledgers?.current?.rows.every(({ state }) => state !== 'connected') === true
	);
</script>

<AppShell
	description={ctx.t('app.partners.description')}
	icon="lucide:building-2"
	title={ctx.t('component.partners')}
>
	{#snippet actions()}
		<ConnectionBadge {ctx} of="kingdee" name={ctx.t('component.kingdee')} />
	{/snippet}
	<Stack size="fill" gap="sm">
		<Table
			{ctx}
			of="parties"
			columns={['name', 'kind', 'related_party', 'source_number', 'active', 'source_updated_at']}
			toolbar={{ new: false }}
		>
			{#snippet empty()}
				<EmptyState
					title={ctx.t('component.parties_empty')}
					{...disconnected ? { description: ctx.t('component.kingdee_empty_connect_hint') } : {}}
				/>
			{/snippet}
		</Table>
	</Stack>
</AppShell>
