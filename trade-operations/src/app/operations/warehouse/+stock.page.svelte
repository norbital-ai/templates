<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Effect } from 'effect';
	let { ctx }: { ctx: PageContext } = $props();
	import {
		Badge,
		Button,
		Dialog,
		EmptyState,
		Show,
		Table,
		TableSkeleton,
		Tabs,
		open_record,
		type Col
	} from '@norbital-ai/ui';
	import { AppShell, Stack } from '@norbital-ai/ui/layout';
	import {
		kingdeeIntegrationRead,
		workspaceKingdeeSummary
	} from '../../../integration/kingdee/connection-status.js';
	import KingdeeStatusBadge from '../../../lib/ui/kingdee-status-badge.svelte';
	import {
		downloadWorkbook,
		downloadXlsx,
		xlsxWorkbook,
		type XlsxColumn
	} from '../../../lib/xlsx.js';
	import {
		logisticsStockAvailabilityRead,
		logisticsStockProductsRead,
		stockAvailability,
		stockAvailabilityRead,
		stockProductsRead
	} from './stock-availability.js';
	import { displayUnit, priceToDisplay, qtyToDisplay } from '../../../lib/unit-display.js';

	const clock = ctx.clock('minute');
	const day = ctx.clock('day');
	const kingdeeRead = $derived(
		ctx.catalog?.sys_integration ? ctx.query(kingdeeIntegrationRead) : null
	);
	const kingdeeInstances = $derived(kingdeeRead?.current?.sys_integration.rows ?? null);
	const disconnected = $derived(
		kingdeeInstances !== null && workspaceKingdeeSummary(kingdeeInstances).state !== 'connected'
	);
	const anyProductRead = ctx.query({ products: { fields: ['id'], limit: 1 } });
	const hasProducts = $derived((anyProductRead.current?.products.rows.length ?? 0) > 0);
	const stockTabs = new Set(['products', 'stock', 'warehouses']);
	const initialTab = (() => {
		if (typeof location === 'undefined') return 'products';
		const q = new URL(location.href).searchParams.get('tab');
		return q && stockTabs.has(q) ? q : 'products';
	})();
	let tab = $state(initialTab);
	let stockVisited = $state(initialTab === 'stock');
	function selectTab(next: string) {
		tab = next;
		if (next === 'stock') stockVisited = true;
		if (typeof location !== 'undefined' && typeof history !== 'undefined') {
			const url = new URL(location.href);
			url.searchParams.set('tab', next);
			history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
		}
	}
	const logistics = $derived(ctx.catalog?.stock_snapshots?.output === 'logistics');
	// each SKU per warehouse region: on hand, what open orders promise out and in, and the balance they leave;
	// keep subscribed once visited so switching Warehouse tabs does not refetch or flash a skeleton
	const inventory = $derived(
		tab === 'stock' || stockVisited
			? logistics
				? ctx.query(logisticsStockAvailabilityRead)
				: ctx.query(stockAvailabilityRead)
			: null
	);
	// the products the stock and open orders name, once the first read names them
	const named = $derived(
		inventory?.current
			? logistics
				? ctx.query(logisticsStockProductsRead(inventory.current))
				: ctx.query(stockProductsRead(inventory.current))
			: null
	);
	const answer = $derived(
		inventory?.current && named?.current ? { ...inventory.current, ...named.current } : null
	);
	const failure = $derived(inventory?.error ?? named?.error);
	const incomplete = $derived(Boolean(answer && Object.values(answer).some((page) => page.next)));
	const rows = $derived(
		answer
			? stockAvailability(answer, Date.parse(clock.now))
					.map((row) => ({
						...row,
						raw_unit: row.unit,
						region: row.region ?? ctx.t('stock.availability.no_region'),
						unit: displayUnit(row.unit, ctx.locale) || row.unit,
						on_hand: qtyToDisplay(row.on_hand, row.unit),
						promised_out: qtyToDisplay(row.promised_out, row.unit),
						promised_in: qtyToDisplay(row.promised_in, row.unit),
						projected: qtyToDisplay(row.projected, row.unit)
					}))
					.sort(
						(a, b) =>
							Number(b.active) - Number(a.active) ||
							a.region.localeCompare(b.region) ||
							a.code.localeCompare(b.code)
					)
			: null
	);
	type StockRow = NonNullable<typeof rows>[number];
	let orderDrilldown = $state<{ row: StockRow; direction: 'out' | 'in' } | null>(null);
	const drilldownRows = $derived.by(() => {
		const current = orderDrilldown;
		if (!current) return [];
		const list =
			current.direction === 'out'
				? current.row.promised_out_orders
				: current.row.promised_in_orders;
		return list.map((order) => ({
			$id: `${order.reference}:${order.order_id ?? ''}`,
			reference: order.reference,
			order_id: order.order_id,
			quantity: qtyToDisplay(order.quantity, current.row.raw_unit),
			unit: current.row.unit
		}));
	});
	const quantityKind = { kind: 'decimal', scale: 3, optional: true } as const;
	const stockColumns = $derived<readonly Col<StockRow>[]>([
		{ field: 'region', label: ctx.t('models.warehouses.fields.group_code') },
		{ field: 'code', label: ctx.t('models.products.fields.source_number') },
		{ field: 'product', label: ctx.t('models.stock_snapshots.fields.product') },
		{ field: 'unit', label: ctx.t('models.stock_snapshots.fields.unit') },
		{
			field: 'on_hand',
			label: ctx.t('stock.availability.on_hand'),
			kind: quantityKind,
			align: 'end'
		},
		{
			field: 'promised_out',
			label: ctx.t('stock.availability.promised_out'),
			kind: quantityKind,
			align: 'end',
			cell: promisedOutCell
		},
		{
			field: 'promised_in',
			label: ctx.t('stock.availability.promised_in'),
			kind: quantityKind,
			align: 'end',
			cell: promisedInCell
		},
		{
			field: 'projected',
			label: ctx.t('stock.availability.projected'),
			kind: quantityKind,
			align: 'end',
			cell: projectedCell
		},
		{
			field: 'active',
			label: ctx.t('models.warehouses.fields.active'),
			kind: { kind: 'bool' }
		},
		{
			field: 'stock_as_of',
			label: ctx.t('models.stock_snapshots.fields.as_of'),
			kind: { kind: 'instant', optional: true }
		}
	]);
	const drilldownColumns = $derived<readonly Col<(typeof drilldownRows)[number]>[]>([
		{ field: 'reference', label: ctx.t('models.orders.fields.number') },
		{
			field: 'quantity',
			label: ctx.t('stock.availability.remaining_quantity'),
			kind: quantityKind,
			align: 'end'
		},
		{ field: 'unit', label: ctx.t('models.stock_snapshots.fields.unit') }
	]);
	const productColumns = $derived<XlsxColumn[]>(
		logistics
			? [
					{ field: 'source_number', label: ctx.t('models.products.fields.source_number') },
					{ field: 'name', label: ctx.t('models.products.fields.name') },
					{ field: 'category', label: ctx.t('models.products.fields.category') },
					{ field: 'spec', label: ctx.t('models.products.fields.spec') },
					{ field: 'producing_area', label: ctx.t('models.products.fields.producing_area') },
					{ field: 'brand', label: ctx.t('models.products.fields.brand') },
					{ field: 'brand_en', label: ctx.t('models.products.fields.brand_en') },
					{ field: 'unit', label: ctx.t('models.products.fields.unit') },
					{ field: 'active', label: ctx.t('models.products.fields.active') }
				]
			: [
					{ field: 'source_number', label: ctx.t('models.products.fields.source_number') },
					{ field: 'name', label: ctx.t('models.products.fields.name') },
					{ field: 'category', label: ctx.t('models.products.fields.category') },
					{ field: 'spec', label: ctx.t('models.products.fields.spec') },
					{ field: 'producing_area', label: ctx.t('models.products.fields.producing_area') },
					{ field: 'brand', label: ctx.t('models.products.fields.brand') },
					{ field: 'brand_en', label: ctx.t('models.products.fields.brand_en') },
					{ field: 'unit', label: ctx.t('models.products.fields.unit') },
					{ field: 'currency', label: ctx.t('models.products.fields.currency') },
					{
						field: 'unit_price',
						label: ctx.t('models.products.fields.unit_price'),
						format: { kind: 'number', scale: 4 }
					},
					{
						field: 'tax_rate',
						label: ctx.t('models.products.fields.tax_rate'),
						format: { kind: 'number', scale: 2 }
					},
					{ field: 'active', label: ctx.t('models.products.fields.active') }
				]
	);
	const exportProducts = (): Effect.Effect<void, Error> =>
		Effect.gen(function* () {
			const answer = logistics
				? yield* ctx.query({
						products: {
							output: 'logistics',
							fields: [
								'source_number',
								'name',
								'category',
								'spec',
								'producing_area',
								'brand',
								'brand_en',
								'unit',
								'active'
							],
							limit: 10000
						}
					})
				: yield* ctx.query({
						products: {
							fields: [
								'source_number',
								'name',
								'category',
								'spec',
								'producing_area',
								'brand',
								'brand_en',
								'unit',
								'currency',
								'unit_price',
								'tax_rate',
								'active'
							],
							limit: 10000
						}
					});
			const mapped = answer.products.rows.map((row) => ({
				...row,
				unit: displayUnit(row.unit, ctx.locale) || row.unit,
				...('unit_price' in row && (typeof row.unit_price === 'string' || row.unit_price === null)
					? { unit_price: priceToDisplay(row.unit_price, row.unit) }
					: {})
			}));
			const bytes = xlsxWorkbook('products', productColumns, mapped);
			downloadWorkbook('products.xlsx', bytes);
		}).pipe(
			Effect.mapError((cause) => (cause instanceof Error ? cause : new Error(String(cause))))
		);
