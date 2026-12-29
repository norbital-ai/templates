<script lang="ts">
	import { ConnectionBadge, type PageContext } from '@norbital-ai/fuselage/page';
	import { Effect } from 'effect';
	let { ctx }: { ctx: PageContext } = $props();
	import { EmptyState, Table, Tabs, format, type Col } from '@norbital-ai/ui';
	import { AppShell, Stack } from '@norbital-ai/ui/layout';
	import { ledgersRead } from '../../../integration/kingdee/ledger.js';
	import {
		downloadWorkbook,
		exportAction,
		xlsxWorkbook,
		type XlsxColumn
	} from '../../../lib/xlsx.js';
	import { stockReadFor } from '../../../lib/cover.js';
	import {
		freshAt,
		isLive,
		stockProjection,
		scopeOf,
		type StockScope
	} from '../../../service/stock_availability/+service.js';
	import ListState from '../../../lib/ui/list-state.svelte';
	import OverlayFailure from '../../../lib/ui/overlay-failure.svelte';
	import Quantity from '../../../lib/ui/quantity.svelte';
	import ReservedGoods from './reserved-goods.svelte';
	import StockRegionPicker from './stock-region-picker.svelte';
	import { displayUnit, qtyToDisplay } from '../../../service/quantities/+service.js';

	const clock = ctx.clock('minute');
	const day = ctx.clock('day');
	const ledgers = $derived(
		ctx.catalog?.sys_integration ? ctx.query.sys_integration(ledgersRead) : null
	);
	const disconnected = $derived(
		ledgers?.current?.rows.every(({ state }) => state !== 'connected') === true
	);
	const stockTabs = new Set(['stock', 'reserved', 'products', 'warehouses']);
	const initialTab = (() => {
		if (typeof location === 'undefined') return 'stock';
		const q = new URL(location.href).searchParams.get('tab');
		return q && stockTabs.has(q) ? q : 'stock';
	})();
	let tab = $state(initialTab);
	let stockVisited = $state(initialTab === 'stock' || initialTab === 'reserved');
	let scope = $state<StockScope>('all');
	/** The product (and specific warehouse) whose sheet is open, and which of its views it opened on. */
	type Opened = {
		readonly product: string;
		readonly scope: StockScope;
		readonly on: 'overview' | 'movements';
	};
	// a notice about goods, reserved or asked for, opens the page on its product's orders
	const linked =
		typeof location === 'undefined' ? null : new URL(location.href).searchParams.get('product');
	let opened = $state.raw<Opened | null>(
		linked ? { product: linked, scope: 'all', on: 'movements' } : null
	);

	function selectTab(next: string) {
		tab = next;
		if (next === 'stock' || next === 'reserved') stockVisited = true;
		if (typeof location !== 'undefined' && typeof history !== 'undefined') {
			const url = new URL(location.href);
			url.searchParams.set('tab', next);
			history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
		}
	}
	const logistics = $derived(ctx.catalog?.products?.query === 'logistics');
	const anyProductRead = $derived(
		tab === 'products' ? ctx.query.products({ name: 'stock', limit: 1 }) : null
	);
	const hasProducts = $derived((anyProductRead?.current?.rows.length ?? 0) > 0);
	const inventory = $derived(stockVisited ? stockReadFor(ctx) : null);
	const book = $derived(inventory?.current ?? null);
	const failure = $derived(inventory?.error);
	// the minute only says whether a product's stock is still fresh to reserve from, in its sheet
	const projected = $derived(
		book ? stockProjection(book.answer, { today: day.today, others: book.others.rows }) : null
	);
	const supply = $derived(projected?.products ?? null);
	const rows = $derived(
		supply
			?.filter(isLive)
			.flatMap((product) => {
				const regions =
					scope === 'all'
						? product.regions
						: product.regions.filter((region) => scopeOf(region) === scope);
				const shown = (value: string | null) => qtyToDisplay(value, product.parts.unit);
				return regions.map((region) => {
					const regionScope = scopeOf(region);
					return {
						$id: `${product.$id}::${regionScope}`,
						productId: product.$id,
						scope: regionScope,
						warehouse: region.region ?? ctx.t('stock.availability.no_region'),
						code: product.code,
						product: product.product,
						unit: displayUnit(product.unit, ctx.locale) || product.unit,
						stock: shown(region.stock),
						reserved: shown(region.reserved),
						due: shown(region.due),
						available: shown(region.available)
					};
				});
			})
			.sort(
				(a, b) => a.product.localeCompare(b.product) || a.warehouse.localeCompare(b.warehouse)
			) ?? null
	);
	type StockRow = NonNullable<typeof rows>[number];
	/** When Kingdee's stock was read: the oldest reading, where ledgers differ. */
	const readAt = $derived.by(() => {
		const times = supply?.map((product) => product.stock_as_of) ?? [];
		return times.length === 0 || times.includes(null)
			? null
			: times.reduce((oldest, time) => ((time ?? '') < (oldest ?? '') ? time : oldest));
	});
	const openedProduct = $derived.by(() => {
		const product = supply?.find((one) => one.$id === opened?.product);
		return product && projected
			? freshAt(product, projected.freshness, Date.parse(clock.now))
			: null;
	});
	// a product's sheet loads when one is first opened
	const drawer = () => import('./stock-forecast-drawer.svelte');

	const quantityKind = { kind: 'decimal', scale: 3, optional: true } as const;
	const stockColumns = $derived<readonly Col<StockRow>[]>([
		{ field: 'product', label: ctx.t('models.stock_snapshots.fields.product') },
		{ field: 'warehouse', label: ctx.t('models.orders.fields.warehouse') },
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
		...(['reserved', 'due'] as const).map((field) => ({
			field,
			hide: 'narrow' as const,
			label: ctx.t(`stock.availability.${field}`),
			kind: quantityKind,
			align: 'end' as const,
			cell: quantityCell
		}))
	]);
	/** What a product's export tells of it before its price. */
	const productFields = [
		'source_number',
		'name',
		'category',
		'spec',
		'producing_area',
		'brand',
		'brand_en',
		'unit'
	] as const;
	const productColumns = $derived<XlsxColumn[]>([
		...productFields.map((field) => ({ field, label: ctx.t(`models.products.fields.${field}`) })),
		...(logistics
			? []
			: [
					{
						field: 'tax_rate',
						label: ctx.t('models.products.fields.tax_rate'),
						format: { kind: 'number', scale: 2 } as const
					}
				]),
		{ field: 'active', label: ctx.t('models.products.fields.active') }
	]);
	const exportProducts = (): Effect.Effect<void, Error> =>
		Effect.gen(function* () {
			const answer = logistics
				? yield* ctx.query.products({
						name: 'logistics',
						// fuselage-check:allow page-read-limit -- the workbook lists every product, read once when it is downloaded
						limit: 10000,
						omit: ['source']
					})
				: yield* ctx.query.products({
						name: 'default',
						// fuselage-check:allow page-read-limit -- the workbook lists every product, read once when it is downloaded
						limit: 10000,
						omit: ['source', 'pricing_floors']
					});
			const mapped = answer.rows.map((row) => ({
				...row,
				brand: row.brand?.name ?? null,
				unit: displayUnit(row.unit, ctx.locale) || row.unit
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
			opened = { product: row.productId, scope: row.scope, on: 'overview' };
		}}
		toolbar={{
			title: !supply
				? ctx.t('models.stock_snapshots.label')
				: readAt
					? ctx.t('stock.availability.read_at', {
							time: format({ kind: 'instant' }, readAt, { locale: ctx.locale })
						})
					: ctx.t('stock.availability.unconfirmed'),
			new: false,
			trailing: regionPicker,
			actions: exportAction(ctx.t('component.export_xlsx'), 'stock', day.today, stockColumns, rows)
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
{#snippet reserved()}
	<ReservedGoods
		{ctx}
		products={supply}
		freshness={projected?.freshness ?? 0}
		{scope}
		failure={failure?.message ?? null}
		on_scope_change={(next) => (scope = next)}
	/>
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
		<ConnectionBadge {ctx} of="kingdee" name={ctx.t('component.kingdee')} />
	{/snippet}
	<Stack size="fill" gap="sm">
		<Tabs
			value={tab}
			on_value_change={selectTab}
			tabs={[
				{ name: 'stock', title: ctx.t('models.stock_snapshots.label'), body: stock },
				{ name: 'reserved', title: ctx.t('stock.reserved.tab'), body: reserved },
				{ name: 'products', title: ctx.t('models.products.label'), body: products },
				{ name: 'warehouses', title: ctx.t('models.warehouses.label'), body: warehouses }
			]}
		/>
	</Stack>
</AppShell>
<!-- each keeps the product it was given while it closes, so a read that fails or drops the product takes only the drawer -->
{#each openedProduct ? [openedProduct] : [] as product (product.$id)}
	{#await drawer() then { default: StockForecastDrawer }}
		<StockForecastDrawer
			{ctx}
			{product}
			region_label={projected?.regionLabel}
			opens_on={opened?.on ?? 'overview'}
			initial_scope={opened?.scope ?? scope}
			on_close={() => {
				opened = null;
			}}
		/>
	{:catch failure}
		<OverlayFailure
			{ctx}
			title={product.product}
			{failure}
			on_close={() => {
				opened = null;
			}}
		/>
	{/await}
{/each}
