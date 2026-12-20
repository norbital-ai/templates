<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Field, RecordForm, Section, Table, type RecordView } from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';
	let { view, ctx }: { view: RecordView<'transactions'>; ctx: PageContext } = $props();

	const commercial = $derived(ctx.catalog?.transactions?.output === undefined);
	/** A delivery bills nothing, and an invoice line may name no delivery or lot: an empty column says nothing. */
	const filled = (field: 'delivery' | 'lot_number' | 'net_amount') =>
		view.mode !== 'create' && Boolean(view.record.items?.some((item) => item[field] != null));
</script>

{#snippet itemsTab()}
	{#if view.mode !== 'create' && view.record.items}
		<Table
			{ctx}
			of={view.record.items}
			columns={[
				{ field: 'product_name', label: ctx.t('models.order_lines.fields.product_name') },
				...(filled('delivery')
					? [
							{
								field: 'delivery' as const,
								label: ctx.t('models.transactions.fields.kind.delivery')
							}
						]
					: []),
				...(filled('lot_number')
					? [
							{
								field: 'lot_number' as const,
								label: ctx.t('models.stock_snapshots.fields.lot_number')
							}
						]
					: []),
				{
					field: 'quantity',
					label: ctx.t('models.orders.fields.quantity'),
					kind: { kind: 'decimal', scale: 3 },
					align: 'end' as const
				},
				{ field: 'unit', label: ctx.t('models.order_lines.fields.unit') },
				...(filled('net_amount')
					? [
							{
								field: 'net_amount' as const,
								label: ctx.t('models.order_lines.fields.net'),
								kind: { kind: 'decimal', scale: 2, optional: true } as const,
								align: 'end' as const
							}
						]
					: [])
			]}
			toolbar={{ new: false, title: false }}
		/>
	{/if}
{/snippet}

<!-- a Kingdee mirror: only its sync writes it -->
<RecordForm
	{ctx}
	{view}
	lock={ctx.t('component.kingdee_readonly')}
	tabs={view.mode === 'create' || !view.record.items
		? []
		: [{ name: 'items', title: ctx.t('section.lines'), body: itemsTab }]}
>
	<Section first name="transaction">
		<Grid gap="md" minimum="compact">
			<Field {ctx} name="order" />
			<Field {ctx} name="reference" />
			<Field {ctx} name="kind" />
			<Field {ctx} name="status" />
			<Field {ctx} name="issued_on" />
			{#if commercial}
				<Field {ctx} name="currency" />
				<Field {ctx} name="due_on" />
				<Field {ctx} name="total" />
			{/if}
		</Grid>
	</Section>
</RecordForm>
