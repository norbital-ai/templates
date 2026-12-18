<script lang="ts">
	// The sales orders written in a period, counted the way the reader asks: by product, customer, salesperson or day.
	// By product it tells what is on hand of each now: how fast a product goes against how much is left decides its price.
	import type { Snippet } from 'svelte';
	import type { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { EmptyState, Table, TableSkeleton, Tabs, format, label, type Col } from '@norbital-ai/ui';
	import { PersistedState } from '@norbital-ai/ui/behaviors';
	import { Stack } from '@norbital-ai/ui/layout';
	import { SalesGroup, salesBy, salesGroups, salesLinesRead } from '../../../lib/sales-summary.js';
	import {
		logisticsStockAvailabilityRead,
		salesStockAvailabilityRead,
		stockAvailability,
		stockAvailabilityRead
	} from '../../../lib/stock-availability.js';
	import { addDays } from '../../../lib/stock-on-hand.js';
	import { displayUnit, qtyToDisplay } from '../../../lib/unit-display.js';
	import SalesTotals from '../../../lib/ui/sales-totals.svelte';

	let {
		ctx,
		from,
		to,
		scope
	}: {
		ctx: PageContext;
		/** The first and the last day counted; a side left open has no bound. */
		from: PlainDate | null;
		to: PlainDate | null;
		scope?: Snippet;
	} = $props();
	const clock = ctx.clock('minute');
	const day = ctx.clock('day');
	// the grouping stays with the viewer
	const group = new PersistedState<SalesGroup>('trade:sales-summary-group', 'model', {
		schema: SalesGroup
	});
	const groupLabel = (name: SalesGroup) =>
		name === 'model'
			? ctx.t('component.sales_model')
			: label(
					ctx,
					'orders',
					name === 'customer' ? 'party' : name === 'salesperson' ? 'owner' : 'ordered_on'
				);
	const read = $derived(ctx.query(salesLinesRead({ from, until: to && addDays(to, 1) })));
	// a period with more lines than one read holds is refused: half its lines would add up to a wrong figure
	const failure = $derived(
		read.error
			? ctx.t('component.sales_summary_failed')
			: read.current?.order_lines.next
				? ctx.t('component.sales_summary_too_large')
				: null
	);
	const sales = $derived(
		read.current && failure === null ? salesBy(read.current, group.current, ctx.locale) : null
	);

	// what is on hand is read only while products are counted
	const stockOutput = $derived(ctx.catalog?.stock_snapshots?.output);
	const stockRead = $derived(
		group.current !== 'model' || !ctx.catalog?.stock_snapshots
			? null
			: stockOutput === 'logistics'
				? ctx.query(logisticsStockAvailabilityRead)
				: stockOutput === 'availability'
					? ctx.query(salesStockAvailabilityRead)
					: ctx.query(stockAvailabilityRead)
	);
	// every region together, as the Stock tab opens
	const held = $derived(
		new Map<string, { readonly unit: string | null; readonly on_hand: string | null }>(
			stockRead?.current
				? stockAvailability(stockRead.current, {
						today: day.today,
						now: Date.parse(clock.now)
					}).map((product) => [product.$id, product])
				: []
		)
	);
	const rows = $derived(
		sales?.rows.map((row) => {
			const stock = held.get(row.key);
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
	type SalesRow = NonNullable<typeof rows>[number];
	const quantityKind = { kind: 'decimal', scale: 3, optional: true } as const;
	const columns = $derived<readonly Col<SalesRow>[]>([
		{
			field: 'name',
			label: groupLabel(group.current),
			kind:
				group.current === 'date'
					? { kind: 'date', optional: true }
					: { kind: 'text', optional: true }
		},
		{
			field: 'orders',
			card_label: ctx.t('component.sales_orders'),
			label: ctx.t('component.sales_orders'),
			kind: { kind: 'int' },
			align: 'end'
		},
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
{#snippet quantityCell({ row, value }: { row: SalesRow; value: string | null | undefined })}
	{#if value == null}
		<span class="text-muted-foreground">—</span>
	{:else}
		{format({ kind: 'decimal', scale: 3 }, value, { locale: ctx.locale })} {row.unit}
	{/if}
{/snippet}
<!-- the same sales under each tab: only the counting changes, so one body serves them all -->
{#snippet report()}
	<Stack size="fill" min_height="18rem" gap="sm">
		<!-- the table stays while a period loads, so the period chosen in its toolbar never moves -->
		<Table
			{ctx}
			of={rows ?? []}
			key="sales_summary"
			{columns}
			toolbar={{ title: false, new: false, export: true, ...(scope ? { trailing: scope } : {}) }}
		>
			{#snippet empty()}
				{#if failure !== null}
					<EmptyState tone="danger" title={failure} />
				{:else if !rows}
					<div aria-busy="true" aria-label={ctx.t('component.reports_loading')}>
						<TableSkeleton />
					</div>
				{:else}
					<EmptyState title={ctx.t('component.sales_summary_empty')} />
				{/if}
			{/snippet}
		</Table>
		{#if failure === null}
			<SalesTotals {ctx} summary={sales?.totals ?? null} failed={false} />
		{/if}
	</Stack>
{/snippet}
<Tabs
	value={group.current}
	on_value_change={(next) => {
		const chosen = salesGroups.find((name) => name === next);
		if (chosen) group.current = chosen;
	}}
	tabs={salesGroups.map((name) => ({ name, title: groupLabel(name), body: report }))}
/>