</script>

{#snippet unitCell({ value }: { value: unknown })}{displayUnit(
		typeof value === 'string' ? value : null,
		ctx.locale
	) || '—'}{/snippet}
{#snippet products()}<Table
		{ctx}
		of="products"
		columns={[
			'source_number',
			'name',
			'category',
			{ field: 'unit', label: ctx.t('models.products.fields.unit'), cell: unitCell },
			'active'
		]}
		toolbar={{
			new: false,
			actions: hasProducts
				? [
						{
							icon: 'lucide:file-spreadsheet',
							name: ctx.t('component.export_xlsx'),
							run: () => exportProducts()
						}
					]
				: []
		}}
	>
		{#snippet empty()}
			<EmptyState
				title={ctx.t('component.products_empty')}
				{...disconnected ? { description: ctx.t('component.kingdee_empty_connect_hint') } : {}}
			/>
		{/snippet}
	</Table>{/snippet}
{#snippet promisedOutCell({ row }: { row: StockRow })}
	{#if row.promised_out_orders.length > 0 || (row.promised_out !== null && Number(row.promised_out) > 0)}
		<Button
			variant="link"
			class="h-auto p-0 tabular-nums"
			onclick={() => (orderDrilldown = { row, direction: 'out' })}
		>
			<Show {ctx} kind={quantityKind} value={row.promised_out} />
		</Button>
	{:else}
		<span class="tabular-nums"><Show {ctx} kind={quantityKind} value={row.promised_out} /></span>
	{/if}
{/snippet}
{#snippet promisedInCell({ row }: { row: StockRow })}
	{#if row.promised_in_orders.length > 0 || (row.promised_in !== null && Number(row.promised_in) > 0)}
		<Button
			variant="link"
			class="h-auto p-0 tabular-nums"
			onclick={() => (orderDrilldown = { row, direction: 'in' })}
		>
			<Show {ctx} kind={quantityKind} value={row.promised_in} />
		</Button>
	{:else}
		<span class="tabular-nums"><Show {ctx} kind={quantityKind} value={row.promised_in} /></span>
	{/if}
{/snippet}
{#snippet projectedCell({ row }: { row: StockRow })}<span class="tabular-nums">
		<Show {ctx} kind={quantityKind} value={row.projected} />
	</span>{#if row.short}
		<Badge variant="destructive">{ctx.t('stock.availability.short')}</Badge>{/if}{/snippet}
{#snippet drilldownTable()}
	<Table
		{ctx}
		layout="grid"
		of={drilldownRows}
		key="stock_commitment_orders"
		columns={drilldownColumns}
		on_open={(row) => {
			if (row.order_id) {
				orderDrilldown = null;
				open_record('orders', row.order_id);
			}
		}}
		toolbar={false}
	>
		{#snippet empty()}
			<EmptyState title={ctx.t('stock.availability.orders_empty')} />
		{/snippet}
	</Table>
{/snippet}
{#snippet stock()}
	{#if failure}
		<EmptyState tone="danger" title={failure.message} />
	{:else if !rows}
		<div aria-busy="true" aria-label={ctx.t('component.reports_loading')}><TableSkeleton /></div>
	{:else}
		<Table
			{ctx}
			layout="grid"
			of={rows}
			key="stock_regions"
			initial_filter={{ active: { eq: true } }}
			columns={stockColumns}
			toolbar={{
				// a stock past one read says so in the title, where it shifts nothing
				title: incomplete
					? `${ctx.t('models.stock_snapshots.label')} · ${ctx.t('stock.availability.incomplete')}`
					: ctx.t('models.stock_snapshots.label'),
				description: ctx.t('stock.availability.basis'),
				new: false,
				actions:
					rows.length > 0
						? [
								{
									icon: 'lucide:file-spreadsheet',
									name: ctx.t('component.export_xlsx'),
									run: () => downloadXlsx('stock', day.today, stockColumns, rows)
								}
							]
						: []
			}}
		>
			{#snippet empty()}
				<EmptyState
					title={ctx.t('component.stock_empty')}
					{...disconnected ? { description: ctx.t('component.kingdee_empty_connect_hint') } : {}}
				/>
			{/snippet}
		</Table>
	{/if}
{/snippet}
{#snippet warehouseRegionCell({ row }: { row: Record<string, unknown> })}
	{String(row['group_name'] || row['group_code'] || '—')}
{/snippet}
{#snippet warehouses()}<Table
		{ctx}
		of="warehouses"
		columns={[
			'source_number',
			'name',
			{
				field: 'group_name',
				label: ctx.t('models.warehouses.fields.group_code'),
				cell: warehouseRegionCell
			},
			'active'
		]}
		toolbar={{ new: false }}
	>
		{#snippet empty()}
			<EmptyState
				title={ctx.t('component.warehouses_empty')}
				{...disconnected ? { description: ctx.t('component.kingdee_empty_connect_hint') } : {}}
			/>
		{/snippet}
	</Table>{/snippet}
<AppShell
	description={ctx.t('app.warehouse.description')}
	icon="lucide:package"
	title={ctx.t('component.stock')}
	variant="full"
>
	{#snippet actions()}
		<KingdeeStatusBadge {ctx} instances={kingdeeInstances} />
	{/snippet}
	<Stack size="fill" gap="sm">
		<Tabs
			value={tab}
			on_value_change={selectTab}
			tabs={[
				{ name: 'products', title: ctx.t('models.products.label'), body: products },
				{ name: 'stock', title: ctx.t('models.stock_snapshots.label'), body: stock },
				{ name: 'warehouses', title: ctx.t('models.warehouses.label'), body: warehouses }
			]}
		/>
	</Stack>
</AppShell>
{#if orderDrilldown}
	<Dialog.Root
		open
		on_open_change={(open) => {
			if (!open) orderDrilldown = null;
		}}
	>
		<Dialog.Content class="max-w-2xl">
			<Dialog.Title>
				{orderDrilldown.row.product} · {orderDrilldown.row.region}
			</Dialog.Title>
			<Tabs
				level={2}
				value={orderDrilldown.direction}
				on_value_change={(next) => {
					if (orderDrilldown && (next === 'out' || next === 'in'))
						orderDrilldown = { ...orderDrilldown, direction: next };
				}}
				tabs={[
					{
						name: 'out',
						title: `${ctx.t('stock.availability.promised_out')} (${orderDrilldown.row.promised_out_orders.length})`,
						body: drilldownTable
					},
					{
						name: 'in',
						title: `${ctx.t('stock.availability.promised_in')} (${orderDrilldown.row.promised_in_orders.length})`,
						body: drilldownTable
					}
				]}
			/>
		</Dialog.Content>
	</Dialog.Root>
{/if}
