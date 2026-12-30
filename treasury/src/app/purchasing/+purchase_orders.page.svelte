<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { Table } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';
	let { ctx }: { ctx: AppPageContext<'purchasing', 'purchase_orders'> } = $props();
	const t = ctx.t;
</script>

<AppShell
	icon="lucide:file-text"
	title={t('app.orders.title')}
	description={t('app.orders.description')}
>
	<Table
		{ctx}
		landmark="orders"
		of="purchase_order"
		initial_filter={{ is_cancelled: { eq: false } }}
		order_by={{ po_date: 'desc' }}
		columns={[
			'po_number',
			'po_date',
			'supplier',
			{
				field: 'amount',
				kind: { kind: 'money', currency: 'currency' },
				align: 'end'
			},
			'quantity',
			{
				field: 'invoiced_amount',
				kind: { kind: 'money', currency: 'currency' },
				align: 'end'
			},
			'payment_date',
			'lc_requested',
			'is_cancelled'
		]}
		toolbar={{ title: false }}
	/>
</AppShell>
