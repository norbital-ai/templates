<script lang="ts">
	import type { AppPageContext, PageContext } from '@norbital-ai/fuselage/page';
	import { Table } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';

	let { ctx }: { ctx: AppPageContext<'scheduling', 'customers'> } = $props();
	const t = (...args: Parameters<PageContext['t']>) => ctx.t(...args);
</script>

<AppShell
	icon="lucide:contact"
	title={t('app.customers.title')}
	description={t('app.customers.description')}
>
	<Table
		{ctx}
		of="customers"
		landmark="customers"
		order_by={{ name: 'asc' }}
		toolbar={{ title: t('app.customers.tab_profiles') }}
		columns={['name', 'phone', 'email', 'address']}
	/>
</AppShell>
