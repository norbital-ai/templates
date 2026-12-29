<script lang="ts">
	import { ConnectionBadge, type PageContext } from '@norbital-ai/fuselage/page';
	import { EmptyState } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';
	import InvoicesView from './invoices-view.svelte';

	let { ctx }: { ctx: PageContext } = $props();
	const allowed = $derived(
		Boolean(ctx.catalog?.transactions && ctx.catalog?.transactions.query !== 'logistics')
	);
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
	{#if !allowed}
		<EmptyState title={ctx.t('component.reports_access')} />
	{:else}
		<InvoicesView {ctx} />
	{/if}
</AppShell>
