<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { BigDecimal, Effect } from 'effect';
	import {
		Alert,
		Badge,
		Button,
		Chart,
		Checkbox,
		EmptyState,
		Icon,
		SegmentedControl,
		Sheet,
		Table,
		format,
		open_record,
		use_act,
		type Col
	} from '@norbital-ai/ui';
	import { Bound, Cluster, Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import { addDays, assessSupply, BUY_DAYS, formatQty } from '../../../lib/stock-on-hand.js';
	import { displayUnit, qtyToDisplay } from '../../../lib/unit-display.js';
	import { scopeOf, type ProductStock, type StockScope } from '../../../lib/stock-availability.js';
	import StockRegionPicker from './stock-region-picker.svelte';

	/** Days of past stock left of today. */
	const HISTORY_DAYS = 14;

	let {
		ctx,
		product,
		scope,
		on_scope,
		on_close
	}: {
		ctx: PageContext;
		product: ProductStock;
		/** All regions together, or one. */
		scope: StockScope;
		on_scope: (next: StockScope) => void;
		on_close: () => void;
	} = $props();

	const day = ctx.clock('day');
	const today = $derived(day.today);
	let horizon = $state<'14' | '30' | '60'>('30');
	let includeDraftPurchases = $state(false);
	let selectedDate = $state<string | null>(null);
	let pingedOwners = $state<Record<string, boolean>>({});

	const shown = $derived(
		scope === 'all' ? product : product.regions.find((region) => scopeOf(region) === scope)
	);
	const unit = $derived(shown?.actual ? shown.unit : null);
	const actual = $derived(shown?.actual ? BigDecimal.fromStringUnsafe(shown.actual) : null);

	const historyRead = $derived(
		ctx.catalog?.stock_balance_history
			? ctx.query({
					stock_balance_history: {
						where: {
							source: { eq: product.source_id },
							product: { eq: product.$id },
							on_date: { lt: today }
						},
						fields: ['region_key', 'on_date', 'closing_on_hand', 'unit'],
						order_by: { on_date: 'desc' },
						limit: 1000
					}
				})
			: null
	);
	const supply = $derived(
		assessSupply({
			today,
			horizonDays: Number(horizon),
			historyDays: HISTORY_DAYS,
			actual,
			unit,
			lines: shown?.lines ?? [],
			includeDraftPurchases,
			historyRows: (historyRead?.current?.stock_balance_history.rows ?? []).filter(
				(balance) => scope === 'all' || balance.region_key === scope
			)
		})
	);

	const shownUnit = $derived(displayUnit(unit, ctx.locale) || unit || '');
	const fmt = (value: BigDecimal.BigDecimal | null) => {
		if (value === null) return '—';
		const raw = formatQty(value);
		return qtyToDisplay(raw, unit) ?? raw;
	};
	const total = (lines: readonly { readonly quantity: BigDecimal.BigDecimal }[]) =>
		fmt(BigDecimal.sumAll(lines.map((line) => line.quantity)));

	const point = (value: number | null) =>
		value === null ? null : Number(qtyToDisplay(String(value), unit) ?? value);
	const chartData = $derived(
		supply.points.map(({ date, past, needed, available }) => ({
			date,
			past: point(past),
			needed: point(needed),
			available: point(available)
		}))
	);
	const figures = $derived([
		{ label: ctx.t('stock.availability.actual'), value: supply.stocked ? supply.actual : null },
		{
			label: ctx.t('stock.availability.sales_in_window'),
			value: supply.known ? supply.salesInWindow : null
		},
		{
			label: ctx.t('stock.availability.purchases_in_window'),
			value: supply.known ? supply.purchasesInWindow : null
		},
		{ label: ctx.t('stock.availability.on_hand'), value: supply.known ? supply.onHand : null }
	]);
	/** Purchases arriving that no warehouse claims: one region's view cannot count them. */
	const unplaced = $derived(
		scope === 'all' || scope === 'none'
			? []
			: assessSupply({
					today,
					horizonDays: Number(horizon),
					actual,
					unit,
					lines: product.regions.find((region) => region.region_key === null)?.lines ?? []
				}).movements.filter((line) => line.direction === 'purchasing')
	);

	const member = $derived(ctx.actor?.kind === 'member' ? ctx.actor : null);
	const actorId = $derived(member?.id ?? null);
	const canReadAllOrders = $derived(
		Boolean(
			member &&
			(member.admin ||
				ctx.policies.some((p) => ['manager', 'finance', 'crc', 'logistics'].includes(p)))
		)
	);
	const canOpenMovement = (m: MovementRow) => {
		if (!m.orderId) return false;
		if (canReadAllOrders) return true;
		if (m.direction === 'purchasing' && ctx.policies.includes('procurement')) return true;
		if (m.direction === 'sales' && actorId !== null && m.ownerId === actorId) return true;
		return false;
	};
	const canPing = $derived(
		Boolean(
			member &&
			(member.admin ||
				ctx.policies.some((p) => ['sales', 'manager', 'procurement', 'logistics'].includes(p)))
		)
	);
	const pingAct = use_act(ctx);

	function sendPing(m: MovementRow) {
		if (!m.orderNumber || !canPing) return;
		const label = product.regions.find((region) =>
			region.lines.some((line) => line.lineId === m.$id)
		)?.region;
		pingAct.run(
			ctx
				.run('ping_stock_holder', {
					order_number: m.orderNumber,
					product: product.$id,
					...(label ? { region_label: label } : {})
				})
				.pipe(
					Effect.tap(() =>
						Effect.sync(() => {
							pingedOwners = { ...pingedOwners, [m.$id]: true };
						})
					)
				)
		);
	}

	const movementRows = $derived(
		[...supply.movements, ...supply.lateSales, ...supply.latePurchases]
			.filter(
				({ date }) =>
					date <= addDays(today, Number(horizon)) &&
					(selectedDate === null || date === selectedDate)
			)
			.map(({ lineId, quantity, left, ...line }) => ({
				...line,
				$id: lineId,
				quantity: `${line.direction === 'sales' ? '−' : '+'}${fmt(quantity)}`,
				short: left !== null && supply.known && BigDecimal.isNegative(left),
				left: left === null || !supply.known ? null : fmt(left)
			}))
	);
	type MovementRow = (typeof movementRows)[number];

	const movementColumns = $derived<readonly Col<MovementRow>[]>([
		{ field: 'date', label: ctx.t('stock.forecast.col_date'), kind: { kind: 'date' } },
		{ field: 'orderNumber', label: ctx.t('stock.forecast.col_order'), cell: orderCell },
		{ field: 'ownerName', label: ctx.t('stock.forecast.col_owner') },
		{ field: 'quantity', label: ctx.t('stock.forecast.col_delta'), align: 'end', cell: deltaCell },
		{ field: 'left', label: ctx.t('stock.forecast.col_left'), align: 'end', cell: leftCell },
		{ field: '$id', label: ctx.t('stock.forecast.col_actions'), align: 'end', cell: actionsCell }
	]);
</script>

{#snippet deltaCell({ row: m }: { row: MovementRow })}
	<span
		class={m.direction === 'purchasing'
			? 'font-medium tabular-nums text-success'
			: 'font-medium tabular-nums text-foreground'}
	>
		{m.quantity}
	</span>
{/snippet}

{#snippet leftCell({ row: m }: { row: MovementRow })}
	<span class={m.short ? 'font-medium tabular-nums text-destructive' : 'tabular-nums'}>
		{m.left ?? '—'}
	</span>
{/snippet}

{#snippet orderCell({ row: m }: { row: MovementRow })}
	<span class="font-medium tabular-nums">{m.orderNumber}</span>
	{#if m.batchLabel}
		<span class="ms-1 text-xs text-muted-foreground">({m.batchLabel})</span>
	{/if}
	{@render status(m)}
{/snippet}

{#snippet status(m: MovementRow)}
	{#if m.late}
		<Badge variant="destructive">{ctx.t('orders.groups.late')}</Badge>
	{:else if m.direction === 'purchasing'}
		<Badge variant={m.linked ? 'info' : 'outline'}>
			{ctx.t(m.linked ? 'stock.forecast.status_confirmed_po' : 'stock.forecast.status_draft_po')}
		</Badge>
	{/if}
{/snippet}

{#snippet actionsCell({ row: m }: { row: MovementRow })}
	<Inline align="center" justify="end" gap="xs">
		{#if canOpenMovement(m)}
			<Button
				variant="ghost"
				onclick={() => {
					on_close();
					if (m.orderId) open_record('orders', m.orderId);
				}}
			>
				{ctx.t('stock.forecast.open_order')}
			</Button>
		{/if}
		{#if m.direction === 'sales' && m.ownerId && m.ownerId !== actorId && canPing}
			<Button
				variant="outline"
				disabled={pingAct.pending || Boolean(pingedOwners[m.$id])}
				onclick={() => sendPing(m)}
			>
				<Icon name="lucide:bell" class="size-3.5" />
				{pingedOwners[m.$id]
					? ctx.t('stock.forecast.ping_sent', { owner: m.ownerName ?? '' })
					: ctx.t('stock.forecast.ping_holder')}
			</Button>
		{/if}
	</Inline>
{/snippet}

{#snippet drawerHeader()}
	<Stack gap="xs">
		<span class="text-sm font-medium text-foreground">{product.product}</span>
		<span class="text-xs text-muted-foreground">
			{product.code} · {ctx.t('stock.forecast.title')}
		</span>
	</Stack>
{/snippet}

{#snippet drawerActions()}
	<SegmentedControl
		label={ctx.t('stock.forecast.title')}
		value={horizon}
		on_change={(next) => {
			if (next === '14' || next === '30' || next === '60') horizon = next;
		}}
		options={[
			{ value: '14', label: ctx.t('stock.forecast.horizon_14d') },
			{ value: '30', label: ctx.t('stock.forecast.horizon_30d') },
			{ value: '60', label: ctx.t('stock.forecast.horizon_60d') }
		]}
	/>
{/snippet}

<Sheet
	open
	side="right"
	class="w-full max-w-3xl sm:max-w-3xl"
	memory="stock-forecast"
	header={drawerHeader}
	actions={drawerActions}
	on_open_change={(open) => {
		if (!open) on_close();
	}}
>
	<Stack gap="md">
		<Cluster align="center" gap="md">
			{#if product.regions.length > 1}
				<StockRegionPicker {ctx} regions={product.regions} {scope} on_change={on_scope} />
			{/if}
			<label class="inline-flex cursor-pointer items-center gap-2 text-sm">
				<Checkbox
					checked={includeDraftPurchases}
					on_checked_change={(checked) => (includeDraftPurchases = checked === true)}
				/>
				<span>{ctx.t('stock.forecast.include_draft_pos')}</span>
			</label>
		</Cluster>

		<div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
			{#each figures as { label, value } (label)}
				<Surface tone="subtle" padding="sm" radius="control">
					<Stack gap="xs">
						<span class="text-xs text-muted-foreground">{label}</span>
						<span
							class={value && BigDecimal.isNegative(value)
								? 'text-base font-medium tabular-nums text-destructive'
								: 'text-base font-medium tabular-nums'}
						>
							{fmt(value)}
							{shownUnit}
						</span>
					</Stack>
				</Surface>
			{/each}
		</div>

		<Stack gap="xs">
			<span class="text-xs text-muted-foreground">{ctx.t('stock.forecast.to_buy')}</span>
			<div class="grid grid-cols-3 gap-2">
				{#each BUY_DAYS as days (days)}
					<Surface tone="subtle" padding="sm" radius="control">
						<Stack gap="xs">
							<span class="text-xs text-muted-foreground">
								{ctx.t(`stock.forecast.to_buy_${days}`)}
							</span>
							<span class="text-base font-medium tabular-nums">
								{fmt(supply.known ? supply.toBuy[days] : null)}
								{shownUnit}
							</span>
						</Stack>
					</Surface>
				{/each}
			</div>
		</Stack>

		{#if supply.short}
			<Alert.Root variant="destructive" size="sm">
				<Alert.Description>
					{ctx.t('stock.forecast.short_banner', {
						by: fmt(supply.short.by),
						from: format({ kind: 'date' }, supply.short.from, { locale: ctx.locale }),
						most: fmt(supply.short.most),
						unit: shownUnit
					})}
				</Alert.Description>
			</Alert.Root>
		{/if}
		{#if supply.lateSales.length > 0}
			<Alert.Root variant="warning" size="sm">
				<Alert.Description>
					{ctx.t('stock.forecast.late_sales_banner', {
						count: supply.lateSales.length,
						quantity: total(supply.lateSales),
						unit: shownUnit
					})}
				</Alert.Description>
			</Alert.Root>
		{/if}
		{#if supply.latePurchases.length > 0}
			<Alert.Root variant="warning" size="sm">
				<Alert.Description>
					{ctx.t('stock.forecast.late_purchases_banner', {
						count: supply.latePurchases.length,
						quantity: total(supply.latePurchases),
						unit: shownUnit
					})}
				</Alert.Description>
			</Alert.Root>
		{/if}
		{#if unplaced.length > 0}
			<Alert.Root variant="info" size="sm">
				<Alert.Description>
					{ctx.t('stock.forecast.unplaced_banner', {
						quantity: total(unplaced),
						unit: shownUnit
					})}
				</Alert.Description>
			</Alert.Root>
		{/if}

		<Surface tone="card" padding="md" radius="control" class="border border-border">
			{#if supply.known}
				<Bound height="18rem">
					<Chart
						{ctx}
						kind="line"
						interpolation="step"
						of={chartData}
						x="date"
						y={['past', 'available', 'needed']}
						bucket_buttons={false}
						selected={selectedDate}
						reference_lines={[
							{
								axis: 'x',
								value: today,
								label: ctx.t('stock.forecast.today'),
								tone: 'muted',
								dashed: true
							}
						]}
						series_styles={{
							past: { label: ctx.t('stock.forecast.past'), color: 'var(--color-chart-1)' },
							available: {
								label: ctx.t('stock.forecast.available'),
								color: 'var(--color-chart-3)'
							},
							needed: {
								label: ctx.t('stock.forecast.needed'),
								color: 'var(--destructive)',
								dashed: true
							}
						}}
						on_select={(bucket) => (selectedDate = selectedDate === bucket.x ? null : bucket.x)}
					/>
				</Bound>
			{:else}
				<EmptyState title={ctx.t('stock.forecast.no_chart_data')} />
			{/if}
		</Surface>

		<Stack gap="sm">
			<Inline align="center" justify="between" gap="sm">
				<h4 class="text-sm font-medium">
					{ctx.t('stock.forecast.movements_title', { unit: shownUnit })}
				</h4>
				{#if selectedDate !== null}
					<Inline align="center" gap="xs">
						<Badge variant="outline">
							{ctx.t('stock.forecast.filtered_day', {
								date: format({ kind: 'date' }, selectedDate, { locale: ctx.locale })
							})}
						</Badge>
						<Button variant="ghost" onclick={() => (selectedDate = null)}>
							{ctx.t('stock.forecast.show_all_days')}
						</Button>
					</Inline>
				{/if}
			</Inline>
			<Table
				{ctx}
				embedded
				layout="grid"
				of={movementRows}
				key="stock_forecast_movements"
				columns={movementColumns}
				toolbar={false}
			>
				{#snippet empty()}
					<EmptyState title={ctx.t('stock.forecast.movements_empty')} />
				{/snippet}
			</Table>
		</Stack>
	</Stack>
</Sheet>
