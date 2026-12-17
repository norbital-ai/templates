<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Table } from '@norbital-ai/ui';

	let { ctx }: { ctx: PageContext } = $props();
</script>

<AppShell
	icon="lucide:truck"
	title={ctx.t('section.brand_logistics')}
	description={ctx.t('settings.brand_logistics.description')}
>
	<Table
		{ctx}
		of="brand_logistics"
		toolbar={{ title: ctx.t('section.brand_logistics') }}
		order_by="brand"
		columns={['brand', 'logistics_handler', 'notes']}
	/>
</AppShell>
