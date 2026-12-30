<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { Table } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';
	let { ctx }: { ctx: AppPageContext<'configuration', 'facilities'> } = $props();
	const t = ctx.t;
</script>

<AppShell
	icon="lucide:gauge"
	title={t('app.limits.title')}
	description={t('app.limits.description')}
>
	<Table
		{ctx}
		landmark="limits"
		of="facility"
		initial_filter={{ status: { eq: 'active' } }}
		columns={['name', 'bank', 'limit', 'status', 'max_tenor_days', 'review_date', 'expiry_date']}
		toolbar={{ title: false }}
	/>
</AppShell>
