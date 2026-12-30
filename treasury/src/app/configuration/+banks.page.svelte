<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { Table } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';
	let { ctx }: { ctx: AppPageContext<'configuration', 'banks'> } = $props();
	const t = ctx.t;
</script>

<AppShell
	icon="lucide:landmark"
	title={t('app.banks.title')}
	description={t('app.banks.description')}
>
	<Table
		{ctx}
		of="bank"
		columns={['code', 'name', 'cut_off_time', 'offered_products']}
		toolbar={{ title: false }}
	/>
</AppShell>
