<script lang="ts">
	// Unified Virtual Warehouse (`Operations → Warehouse`):
	// - Tab 1 (`Delivery plan`) overtakes the flat Stock snapshot AND merges Reserved as an interactive filter
	//   (`All stock | At risk | Reserved`), answering stock balance at any date, reserved qty & auto-release expiry,
	//   and planned orders per date without leaking colleagues' orders.
	// - Tab 2 (`Products`) and Tab 3 (`Warehouses`) keep master catalogues read-only.
	import { PlainDate } from '@norbital-ai/fuselage';
	import { ConnectionBadge, type AppPageContext } from '@norbital-ai/fuselage/page';
	import { Effect } from 'effect';
	import { Combobox, EmptyState, Table, Tabs } from '@norbital-ai/ui';
	import { AppShell, Stack } from '@norbital-ai/ui/layout';
	import { ledgersRead } from '../../../integration/kingdee/ledger.js';
	import { downloadWorkbook, xlsxWorkbook, type XlsxColumn } from '../../../lib/xlsx.js';
	import { pastLinesFor, pastOthersFor, stockReadFor } from '../../../lib/cover.js';
	import type { Showing } from '../../../service/delivery_board/+service.js';
	import { pastOthersOf } from '../../../service/past_orders/+service.js';
	import { risksOf, type Risk } from '../../../service/projection/+service.js';
	import { DECIMAL_ZERO, cmpDecimal } from '@norbital-ai/fuselage/pure';
	import {
		freshAt,
		isLive,
		stockProjection,
		scopeOf,
		type ProjectedStock,
		type StockScope
	} from '../../../service/stock_availability/+service.js';
	import OverlayFailure from '../../../lib/ui/overlay-failure.svelte';
	import DeliveryBoard, { PAST_DAYS } from './delivery-board.svelte';
	import { displayUnit } from '../../../service/quantities/+service.js';

	let { ctx }: { ctx: AppPageContext<'logistics/warehouse', 'stock'> } = $props();

	const clock = ctx.clock('minute');
	const day = ctx.clock('day');
	const ledgers = $derived(ctx.query.sys_integration(ledgersRead));
	const disconnected = $derived(
		ledgers.current?.rows.every(({ state }) => state !== 'connected') === true
	);

	type PlanFilter = 'all' | 'at_risk' | 'reserved';
	const params =
		typeof location === 'undefined' ? new URLSearchParams() : new URL(location.href).searchParams;
	const rawTab = params.get('tab');
	const initialTab = rawTab === 'products' || rawTab === 'warehouses' ? rawTab : 'stock';
	const initialFilter: PlanFilter =
		rawTab === 'reserved' ? 'reserved' : params.has('risk') ? 'at_risk' : 'all';

	let tab = $state<'stock' | 'products' | 'warehouses'>(initialTab);
	let planFilter = $state<PlanFilter>(initialFilter);
	let stockVisited = $state(initialTab === 'stock');
	let scope = $state<StockScope>('all');
	let turned = $state.raw<PlainDate | null>(null);
	let includeUnauditedSales = $state(true);
	let includeUnauditedPurchases = $state(false);

	type Opened = {
		readonly product: string;
		readonly scope: StockScope;
		readonly on: 'overview' | 'movements';
		readonly showing: Showing;
	};
	const linkedProduct = params.get('product');
	let opened = $state.raw<Opened | null>(
		linkedProduct
			? { product: linkedProduct, scope: 'all', on: 'movements', showing: { kind: 'all' } }
			: null
	);

	function selectTab(next: string) {
		if (next !== 'stock' && next !== 'products' && next !== 'warehouses') return;
		tab = next;
		if (next === 'stock') stockVisited = true;
		if (typeof location !== 'undefined' && typeof history !== 'undefined') {
			const url = new URL(location.href);
			url.searchParams.set('tab', next);
			history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
		}
	}

	const productMode = $derived(
		ctx.match({
			commercial: [
				'admin',
				'manager',
				'finance',
				'sales',
				'sales_all_orders',
				'procurement',
				'procurement_all_orders'
			],
			logistics: ['logistics']
		})
	);
	const logistics = $derived(productMode.kind === 'logistics');
	const anyProductRead = $derived(
		tab === 'products' ? ctx.query.products({ name: 'stock', limit: 1 }) : null
	);
	const hasProducts = $derived((anyProductRead?.current?.rows.length ?? 0) > 0);

	// ── Unified Virtual Warehouse reads (parallel, bounded) ──
	const inventory = $derived(stockVisited ? stockReadFor(ctx) : null);
	const from = $derived(turned ?? PlainDate.addDays(day.today, -PAST_DAYS));
	const pastRead = $derived(
		stockVisited && from < day.today
			? pastLinesFor(ctx, day.today, { from, until: day.today })
			: null
	);
	const pastSums = $derived(
		stockVisited && from < day.today
			? pastOthersFor(ctx, day.today, { from, until: day.today })
			: null
	);
	const past = $derived(pastRead?.current?.rows ?? []);
	const pastOthers = $derived(
		pastRead?.current && pastSums?.current
			? pastOthersOf(pastSums.current.rows, past, day.today)
			: []
	);
	const book = $derived(inventory?.current ?? null);
	const failure = $derived(
		(inventory?.error ?? pastRead?.error ?? pastSums?.error)?.message ??
			(pastRead?.current?.next || pastSums?.current?.next
				? ctx.t('stock.availability.incomplete')
				: null)
	);
	const projected = $derived(
		book
			? stockProjection(book.answer, {
					today: day.today,
					also: new Set([...past, ...pastOthers].map(({ product }) => product)),
					others: book.others.rows,
					includeUnauditedSales,
					includeUnauditedPurchases
				})
			: null
	);
	const supply = $derived(failure === null ? (projected?.products ?? null) : null);

	const readAt = $derived.by(() => {
		const times = supply?.map((product) => product.stock_as_of) ?? [];
		return times.length === 0 || times.includes(null)
			? null
			: times.reduce((oldest, time) => ((time ?? '') < (oldest ?? '') ? time : oldest));
	});

	const member = $derived(ctx.actor?.kind === 'member' ? ctx.actor : null);
	const readsAll = $derived(ctx.with({ query: { source_stock_commitments: 'default' } }) !== null);
	const risks = $derived(projected ? risksOf(projected) : []);
	const own = (ownerId: string | null) => ownerId !== null && ownerId === member?.id;
	const mine = (risk: Risk<ProjectedStock>) => readsAll || own(risk.ownerId);

	// Scoped counts for the unified filter dropdown (`All stock | At risk (N) | Reserved (N)`)
	const atRiskCount = $derived.by(() => {
		const keys = new Set<string>();
		for (const risk of risks) {
			if (!mine(risk)) continue;
			const rk = risk.line?.regionKey ?? null;
			if (scope !== 'all' && scopeOf({ region_key: rk }) !== scope) continue;
			keys.add(
				risk.product ? `${risk.product.$id}::${scopeOf({ region_key: rk })}` : risk.productName
			);
		}
		return keys.size;
	});
	const reservedCount = $derived.by(() => {
		if (!supply) return 0;
		let count = 0;
		for (const product of supply) {
			if (!isLive(product)) continue;
			for (const region of product.projection.regions) {
				if (cmpDecimal(region.reserved, DECIMAL_ZERO) <= 0) continue;
				if (scope !== 'all' && scopeOf({ region_key: region.regionKey }) !== scope) continue;
				count += 1;
			}
		}
		return count;
	});

	const openedProduct = $derived.by(() => {
		const product = supply?.find((one) => one.$id === opened?.product);
		return product && projected
			? freshAt(product, projected.freshness, Date.parse(clock.now))
			: null;
	});
	const drawer = () => import('./stock-forecast-drawer.svelte');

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
			const answer =
				productMode.kind === 'logistics'
					? yield* productMode.ctx.query.products({
							name: 'logistics',
							// fuselage-check:allow page-read-limit -- the workbook lists every product, read once when it is downloaded
							limit: 10000,
							omit: ['source']
						})
					: yield* productMode.ctx.query.products({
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

{#snippet planFilterControl()}
	<Combobox
		id="warehouse-plan-filter"
		aria-label={ctx.t('component.scope_show')}
		class="w-auto"
		searchable={false}
		value={planFilter}
		options={[
			{ value: 'all', label: ctx.t('stock.plan.filter_all') },
			{
				value: 'at_risk',
				label: ctx.t('stock.plan.filter_at_risk', { count: atRiskCount })
			},
			{
				value: 'reserved',
				label: ctx.t('stock.plan.filter_reserved', { count: reservedCount })
			}
		]}
		on_change={(next) => {
			if (next === 'all' || next === 'at_risk' || next === 'reserved') planFilter = next;
		}}
	/>
{/snippet}

{#snippet stock()}
	{@const filterItems = [
		{
			key: 'view',
			label: ctx.t('component.scope_show'),
			active: planFilter !== 'all',
			snippet: planFilterControl
		}
	]}
	<DeliveryBoard
		{ctx}
		products={supply}
		region_label={projected?.regionLabel}
		{past}
		{pastOthers}
		{risks}
		{mine}
		{planFilter}
		bind:scope
		bind:turned
		bind:includeUnauditedSales
		bind:includeUnauditedPurchases
		reservationReleaseDays={projected?.reservationReleaseDays ?? null}
		{readAt}
		leadingScopeItems={filterItems}
		{failure}
		on_open={(next) => {
			opened = {
				product: next.product,
				scope: next.scope,
				on: next.openOn ?? (next.showing.kind === 'all' ? 'overview' : 'movements'),
				showing: next.showing
			};
		}}
	/>
{/snippet}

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

{#snippet warehouseAddressCell({ row }: { row: Record<string, unknown> })}
	{String(row['address_override'] || row['address'] || '—')}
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
				field: 'address',
				label: ctx.t('models.warehouses.fields.address'),
				cell: warehouseAddressCell
			},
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
	title={ctx.t('component.warehouse')}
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
				{ name: 'stock', title: ctx.t('plan.title'), body: stock },
				{ name: 'products', title: ctx.t('models.products.label'), body: products },
				{ name: 'warehouses', title: ctx.t('models.warehouses.label'), body: warehouses }
			]}
		/>
	</Stack>
</AppShell>

{#each openedProduct ? [openedProduct] : [] as product (product.$id)}
	{#await drawer() then { default: StockForecastDrawer }}
		<StockForecastDrawer
			{ctx}
			{product}
			region_label={projected?.regionLabel}
			opens_on={opened?.on ?? 'overview'}
			showing={opened?.showing ?? { kind: 'all' }}
			initial_scope={opened?.scope ?? scope}
			bind:includeUnauditedSales
			bind:includeUnauditedPurchases
			reservation_release_days={projected?.reservationReleaseDays ?? null}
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
