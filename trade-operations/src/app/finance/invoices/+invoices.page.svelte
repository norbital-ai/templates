<script lang="ts">
	import { ConnectionBadge, type AppPageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import InvoicesView from './invoices-view.svelte';

	let { ctx }: { ctx: AppPageContext<'finance/invoices', 'invoices'> } = $props();
</script>

<AppShell
	description={ctx.t('app.invoices.description')}
	icon="lucide:receipt-text"
	title={ctx.t('app.invoices.title')}
	variant="full"
>
	{#snippet actions()}
		<ConnectionBadge {ctx} of="kingdee" name={ctx.t('component.kingdee')} />
	{/snippet}
	<InvoicesView {ctx} />
</AppShell>
