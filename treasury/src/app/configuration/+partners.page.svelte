<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { Table } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';
	let { ctx }: { ctx: AppPageContext<'configuration', 'partners'> } = $props();
	const t = ctx.t;
</script>

<AppShell
	icon="lucide:contact-round"
	title={t('app.partners.title')}
	description={t('app.partners.description')}
>
	<Table
		{ctx}
		of="business_partner"
		columns={['name', 'role', 'country', 'payment_terms', 'eligible_banks']}
		toolbar={{ title: false }}
	/>
</AppShell>
