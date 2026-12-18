<script lang="ts">
	// The sales orders written in a period, counted the way the reader asks: by product, customer, salesperson or day.
	// By product it tells what is on hand of each now: how fast a product goes against how much is left decides its price.
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Combobox,
		EmptyState,
		InputGroup,
		Table,
		TableSkeleton,
		Tabs,
		TimeInput,
		format,
		label,
		type Col
	} from '@norbital-ai/ui';
	import { PersistedState } from '@norbital-ai/ui/behaviors';
	import { Stack } from '@norbital-ai/ui/layout';
	import { stepRange, steps, type PeriodStep } from '../../../lib/order-period.js';
	import { SalesGroup, salesBy, salesGroups, salesLinesRead } from '../../../lib/sales-summary.js';
	import {
		logisticsStockAvailabilityRead,
		salesStockAvailabilityRead,
		stockAvailability,
		stockAvailabilityRead
	} from '../../../lib/stock-availability.js';
	import { displayUnit, qtyToDisplay } from '../../../lib/unit-display.js';
	import SalesTotals from '../../../lib/ui/sales-totals.svelte';

	let {
		ctx,
		step,
		on,
		on_change
	}: {
		ctx: PageContext;
		/** How long the period is, and a day inside it: today's, until one is picked. */
		step: PeriodStep;
		on: PlainDate | null;
		on_change: (next: { readonly step: PeriodStep; readonly on: PlainDate | null }) => void;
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
	// One row a day says nothing of a single day, so by order date the period is a week at least. The step kept is the
	// reader's own; what is shown is worked out from it, so no tab leaves a period it cannot show.
	const offered = $derived(
		group.current === 'date' ? steps.filter((name) => name !== 'day') : steps
	);
	const chosen = $derived(offered.find((name) => name === step) ?? 'week');
	const range = $derived(stepRange(chosen, on ?? day.today));
	const read = $derived(ctx.query(salesLinesRead(range)));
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
<!-- how long, then which one: the picker is the step's own (a day, a week, a month or a year). Both sit straight in
     the group, which gives them its one frame -->
{#snippet period()}
	<InputGroup aria-label={ctx.t('reports.period')}>
		<Combobox
			id="sales-summary-step"
			value={chosen}
			options={offered.map((name) => ({ value: name, label: ctx.t(`component.period_${name}`) }))}
			on_change={(next) => {
				const picked = offered.find((name) => name === next);
				if (picked) on_change({ step: picked, on });
			}}
		/>
		<!-- a picker made anew for its step: nothing typed for a month lingers in a year -->
		{#key chosen}
			<TimeInput
				{ctx}
				id="sales-summary-on"
				of="date"
				precision={chosen}
				value={range.from}
				on_change={(next: string | null) =>
					on_change({ step, on: next === null ? null : (PlainDate.parse(next) ?? null) })}
			/>
		{/key}
	</InputGroup>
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
			toolbar={{ title: false, new: false, export: true, trailing: period }}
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
