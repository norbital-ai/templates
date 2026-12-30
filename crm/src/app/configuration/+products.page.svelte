<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Table } from '@norbital-ai/ui';

	let { ctx }: { ctx: AppPageContext<'configuration', 'products'> } = $props();
	const t = ctx.t;
</script>

<AppShell icon="lucide:package" title={t('products.title')} description={t('products.description')}>
	<Table
		{ctx}
		of="products"
		landmark="products"
		toolbar={{ title: false }}
		order_by={{ category: 'asc' }}
		columns={['name', 'category', 'active', 'summary']}
	/>
</AppShell>
