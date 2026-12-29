<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import OrdersView from '../../lib/ui/orders-view.svelte';
	let { ctx }: { ctx: PageContext } = $props();
</script>

<OrdersView {ctx} direction="purchasing" />
