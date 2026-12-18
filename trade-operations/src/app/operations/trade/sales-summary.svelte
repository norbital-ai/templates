<script lang="ts">
	// What the period's sales orders sold of each product, beside what is on hand of it now: how fast a product goes
	// against how much is left decides its price.
	import type { Snippet } from 'svelte';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { EmptyState, Table, TableSkeleton, format, type Col } from '@norbital-ai/ui';
	import { Stack } from '@norbital-ai/ui/layout';
	import type { SalesSummary } from '../../../lib/sales-summary.js';
	import {
		logisticsStockAvailabilityRead,
		salesStockAvailabilityRead,
		stockAvailability,
		stockAvailabilityRead
	} from '../../../lib/stock-availability.js';
	import { displayUnit, qtyToDisplay } from '../../../lib/unit-display.js';
	import SalesTotals from './sales-totals.svelte';

	let {
		ctx,
		summary,
		failed,
		period
	}: {
		ctx: PageContext;
		summary: SalesSummary | null;
		failed: boolean;
		/** The period the summary covers, chosen in the toolbar. */
		period: Snippet;
	} = $props();
	const clock = ctx.clock('minute');
	const day = ctx.clock('day');
	const stockOutput = $derived(ctx.catalog?.stock_snapshots?.output);
	const stockRead = $derived(
		!ctx.catalog?.stock_snapshots
			? null
			: stockOutput === 'logistics'
				? ctx.query(logisticsStockAvailabilityRead)
				: stockOutput === 'availability'
					? ctx.query(salesStockAvailabilityRead)
					: ctx.query(stockAvailabilityRead)
	);
	// every region together, as the Stock tab opens
	const held = $derived(
		new Map(
			stockRead?.current
				? stockAvailability(stockRead.current, {
						today: day.today,
						now: Date.parse(clock.now)
					}).map((product) => [product.$id, product])
				: []
		)
	);
	const rows = $derived(
		summary?.models.map((row) => {
			const stock = held.get(row.product);
			return {
				...row,
				// on hand is told only in the unit the sales are counted in
				on_hand:
					stock && (displayUnit(stock.unit, ctx.locale) || stock.unit) === row.unit
						? qtyToDisplay(stock.on_hand, stock.unit)
						: null
			};
		}) ?? null
	);
	type ModelRow = NonNullable<typeof rows>[number];
	const quantityKind = { kind: 'decimal', scale: 3, optional: true } as const;
	const columns = $derived<readonly Col<ModelRow>[]>([
		{ field: 'model', label: ctx.t('component.sales_model') },
		{
			field: 'quantity',
			card_label: ctx.t('component.sales_sold'),
			label: ctx.t('component.sales_sold'),
			kind: quantityKind,
			align: 'end',
			cell: quantityCell
		},
		{
			field: 'revenue',
			card_label: ctx.t('component.sales_revenue'),
			label: ctx.t('component.sales_revenue'),
			kind: { kind: 'money', currency: 'currency' },
			align: 'end'
		},
		...(stockRead
			? [
					{
						field: 'on_hand' as const,
						card_label: ctx.t('stock.availability.on_hand'),
						label: ctx.t('stock.availability.on_hand'),
						description: ctx.t('stock.availability.basis'),
						kind: quantityKind,
						align: 'end' as const,
						cell: quantityCell
					}
				]
			: [])
	]);
</script>

<!-- a quantity always reads with its unit, on a phone card too -->
{#snippet quantityCell({ row, value }: { row: ModelRow; value: string | null | undefined })}
	{#if value == null}
		<span class="text-muted-foreground">—</span>
	{:else}
		{format({ kind: 'decimal', scale: 3 }, value, { locale: ctx.locale })} {row.unit}
	{/if}
{/snippet}
<Stack size="fill" min_height="18rem" gap="sm">
	<!-- the table stays while a period loads, so the period chosen in its toolbar never moves -->
	<Table
		{ctx}
		of={rows ?? []}
		key="sales_summary"
		{columns}
		toolbar={{ title: ctx.t('component.sales_summary'), new: false, trailing: period }}
	>
		{#snippet empty()}
			{#if failed}
				<EmptyState tone="danger" title={ctx.t('component.sales_summary_failed')} />
			{:else if !rows}
				<div aria-busy="true" aria-label={ctx.t('component.reports_loading')}>
					<TableSkeleton />
				</div>
			{:else}
				<EmptyState title={ctx.t('component.sales_summary_empty')} />
			{/if}
		{/snippet}
	</Table>
	{#if !failed}<SalesTotals {ctx} {summary} {failed} />{/if}
</Stack>
