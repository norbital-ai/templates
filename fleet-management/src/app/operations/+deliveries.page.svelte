<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Table } from '@norbital-ai/ui';

	let { ctx }: { ctx: PageContext } = $props();
</script>

<AppShell
	icon="lucide:package-check"
	title={ctx.t('app.operations.page_deliveries')}
	description={ctx.t('app.operations.deliveries_description')}
>
	<Table
		{ctx}
		of="deliveries"
		order_by={{ created_at: 'desc' }}
		toolbar={{ title: false }}
		columns={[
			'delivery_number',
			'route_id',
			'stop_sequence',
			'consignee_name',
			'do_reference',
			'ordered_qty',
			'delivered_qty',
			'status',
			'pod_verification_status',
			'pod_captured_at'
		]}
	/>
</AppShell>
