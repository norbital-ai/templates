<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Effect } from 'effect';
	let { ctx }: { ctx: PageContext } = $props();
	import { Badge, EmptyState, Show, Table, TableSkeleton, Tabs, type Col } from '@norbital-ai/ui';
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
		salesStockAvailabilityRead,
		stockAvailability,
		stockAvailabilityRead,
		byOnHand,
		scopeOf,
		type ProductStock,
		type StockScope
	} from '../../../lib/stock-availability.js';
	import StockForecastDrawer from './stock-forecast-drawer.svelte';
	import StockRegionPicker from './stock-region-picker.svelte';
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
	let scope = $state<StockScope>('all');
	// a clash notice opens the page on its product's forecast
	let opened = $state<string | null>(
		typeof location === 'undefined' ? null : new URL(location.href).searchParams.get('product')
	);

	function selectTab(next: string) {
		tab = next;
		if (next === 'stock') stockVisited = true;
		if (typeof location !== 'undefined' && typeof history !== 'undefined') {
			const url = new URL(location.href);
			url.searchParams.set('tab', next);
			history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
		}
	}
	const logistics = $derived(ctx.catalog?.products?.output === 'logistics');
	const stockOutput = $derived(ctx.catalog?.stock_snapshots?.output);
	const inventory = $derived(
		tab === 'stock' || stockVisited
			? stockOutput === 'logistics'
				? ctx.query(logisticsStockAvailabilityRead)
				: stockOutput === 'availability'
					? ctx.query(salesStockAvailabilityRead)
					: ctx.query(stockAvailabilityRead)
			: null
	);
	const answer = $derived(inventory?.current ?? null);
	const failure = $derived(inventory?.error);
	const incomplete = $derived(Boolean(answer && Object.values(answer).some((page) => page.next)));
	const supply = $derived<readonly ProductStock[] | null>(
		answer ? stockAvailability(answer, { today: day.today, now: Date.parse(clock.now) }) : null
	);
	const rows = $derived(
		supply
			?.flatMap((product) => {
				const part =
					scope === 'all' ? product : product.regions.find((region) => scopeOf(region) === scope);
				if (!part) return [];
				const shown = (value: string | null) => qtyToDisplay(value, part.unit);
				return [
					{
						...product,
						unit: displayUnit(part.unit, ctx.locale) || part.unit,
						actual: shown(part.actual),
						sales_in_window: shown(part.sales_in_window),
						purchases_in_window: shown(part.purchases_in_window),
						on_hand: shown(part.on_hand),
						short_from: part.short_from,
						short_by: shown(part.short_by),
						late_count: part.late_count,
						late_quantity: shown(part.late_quantity)
					}
				];
			})
			.sort(byOnHand) ?? null
	);
	type StockRow = NonNullable<typeof rows>[number];
	const openedProduct = $derived(supply?.find((product) => product.$id === opened) ?? null);

	const quantityKind = { kind: 'decimal', scale: 3, optional: true } as const;
	const stockColumns = $derived<readonly Col<StockRow>[]>([
		{ field: 'code', label: ctx.t('models.products.fields.source_number') },
		{ field: 'product', label: ctx.t('models.stock_snapshots.fields.product') },
		{ field: 'unit', hide: 'narrow', label: ctx.t('models.stock_snapshots.fields.unit') },
		{
			field: 'actual',
			card_label: ctx.t('stock.availability.actual'),
			label: ctx.t('stock.availability.actual'),
			kind: quantityKind,
			align: 'end'
		},
		{
			field: 'sales_in_window',
			hide: 'narrow',
			label: ctx.t('stock.availability.sales_in_window'),
			kind: quantityKind,
			align: 'end'
		},
		{
			field: 'purchases_in_window',
			hide: 'narrow',
			label: ctx.t('stock.availability.purchases_in_window'),
			kind: quantityKind,
			align: 'end'
		},
		{
			field: 'on_hand',
			card_label: ctx.t('stock.availability.on_hand'),
			label: ctx.t('stock.availability.on_hand'),
			kind: quantityKind,
			align: 'end',
			cell: onHandCell
		},
		{
			field: 'short_from',
			hide: 'narrow',
			label: ctx.t('stock.availability.short_from'),
			kind: { kind: 'date', optional: true },
			cell: shortCell
		},
		{
			field: 'late_count',
			hide: 'narrow',
			label: ctx.t('stock.availability.needs_clearing'),
			kind: { kind: 'int' },
			cell: lateCell
		},
		{
			field: 'stock_as_of',
			hide: 'narrow',
			label: ctx.t('stock.availability.as_of'),
			kind: { kind: 'instant', optional: true },
			cell: asOfCell
		}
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
{#snippet onHandCell({ row }: { row: StockRow })}
	<span
		class={row.on_hand?.startsWith('-')
			? 'font-medium tabular-nums text-destructive'
			: 'font-medium tabular-nums'}
	>
		<Show {ctx} kind={quantityKind} value={row.on_hand} />
	</span>
{/snippet}
{#snippet regionPicker()}
	<StockRegionPicker
		{ctx}
		regions={supply?.flatMap((product) => product.regions) ?? []}
		{scope}
		on_change={(next) => (scope = next)}
	/>
{/snippet}
{#snippet shortCell({ row }: { row: StockRow })}
	{#if row.short_from}
		<Badge variant="destructive">
			<Show {ctx} kind={{ kind: 'date' }} value={row.short_from} /> · {row.short_by}
		</Badge>
	{/if}
{/snippet}
{#snippet lateCell({ row }: { row: StockRow })}
	{#if row.late_count > 0}
		<Badge variant="warning">
			{row.late_count}{row.late_quantity === null ? '' : ` · ${row.late_quantity} ${row.unit}`}
		</Badge>
	{/if}
{/snippet}
{#snippet asOfCell({ row }: { row: StockRow })}
	<span class={row.stock_fresh ? '' : 'text-warning'}>
		<Show {ctx} kind={{ kind: 'instant', optional: true }} value={row.stock_as_of} />
	</span>
{/snippet}
{#snippet stock()}
	{#if failure}
		<EmptyState tone="danger" title={failure.message} />
	{:else if !rows}
		<div aria-busy="true" aria-label={ctx.t('component.reports_loading')}><TableSkeleton /></div>
	{:else}
		<Table
			{ctx}
			of={rows}
			key="stock_on_hand"
			columns={stockColumns}
			on_open={(row) => {
				opened = row.$id;
			}}
			toolbar={{
				title: incomplete
					? `${ctx.t('models.stock_snapshots.label')} · ${ctx.t('stock.availability.incomplete')}`
					: ctx.t('models.stock_snapshots.label'),
				description: rows.some((row) => row.stock_as_of === null)
					? ctx.t('stock.availability.unconfirmed')
					: ctx.t('stock.availability.basis'),
				new: false,
				trailing: regionPicker,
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
			'address',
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
		<KingdeeStatusBadge {ctx} read={kingdeeRead} />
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
<!-- each keeps the product it was given while it closes, so a read that fails or drops the product takes only the drawer -->
{#each openedProduct ? [openedProduct] : [] as product (product.$id)}
	<StockForecastDrawer
		{ctx}
		{product}
		{scope}
		on_scope={(next) => (scope = next)}
		on_close={() => {
			opened = null;
		}}
	/>
{/each}
