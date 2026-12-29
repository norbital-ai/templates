<script lang="ts">
	import { ConnectionBadge, type PageContext } from '@norbital-ai/fuselage/page';
	import { EmptyState } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';
	import DeliveryOrdersView from './delivery-orders-view.svelte';

	let { ctx }: { ctx: PageContext } = $props();
	const allowed = $derived(Boolean(ctx.catalog?.transactions));
</script>

<AppShell
	description={ctx.t('app.delivery_orders.description')}
	icon="lucide:truck"
	title={ctx.t('app.delivery_orders.title')}
	variant="full"
>
	{#snippet actions()}
		<ConnectionBadge {ctx} of="kingdee" name={ctx.t('component.kingdee')} />
	{/snippet}
	{#if !allowed}
		<EmptyState title={ctx.t('component.reports_access')} />
	{:else}
		<DeliveryOrdersView {ctx} />
	{/if}
</AppShell>
