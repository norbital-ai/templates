<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Effect } from 'effect';
	let { ctx }: { ctx: PageContext } = $props();
	import { EmptyState, Table, Tabs, format, type Col } from '@norbital-ai/ui';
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
	import { stockReadFor } from '../../../lib/cover.js';
	import {
		isLive,
		stockAvailability,
		scopeOf,
		type ProductStock,
		type StockScope
	} from '../../../lib/stock-availability.js';
	import ListState from '../../../lib/ui/list-state.svelte';
	import Quantity from '../../../lib/ui/quantity.svelte';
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
	const stockTabs = new Set(['stock', 'products', 'warehouses']);
	const initialTab = (() => {
		if (typeof location === 'undefined') return 'stock';
		const q = new URL(location.href).searchParams.get('tab');
		return q && stockTabs.has(q) ? q : 'stock';
	})();
	let tab = $state(initialTab);
	let stockVisited = $state(initialTab === 'stock');
	let scope = $state<StockScope>('all');
	/** The product whose sheet is open, and which of its views it opened on. */
	type Opened = { readonly product: string; readonly on: 'overview' | 'movements' };
	// a notice about goods, reserved or asked for, opens the page on its product's orders
	const linked =
		typeof location === 'undefined' ? null : new URL(location.href).searchParams.get('product');
	let opened = $state.raw<Opened | null>(linked ? { product: linked, on: 'movements' } : null);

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
	const inventory = $derived(stockVisited ? stockReadFor(ctx) : null);
	const answer = $derived(inventory?.current ?? null);
	const failure = $derived(inventory?.error);
	const incomplete = $derived(Boolean(answer && Object.values(answer).some((page) => page.next)));
	const supply = $derived<readonly ProductStock[] | null>(
		answer
			? stockAvailability(answer, { today: day.today, now: Date.parse(clock.now) }).products
			: null
	);
	const rows = $derived(
		supply
			?.filter(isLive)
			.flatMap((product) => {
				const part =
					scope === 'all' ? product : product.regions.find((region) => scopeOf(region) === scope);
				if (!part) return [];
				const shown = (value: string | null) => qtyToDisplay(value, product.parts.unit);
				return [
					{
						$id: product.$id,
						code: product.code,
						product: product.product,
						unit: displayUnit(product.unit, ctx.locale) || product.unit,
						stock: shown(part.stock),
						reserved: shown(part.reserved),
						due: shown(part.due),
						available: shown(part.available)
					}
				];
			})
			.sort((a, b) => a.product.localeCompare(b.product)) ?? null
	);
	type StockRow = NonNullable<typeof rows>[number];
	/** When Kingdee's stock was read: the oldest reading, where ledgers differ. */
	const readAt = $derived.by(() => {
		const times = supply?.map((product) => product.stock_as_of) ?? [];
		return times.length === 0 || times.includes(null)
			? null
			: times.reduce((oldest, time) => ((time ?? '') < (oldest ?? '') ? time : oldest));
	});
	const openedProduct = $derived(
		supply?.find((product) => product.$id === opened?.product) ?? null
	);

	const quantityKind = { kind: 'decimal', scale: 3, optional: true } as const;
	const stockColumns = $derived<readonly Col<StockRow>[]>([
		{ field: 'product', label: ctx.t('models.stock_snapshots.fields.product') },
		{ field: 'code', hide: 'narrow', label: ctx.t('models.products.fields.source_number') },
		{
			field: 'available',
			card_label: ctx.t('stock.availability.available'),
			label: ctx.t('stock.availability.available'),
			description: ctx.t('stock.availability.basis'),
			kind: quantityKind,
			align: 'end',
			cell: quantityCell
		},
		{
			field: 'stock',
			card_label: ctx.t('stock.availability.stock'),
			label: ctx.t('stock.availability.stock'),
			kind: quantityKind,
			align: 'end',
			cell: quantityCell
		},
		{
			field: 'reserved',
			hide: 'narrow',
			label: ctx.t('stock.availability.reserved'),
			kind: quantityKind,
			align: 'end',
			cell: quantityCell
		},
		{
			field: 'due',
			hide: 'narrow',
			label: ctx.t('stock.availability.due'),
			kind: quantityKind,
			align: 'end',
			cell: quantityCell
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
{#snippet quantityCell({ row, value }: { row: StockRow; value: string | null | undefined })}
	<Quantity {ctx} {value} unit={row.unit} />
{/snippet}
{#snippet regionPicker()}
	<StockRegionPicker
		{ctx}
		regions={supply?.flatMap((product) => product.regions) ?? []}
		{scope}
		on_change={(next) => (scope = next)}
	/>
{/snippet}
{#snippet stock()}
	<Table
		{ctx}
		of={rows ?? []}
		key="stock_cover"
		columns={stockColumns}
		on_open={(row) => {
			opened = { product: row.$id, on: 'overview' };
		}}
		toolbar={{
			title: incomplete ? ctx.t('stock.availability.incomplete') : false,
			new: false,
			trailing: regionPicker,
			actions: rows?.length
				? [
						{
							icon: 'lucide:file-spreadsheet',
							name: ctx.t('component.export_xlsx'),
							run: () => downloadXlsx('stock', day.today, stockColumns, rows ?? [])
						}
					]
				: []
		}}
	>
		{#snippet empty()}
			<ListState
				{ctx}
				failure={failure?.message ?? null}
				loading={!rows}
				title={ctx.t('component.stock_empty')}
				{...disconnected ? { hint: ctx.t('component.kingdee_empty_connect_hint') } : {}}
			/>
		{/snippet}
	</Table>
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
	description={supply
		? readAt
			? ctx.t('stock.availability.read_at', {
					time: format({ kind: 'instant' }, readAt, { locale: ctx.locale })
				})
			: ctx.t('stock.availability.unconfirmed')
		: ctx.t('app.warehouse.description')}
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
				{ name: 'stock', title: ctx.t('models.stock_snapshots.label'), body: stock },
				{ name: 'products', title: ctx.t('models.products.label'), body: products },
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
		opens_on={opened?.on ?? 'overview'}
		on_close={() => {
			opened = null;
		}}
	/>
{/each}
