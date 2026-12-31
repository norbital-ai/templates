<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Table } from '@norbital-ai/ui';

	let { ctx }: { ctx: AppPageContext<'trade_configuration', 'carriers'> } = $props();
</script>

<AppShell
	icon="lucide:truck"
	title={ctx.t('section.carriers')}
	description={ctx.t('settings.carriers.description')}
>
	<Table
		{ctx}
		of="logistics_carriers"
		toolbar={{ title: false }}
		order_by="name"
		columns={['name', 'active', 'notes']}
	/>
</AppShell>
