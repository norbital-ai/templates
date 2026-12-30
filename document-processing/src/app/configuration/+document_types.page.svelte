<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { Table } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';

	let { ctx }: { ctx: AppPageContext<'configuration', 'document_types'> } = $props();
	const t = ctx.t;
</script>

<AppShell
	icon="lucide:file-cog"
	title={t('models.document_types.label')}
	description={t('app.configuration.types_description')}
	banner="app-media/configuration.webp"
>
	<Table
		{ctx}
		of="document_types"
		landmark="types"
		order_by={[{ name: 'asc' }, { version: 'desc' }]}
		columns={['name', 'version', 'status']}
	/>
</AppShell>
