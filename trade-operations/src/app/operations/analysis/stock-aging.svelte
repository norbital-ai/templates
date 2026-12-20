<script lang="ts">
	import ReportTotals from '../../../lib/ui/report-totals.svelte';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Table, format, label, sum_money, sum_quantity_by_unit, type Col } from '@norbital-ai/ui';
	import { Bound, Stack } from '@norbital-ai/ui/layout';
	import {
		logisticsStockAgingRead,
		lotPricesRead,
		stockAgeTotals,
		stockAges,
		stockAging,
		stockAgingRead,
		type StockAgingRow
	} from '../../../lib/stock-aging.js';
	import { downloadXlsx } from '../../../lib/xlsx.js';
	import ListState from '../../../lib/ui/list-state.svelte';
	import Quantity from '../../../lib/ui/quantity.svelte';

	let { ctx }: { ctx: PageContext } = $props();
	const day = ctx.clock('day');
	const stock = $derived(
		ctx.catalog?.stock_snapshots?.output === 'logistics'
			? ctx.query(logisticsStockAgingRead)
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
	const quantityKind = { kind: 'decimal', scale: 3, optional: true } as const;
	const failure = $derived(
		stock.error || prices?.error || answer?.lots.next ? ctx.t('reports.stock.incomplete') : null
	);
	const dated = stockAges.filter((age) => age !== 'unknown');
	const totals = $derived(
		rows &&
			stockAgeTotals(rows).map(({ unit, groups }) => ({
				key: unit,
				// every age has its place, held or not; goods of no known receipt show only where there are any
				figures: [...dated, ...groups.flatMap(({ age }) => (age === 'unknown' ? [age] : []))].map(
					(age) => {
						const held = groups.find((group) => group.age === age);
						return {
							label: ctx.t(`reports.stock.age.${age}`),
							value: held
								? `${format(quantityKind, held.quantity, { locale: ctx.locale })} ${unit} · ${ctx.t('reports.stock.lots', { count: held.lots })}`
								: `0 ${unit}`
						};
					}
				)
			}))
	);
	const dateKind = { kind: 'date', optional: true } as const;
	const columns = $derived<readonly Col<StockAgingRow>[]>([
		{ field: 'code', label: ctx.t('models.products.fields.source_number') },
		{ field: 'product', label: ctx.t('models.stock_snapshots.fields.product') },
		{ field: 'lot_number', label: ctx.t('models.stock_snapshots.fields.lot_number') },
		{ field: 'warehouse', label: ctx.t('models.stock_snapshots.fields.warehouse') },
		{ field: 'region', hide: 'narrow', label: ctx.t('models.warehouses.fields.group_code') },
		{
			field: 'quantity',
			card_label: label(ctx, 'orders', 'quantity'),
			label: label(ctx, 'orders', 'quantity'),
			kind: quantityKind,
			align: 'end',
			cell: quantityCell
		},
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

{#snippet quantityCell({ row }: { row: StockAgingRow })}
	<Quantity {ctx} value={row.quantity} unit={row.unit} />
{/snippet}

<Stack size="fill" gap="sm">
	<ReportTotals
		rows={failure === null ? totals : null}
		labels={dated.map((age) => ctx.t(`reports.stock.age.${age}`))}
	/>
	<Bound size="fill" min_height="18rem">
		<Table
			{ctx}
			of={rows ?? []}
			key="stock_aging"
			{columns}
			selection_matrix_aggregation={{
				quantity: sum_quantity_by_unit(label(ctx, 'orders', 'quantity')),
				...(seesCosts ? { value: sum_money(ctx.t('reports.stock.value')) } : {})
			}}
			toolbar={{
				title: ctx.t('reports.scope.today', {
					date: format({ kind: 'date' }, day.today, { locale: ctx.locale })
				}),
				description: [
					ctx.t('reports.stock.scope'),
					...(seesCosts ? [ctx.t('reports.stock.value_scope')] : [])
				].join(' '),
				new: false,
				export: true,
				actions: rows?.length
					? [
							{
								icon: 'lucide:file-spreadsheet',
								name: ctx.t('reports.export_all'),
								run: () => downloadXlsx('inventory-aging', day.today, columns, rows ?? [])
							}
						]
					: []
			}}
		>
			{#snippet empty()}
				<ListState {ctx} {failure} loading={!rows} title={ctx.t('reports.stock.empty')} />
			{/snippet}
		</Table>
	</Bound>
</Stack>
