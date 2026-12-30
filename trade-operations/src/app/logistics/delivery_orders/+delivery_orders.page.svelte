<script lang="ts">
	import { ConnectionBadge, type AppPageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import DeliveryOrdersView from './delivery-orders-view.svelte';

	let { ctx }: { ctx: AppPageContext<'logistics/delivery_orders', 'delivery_orders'> } = $props();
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
	<DeliveryOrdersView {ctx} />
</AppShell>
