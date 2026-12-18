<script lang="ts">
	// The sales orders written in a period, counted the way the reader asks: by product, customer, salesperson or day.
	// By product it tells what is on hand of each now: how fast a product goes against how much is left decides its price.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		EmptyState,
		SegmentedControl,
		Table,
		TableSkeleton,
		format,
		label,
		type Col
	} from '@norbital-ai/ui';
	import { PersistedState } from '@norbital-ai/ui/behaviors';
	import { Stack } from '@norbital-ai/ui/layout';
	import { DatedPeriod, datedRange } from '../../../lib/order-period.js';
	import { SalesGroup, salesBy, salesGroups, salesLinesRead } from '../../../lib/sales-summary.js';
	import {
		logisticsStockAvailabilityRead,
		salesStockAvailabilityRead,
		stockAvailability,
		stockAvailabilityRead
	} from '../../../lib/stock-availability.js';
	import { displayUnit, qtyToDisplay } from '../../../lib/unit-display.js';
	import OrderPeriodBar from '../../../lib/ui/order-period.svelte';
	import SalesTotals from '../../../lib/ui/sales-totals.svelte';
	import ReportScope from './report-scope.svelte';

	let { ctx }: { ctx: PageContext } = $props();
	const clock = ctx.clock('minute');
	const day = ctx.clock('day');
	// the period and the grouping stay with the viewer
	const period = new PersistedState<DatedPeriod>(
		'trade:sales-summary-period',
		{ span: 'month', on: null },
		{ schema: DatedPeriod }
	);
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
	const read = $derived(ctx.query(salesLinesRead(datedRange(period.current, day.today))));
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
<Stack size="fill" min_height="18rem" gap="sm">
	<ReportScope label={ctx.t('reports.scope.filters')}>
		<SegmentedControl
			label={ctx.t('component.sales_group_by')}
			value={group.current}
			on_change={(next) => {
				const chosen = salesGroups.find((name) => name === next);
				if (chosen) group.current = chosen;
			}}
			options={salesGroups.map((name) => ({ value: name, label: groupLabel(name) }))}
		/>
		<!-- a report always counts a period: choosing the one already chosen keeps it -->
		<OrderPeriodBar
			{ctx}
			period={period.current}
			on_change={(next) => {
				if (next.span !== 'all') period.current = { span: next.span, on: next.on };
			}}
		/>
	</ReportScope>
	{#if failure === null}
		<SalesTotals {ctx} summary={sales?.totals ?? null} failed={false} />
	{/if}
	<!-- the table stays while a period loads, so nothing above it moves -->
	<Table
		{ctx}
		of={rows ?? []}
		key="sales_summary"
		{columns}
		toolbar={{ title: false, new: false, export: true }}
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
</Stack>
