<script lang="ts">
	import ReportScope from './report-scope.svelte';
	import ReportTotals from './report-totals.svelte';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		EmptyState,
		Show,
		Table,
		TableSkeleton,
		sum_money,
		sum_quantity_by_unit,
		type Col
	} from '@norbital-ai/ui';
	import { Cover, Stack } from '@norbital-ai/ui/layout';
	import {
		logisticsStockAgingRead,
		lotPricesRead,
		salesStockAgingRead,
		stockAgeTotals,
		stockAging,
		stockAgingRead,
		type StockAgingRow
	} from '../../../lib/stock-aging.js';
	import { downloadXlsx } from '../../../lib/xlsx.js';

	let { ctx }: { ctx: PageContext } = $props();
	const day = ctx.clock('day');
	const output = $derived(ctx.catalog?.stock_snapshots?.output);
	const stock = $derived(
		output === 'logistics'
			? ctx.query(logisticsStockAgingRead)
			: output === 'availability'
				? ctx.query(salesStockAgingRead)
				: ctx.query(stockAgingRead)
	);
	const seesCosts = $derived(Boolean(ctx.catalog?.source_lot_costs));
	const prices = $derived(seesCosts ? ctx.query(lotPricesRead) : null);
	const answer = $derived(
		stock.current && (!prices || prices.current)
			? {
					lots: stock.current.stock_snapshots,
					prices: prices?.current?.source_lot_costs.rows ?? []
				}
			: null
	);
	const rows = $derived(
		answer ? stockAging(answer.lots.rows, answer.prices, day.today, ctx.locale) : null
	);
	const totals = $derived(stockAgeTotals(rows ?? []));
	const quantityKind = { kind: 'decimal', scale: 3, optional: true } as const;
	const dateKind = { kind: 'date', optional: true } as const;
	const columns = $derived<readonly Col<StockAgingRow>[]>([
		{ field: 'code', label: ctx.t('models.products.fields.source_number') },
		{ field: 'product', label: ctx.t('models.stock_snapshots.fields.product') },
		{ field: 'lot_number', label: ctx.t('models.stock_snapshots.fields.lot_number') },
		{ field: 'warehouse', label: ctx.t('models.stock_snapshots.fields.warehouse') },
		{ field: 'region', hide: 'narrow', label: ctx.t('models.warehouses.fields.group_code') },
		{
			field: 'quantity',
			card_label: ctx.t('reports.sales.total_quantity'),
			label: ctx.t('reports.sales.total_quantity'),
			kind: quantityKind,
			align: 'end'
		},
		{ field: 'unit', hide: 'narrow', label: ctx.t('models.stock_snapshots.fields.unit') },
		{
			field: 'days_held',
			card_label: ctx.t('reports.stock.days_held'),
			label: ctx.t('reports.stock.days_held'),
			kind: { kind: 'int', optional: true },
			align: 'end'
		},
		{
			field: 'received_on',
			hide: 'narrow',
			label: ctx.t('models.stock_snapshots.fields.received_on'),
			kind: dateKind
		},
		{
			field: 'arrived_on',
			hide: 'narrow',
			label: ctx.t('models.stock_snapshots.fields.arrived_on'),
			kind: dateKind
		},
		{
			field: 'shipped_on',
			hide: 'narrow',
			label: ctx.t('models.stock_snapshots.fields.shipped_on'),
			kind: dateKind
		},
		...(seesCosts
			? [
					{
						field: 'value' as const,
						label: ctx.t('reports.stock.value'),
						kind: { kind: 'money', currency: 'currency', optional: true } as const,
						align: 'end' as const
					}
				]
			: [])
	]);
</script>

{#snippet summary()}
	<Stack gap="sm">
		{#each totals as total (total.unit)}
			<ReportTotals>
				{#each total.groups as group (group.age)}
					<div>
						<dt>
							{ctx.t(`reports.stock.age.${group.age}`)} · {ctx.t('reports.stock.lots', {
								count: group.lots
							})}
						</dt>
						<dd>
							<Show {ctx} kind={quantityKind} value={group.quantity} row={group} />
							{total.unit}
						</dd>
					</div>
				{/each}
			</ReportTotals>
		{/each}
	</Stack>
{/snippet}

<Stack size="fill" gap="sm">
	<ReportScope label={ctx.t('reports.scope.filters')}>
		<span class="text-sm">{ctx.t('reports.scope.today', { date: day.today })}</span>
	</ReportScope>
	<Cover size="fill" min_height="18rem" gap="sm" {...totals.length > 0 ? { top: summary } : {}}>
		{#if stock.error || prices?.error || answer?.lots.next}
			<EmptyState tone="danger" title={ctx.t('reports.stock.incomplete')} />
		{:else if !rows}
			<div aria-busy="true" aria-label={ctx.t('component.reports_loading')}><TableSkeleton /></div>
		{:else}
			<Table
				{ctx}
				of={rows}
				key="stock_aging"
				{columns}
				selection_matrix_aggregation={{
					quantity: sum_quantity_by_unit(ctx.t('reports.sales.total_quantity')),
					...(seesCosts ? { value: sum_money(ctx.t('reports.stock.value')) } : {})
				}}
				toolbar={{
					title: ctx.t('component.stock_aging'),
					description: [
						ctx.t('reports.stock.scope'),
						...(seesCosts ? [ctx.t('reports.stock.value_scope')] : [])
					].join(' '),
					new: false,
					export: true,
					actions:
						rows.length > 0
							? [
									{
										icon: 'lucide:file-spreadsheet',
										name: ctx.t('reports.export_all'),
										run: () => downloadXlsx('inventory-aging', day.today, columns, rows)
									}
								]
							: []
				}}
			>
				{#snippet empty()}<EmptyState title={ctx.t('reports.stock.empty')} />{/snippet}
			</Table>
		{/if}
	</Cover>
</Stack>
