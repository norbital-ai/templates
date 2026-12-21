<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { EmptyState, Field, RecordForm, Section, Table, type RecordView } from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';
	let { view, ctx }: { view: RecordView<'transactions'>; ctx: PageContext } = $props();

	const commercial = $derived(ctx.catalog?.transactions?.output === undefined);
	/** A delivery moves goods and bills nothing: no currency, due date or total ever applies to it. */
	const billed = $derived(
		commercial && (view.mode === 'create' || view.record.kind !== 'delivery')
	);
	/** A delivery bills nothing, and an invoice line may name no delivery or lot: an empty column says nothing. */
	const filled = (field: 'delivery' | 'lot_number' | 'net_amount') =>
		view.mode !== 'create' && Boolean(view.record.items?.some((item) => item[field] != null));
</script>

<!-- a Kingdee mirror: only its sync writes it -->
<RecordForm {ctx} {view} lock={ctx.t('component.kingdee_readonly')}>
	<Section first name="transaction">
		<Grid gap="md" minimum="compact">
			<Field {ctx} name="order" />
			<Field {ctx} name="reference" />
			<Field {ctx} name="kind" />
			<Field {ctx} name="status" />
			<Field {ctx} name="issued_on" />
			{#if billed}
				<Field {ctx} name="currency" />
				<Field {ctx} name="due_on" />
				<Field {ctx} name="total" />
			{/if}
		</Grid>
	</Section>
	<!-- the document's own items, under its header: they are what it moves or bills -->
	{#if view.mode !== 'create'}
		{@const items = view.record.items}
		<Section name="items" icon="lucide:package" title={ctx.t('section.lines')}>
			{#if items && items.length > 0}
				<!-- fixed widths: a sheet narrower than the items scrolls them sideways, in their own table -->
				<Table
					{ctx}
					of={items}
					controlled
					embedded
					columns={[
						{
							field: 'product_name',
							label: ctx.t('models.order_lines.fields.product_name'),
							width: 200
						},
						...(filled('delivery')
							? [
									{
										field: 'delivery' as const,
										label: ctx.t('models.transactions.fields.kind.delivery'),
										width: 152
									}
								]
							: []),
						...(filled('lot_number')
							? [
									{
										field: 'lot_number' as const,
										label: ctx.t('models.stock_snapshots.fields.lot_number'),
										width: 160
									}
								]
							: []),
						{
							field: 'quantity',
							label: ctx.t('models.orders.fields.quantity'),
							kind: { kind: 'decimal', scale: 3 },
							align: 'end' as const,
							width: 104
						},
						{ field: 'unit', label: ctx.t('models.order_lines.fields.unit'), width: 64 },
						...(filled('net_amount')
							? [
									{
										field: 'net_amount' as const,
										label: ctx.t('models.order_lines.fields.net'),
										kind: { kind: 'decimal', scale: 2, optional: true } as const,
										align: 'end' as const,
										width: 128
									}
								]
							: [])
					]}
				/>
			{:else}
				<EmptyState variant="inset" title={ctx.t('component.document_items_empty')} />
			{/if}
		</Section>
	{/if}
</RecordForm>
