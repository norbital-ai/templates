<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { Table } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';

	let { ctx }: { ctx: AppPageContext<'configuration', 'lookup_tables'> } = $props();
	const t = ctx.t;
</script>

<AppShell
	icon="lucide:table-properties"
	title={t('models.lookup_tables.label')}
	description={t('app.configuration.tables_description')}
	banner="app-media/configuration.webp"
>
	<Table
		{ctx}
		of="lookup_tables"
		landmark="tables"
		order_by={{ name: 'asc' }}
		columns={['name', 'description']}
	/>
</AppShell>
