<script lang="ts">
	import ReportScope from '../../lib/ui/report-scope.svelte';
	import ReportTotals from '../../lib/ui/report-totals.svelte';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Button,
		Combobox,
		Table,
		format,
		label,
		sum_money,
		sum_quantity_by_unit,
		type Col
	} from '@norbital-ai/ui';
	import { Bound } from '@norbital-ai/ui/layout';
	import {
		lotPricesRead,
		stockAgeTotals,
		stockAges,
		stockAging,
		stockAgingRead,
		stockHeld,
		stockHolder,
		type StockAgingRow,
		type StockHeldRow
	} from '../../service/stock_aging/+service.js';
	import { exportAction } from '../../lib/xlsx.js';
	import ListState from '../../lib/ui/list-state.svelte';
	import Quantity from '../../lib/ui/quantity.svelte';

	let { ctx }: { ctx: PageContext } = $props();
	const day = ctx.clock('day');
	const stock = $derived(ctx.query.stock_snapshots(stockAgingRead));
	const seesCosts = $derived(Boolean(ctx.catalog?.source_lot_costs));
	const prices = $derived(seesCosts ? ctx.query.source_lot_costs(lotPricesRead) : null);
	const answer = $derived(
		stock.current && (!prices || prices.current)
			? { lots: stock.current, prices: prices?.current?.rows ?? [] }
			: null
	);
	const VIEWS = ['lots', 'product', 'warehouse'] as const;
	let view = $state<(typeof VIEWS)[number]>('lots');
	/** The product or warehouse whose lots are shown. */
	let picked = $state<{
		readonly by: 'product' | 'warehouse';
		readonly key: string;
		readonly name: string;
	} | null>(null);
	const lots = $derived(
		answer ? stockAging(answer.lots.rows, answer.prices, day.today, ctx.locale) : null
	);
	const rows = $derived.by(() => {
		const one = picked;
		return one === null
			? lots
			: (lots?.filter((row) => stockHolder(row, one.by) === one.key) ?? null);
	});
	const held = $derived(rows && view !== 'lots' ? stockHeld(rows, view) : null);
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
						const aged = groups.find((group) => group.age === age);
						return {
							label: ctx.t(`reports.stock.age.${age}`),
							value: aged
								? `${format(quantityKind, aged.quantity, { locale: ctx.locale })} ${unit} · ${ctx.t('reports.stock.lots', { count: aged.lots })}`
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
	const heldQuantity = (field: 'quantity' | (typeof stockAges)[number]) => ({
		field,
		label:
			field === 'quantity' ? label(ctx, 'orders', 'quantity') : ctx.t(`reports.stock.age.${field}`),
		kind: quantityKind,
		align: 'end' as const,
		cell: heldCell
	});
	const heldColumns = $derived<readonly Col<StockHeldRow>[]>([
		...(view === 'product'
			? [{ field: 'code' as const, label: ctx.t('models.products.fields.source_number') }]
			: []),
		{
			field: 'name',
			label: ctx.t(`models.stock_snapshots.fields.${view === 'product' ? 'product' : 'warehouse'}`)
		},
		...(view === 'warehouse'
			? [{ field: 'code' as const, label: ctx.t('models.warehouses.fields.group_code') }]
			: []),
		{ field: 'lots', label: ctx.t('reports.stock.view.lots'), kind: { kind: 'int' }, align: 'end' },
		heldQuantity('quantity'),
		...dated.map(heldQuantity),
		// goods of no known receipt take no room where there are none
		...(held?.some((row) => row.unknown !== null) ? [heldQuantity('unknown')] : []),
		{
			field: 'oldest',
			label: ctx.t('reports.stock.oldest'),
			kind: { kind: 'int', optional: true },
			align: 'end'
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
	const title = $derived(
		ctx.t('reports.scope.today', {
			report: ctx.t('component.stock_aging'),
			date: format({ kind: 'date' }, day.today, { locale: ctx.locale })
		})
	);
	const about = $derived(
		[ctx.t('reports.stock.scope'), ...(seesCosts ? [ctx.t('reports.stock.value_scope')] : [])].join(
			'\n\n'
		)
	);
</script>

{#snippet quantityCell({ row }: { row: StockAgingRow })}
	<Quantity {ctx} value={row.quantity} unit={row.unit} />
{/snippet}
{#snippet heldCell({ row, value }: { row: StockHeldRow; value: string | null | undefined })}
	<Quantity {ctx} {value} unit={row.unit} />
{/snippet}
{#snippet empty()}
	<ListState {ctx} {failure} loading={!rows} title={ctx.t('reports.stock.empty')} />
{/snippet}

{#snippet viewControl()}
	<Combobox
		id="stock-view"
		aria-label={ctx.t('reports.trade.view')}
		class="w-auto"
		searchable={false}
		value={view}
		options={VIEWS.map((value) => ({ value, label: ctx.t(`reports.stock.view.${value}`) }))}
		on_change={(next) => {
			if (next === null) return;
			view = next;
			picked = null;
		}}
	/>
{/snippet}

{#snippet backControl()}
	{#if picked}
		<Button
			variant="outline"
			onclick={() => {
				if (picked) view = picked.by;
				picked = null;
			}}
		>
			{ctx.t(`reports.stock.back.${picked.by}`)}
		</Button>
	{/if}
{/snippet}
{#snippet scopeBar()}
	<ReportScope
		label={ctx.t('reports.scope.filters')}
		items={[
			{
				key: 'view',
				label: ctx.t('reports.trade.view'),
				active: view !== VIEWS[0],
				snippet: viewControl
			}
		]}
	/>
{/snippet}
{#snippet reportSummary()}
	<ReportTotals
		rows={failure === null ? totals : null}
		labels={dated.map((age) => ctx.t(`reports.stock.age.${age}`))}
	/>
{/snippet}

<Bound size="fill" min_height="18rem">
	{#if view === 'lots'}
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
				title: picked?.name ?? title,
				...(picked ? { controls: backControl } : {}),
				trailing: scopeBar,
				description: about,
				new: false,
				export: true,
				actions: exportAction(
					ctx.t('reports.export_all'),
					'inventory-aging',
					day.today,
					columns,
					rows
				)
			}}
			summary={reportSummary}
			{empty}
		/>
	{:else}
		{@const by = view}
		<Table
			{ctx}
			of={held ?? []}
			key={`stock_aging_${by}`}
			columns={heldColumns}
			on_open={({ key, name }) => {
				picked = { by, key, name };
				view = 'lots';
			}}
			toolbar={{
				title: picked?.name ?? title,
				...(picked ? { controls: backControl } : {}),
				trailing: scopeBar,
				description: about,
				new: false,
				export: true,
				actions: exportAction(
					ctx.t('reports.export_all'),
					`inventory-aging-${by}`,
					day.today,
					heldColumns,
					held
				)
			}}
			summary={reportSummary}
			{empty}
		/>
	{/if}
</Bound>
