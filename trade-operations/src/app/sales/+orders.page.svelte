<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import OrdersView from '../../lib/ui/orders-view.svelte';
	let { ctx }: { ctx: AppPageContext<'sales', 'orders'> } = $props();
</script>

<OrdersView {ctx} direction="sales" />
