<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Effect } from 'effect';
	let { ctx }: { ctx: PageContext } = $props();
	import {
		Badge,
		EmptyState,
		SegmentedControl,
		Show,
		Table,
		TableSkeleton,
		Tabs,
		type Col
	} from '@norbital-ai/ui';
	import { AppShell, Inline, Stack } from '@norbital-ai/ui/layout';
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
		type StockAvailabilityRow
	} from './stock-availability.js';
	import StockForecastDrawer from './stock-forecast-drawer.svelte';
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
	let stockFilter = $state<'all' | 'attention'>('all');
	let selectedStockId = $state<string | null>(null);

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
	// 3-axis inventory: Actual, Committed, Free Now, and 30d Proj. Low (history lazy-loads only on row tap).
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
	const allRawRows = $derived<readonly StockAvailabilityRow[] | null>(
		answer ? stockAvailability(answer, Date.parse(clock.now)) : null
	);
	const rawRowById = $derived(new Map((allRawRows ?? []).map((row) => [row.$id, row])));
	const rows = $derived(
		allRawRows
			? allRawRows
					.map((row) => ({
						...row,
						raw_unit: row.unit,
						region: row.region ?? ctx.t('stock.availability.no_region'),
						unit: displayUnit(row.unit, ctx.locale) || row.unit,
						on_hand: qtyToDisplay(row.on_hand, row.unit),
						committed: qtyToDisplay(row.committed, row.unit),
						free_now: qtyToDisplay(row.free_now, row.unit),
						low_30d: qtyToDisplay(row.low_30d, row.unit)
					}))
					.sort(
						(a, b) =>
							Number(b.needs_attention) - Number(a.needs_attention) ||
							Number(b.active) - Number(a.active) ||
							a.region.localeCompare(b.region) ||
							a.code.localeCompare(b.code)
					)
			: null
	);
	type StockRow = NonNullable<typeof rows>[number];
	const attentionCount = $derived((rows ?? []).filter((r) => r.needs_attention).length);
	const visibleRows = $derived(
		rows ? (stockFilter === 'attention' ? rows.filter((r) => r.needs_attention) : rows) : null
	);
	const selectedRawRow = $derived(
		selectedStockId ? (rawRowById.get(selectedStockId) ?? null) : null
	);

	const quantityKind = { kind: 'decimal', scale: 3, optional: true } as const;
	const stockColumns = $derived<readonly Col<StockRow>[]>([
		{ field: 'region', label: ctx.t('models.warehouses.fields.group_code') },
		{ field: 'code', label: ctx.t('models.products.fields.source_number') },
		{ field: 'product', label: ctx.t('models.stock_snapshots.fields.product') },
		{ field: 'unit', label: ctx.t('models.stock_snapshots.fields.unit') },
		{
			field: 'on_hand',
			label: ctx.t('stock.availability.actual'),
			kind: quantityKind,
			align: 'end'
		},
		{
			field: 'committed',
			label: ctx.t('stock.availability.committed'),
			kind: quantityKind,
			align: 'end',
			cell: committedCell
		},
		{
			field: 'free_now',
			label: ctx.t('stock.availability.free_now'),
			kind: quantityKind,
			align: 'end',
			cell: freeNowCell
		},
		{
			field: 'low_30d',
			label: ctx.t('stock.availability.low_30d'),
			kind: quantityKind,
			align: 'end',
			cell: low30dCell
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
{#snippet committedCell({ row }: { row: StockRow })}
	<Inline align="center" justify="end" gap="xs">
		<span class="tabular-nums"><Show {ctx} kind={quantityKind} value={row.committed} /></span>
		{#if row.unreserved_7d_count > 0}
			<Badge variant="warning">
				{ctx.t('stock.availability.unreserved_soon', { count: row.unreserved_7d_count })}
			</Badge>
		{/if}
	</Inline>
{/snippet}
{#snippet freeNowCell({ row }: { row: StockRow })}
	<Inline align="center" justify="end" gap="xs">
		<span class={row.over_committed ? 'font-medium tabular-nums text-destructive' : 'tabular-nums'}>
			<Show {ctx} kind={quantityKind} value={row.free_now} />
		</span>
		{#if row.over_committed}
			<Badge variant="destructive">{ctx.t('stock.availability.over_committed')}</Badge>
		{/if}
	</Inline>
{/snippet}
{#snippet low30dCell({ row }: { row: StockRow })}
	<Inline align="center" justify="end" gap="xs">
		<span class={row.short ? 'font-medium tabular-nums text-destructive' : 'tabular-nums'}>
			<Show {ctx} kind={quantityKind} value={row.low_30d} />
		</span>
		{#if row.short}
			<Badge variant="destructive">
				{row.low_30d_date
					? `${ctx.t('stock.availability.short')} · ${row.low_30d_date}`
					: ctx.t('stock.availability.short')}
			</Badge>
		{/if}
	</Inline>
{/snippet}
{#snippet stock()}
	{#if failure}
		<EmptyState tone="danger" title={failure.message} />
	{:else if !visibleRows}
		<div aria-busy="true" aria-label={ctx.t('component.reports_loading')}><TableSkeleton /></div>
	{:else}
		<Stack size="fill" gap="sm">
			<Inline align="center" justify="between" gap="sm">
				<SegmentedControl
					label={ctx.t('models.stock_snapshots.label')}
					value={stockFilter}
					on_change={(next) => {
						if (next === 'all' || next === 'attention') stockFilter = next;
					}}
					options={[
						{ value: 'all', label: ctx.t('stock.availability.filter_all') },
						{
							value: 'attention',
							label: ctx.t('stock.availability.filter_attention', { count: attentionCount })
						}
					]}
				/>
			</Inline>
			<Table
				{ctx}
				layout="grid"
				of={visibleRows}
				key="stock_regions_3axis"
				initial_filter={{ active: { eq: true } }}
				columns={stockColumns}
				on_open={(row) => {
					selectedStockId = row.$id;
				}}
				toolbar={{
					title: incomplete
						? `${ctx.t('models.stock_snapshots.label')} · ${ctx.t('stock.availability.incomplete')}`
						: ctx.t('models.stock_snapshots.label'),
					description: visibleRows.some((row) => row.stock_as_of === null)
						? ctx.t('stock.availability.unconfirmed')
						: ctx.t('stock.availability.basis_3axis'),
					new: false,
					actions:
						visibleRows.length > 0
							? [
									{
										icon: 'lucide:file-spreadsheet',
										name: ctx.t('component.export_xlsx'),
										run: () => downloadXlsx('stock', day.today, stockColumns, visibleRows)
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
		</Stack>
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
{#if selectedRawRow}
	<StockForecastDrawer
		{ctx}
		row={selectedRawRow}
		on_close={() => {
			selectedStockId = null;
		}}
	/>
{/if}
