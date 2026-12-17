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
		open_record,
		use_act,
		type Col
	} from '@norbital-ai/ui';
	import { Bound, Cluster, Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import { addDays, buildDailyStockCurve, formatQty } from '../../../lib/stock-reservations.js';
	import { displayUnit, qtyToDisplay } from '../../../lib/unit-display.js';
	import type { StockAvailabilityRow } from './stock-availability.js';

	let {
		ctx,
		row,
		on_close
	}: {
		ctx: PageContext;
		row: StockAvailabilityRow;
		on_close: () => void;
	} = $props();

	const day = ctx.clock('day');
	const today = $derived(day.today);
	let horizon = $state<'14' | '30' | '60'>('30');
	let includeDraftPos = $state(false);
	let excludeStaleOverdue = $state(false);
	let selectedDate = $state<string | null>(null);
	let pingedOwners = $state<Record<string, boolean>>({});

	const horizonDays = $derived(Number(horizon));
	const historyDays = $derived(horizon === '14' ? 14 : 30);
	const historyStart = $derived(addDays(today, -historyDays));

	// Lazy-load sparse historical EOD balances ONLY when the drawer is open and a region is selected.
	const historyRead = $derived(
		row.region_key && ctx.catalog?.stock_balance_history
			? ctx.query({
					stock_balance_history: {
						where: {
							source: { eq: row.source_id },
							product: { eq: row.product_id },
							region_key: { eq: row.region_key },
							on_date: { gte: historyStart, lt: today }
						},
						fields: ['on_date', 'closing_on_hand', 'unit'],
						order_by: { on_date: 'asc' },
						limit: 500
					}
				})
			: null
	);
	const anchorRead = $derived(
		row.region_key && ctx.catalog?.stock_balance_history
			? ctx.query({
					stock_balance_history: {
						where: {
							source: { eq: row.source_id },
							product: { eq: row.product_id },
							region_key: { eq: row.region_key },
							on_date: { lt: historyStart }
						},
						fields: ['on_date', 'closing_on_hand', 'unit'],
						order_by: { on_date: 'desc' },
						limit: 1
					}
				})
			: null
	);

	const actualBd = $derived(row.on_hand !== null ? BigDecimal.fromStringUnsafe(row.on_hand) : null);
	const forecast = $derived(
		buildDailyStockCurve({
			today,
			historyDays,
			horizonDays,
			windowDays: row.window_days,
			staleDays: row.stale_days,
			actualOnHand: actualBd,
			stockUnit: row.unit && !row.unit.includes(' / ') ? row.unit : null,
			historyRows: historyRead?.current?.stock_balance_history.rows ?? [],
			anchorRow: anchorRead?.current?.stock_balance_history.rows[0] ?? null,
			lines: row.schedule_lines,
			includeDraftPos,
			excludeStaleOverdue
		})
	);

	const shownUnit = $derived(displayUnit(row.unit, ctx.locale) || row.unit || '');
	const fmt = (bd: BigDecimal.BigDecimal | null) => {
		if (bd === null) return '—';
		const raw = formatQty(bd);
		return qtyToDisplay(raw, row.unit) ?? raw;
	};

	const chartData = $derived(
		forecast.points.map((pt) => ({
			date: pt.date,
			historical:
				pt.historical === null
					? null
					: Number(qtyToDisplay(String(pt.historical), row.unit) ?? pt.historical),
			projected:
				pt.projected === null
					? null
					: Number(qtyToDisplay(String(pt.projected), row.unit) ?? pt.projected)
		}))
	);

	const hasStaleOverdue = $derived(forecast.overdueSales.some((m) => m.stale));
	const overdueSoQty = $derived(BigDecimal.sumAll(forecast.overdueSales.map((m) => m.openQty)));
	const visibleMovements = $derived(
		selectedDate === null
			? forecast.movements
			: forecast.movements.filter((m) =>
					selectedDate === today ? m.deliveryDate <= today : m.deliveryDate === selectedDate
				)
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
		const key = `${m.orderNumber}:${m.lineId}`;
		pingAct.run(
			ctx
				.run('ping_stock_holder', {
					order_number: m.orderNumber,
					product: row.product_id,
					...(row.region ? { region_label: row.region } : {})
				})
				.pipe(
					Effect.tap(() =>
						Effect.sync(() => {
							pingedOwners = { ...pingedOwners, [key]: true };
						})
					)
				)
		);
	}

	type MovementRow = {
		readonly $id: string;
		readonly lineId: string;
		readonly orderId: string;
		readonly orderNumber: string;
		readonly direction: 'sales' | 'purchasing';
		readonly linked: boolean;
		readonly ownerId: string;
		readonly ownerName: string;
		readonly batchLabel: string;
		readonly deliveryDate: string;
		readonly qtyText: string;
		readonly reserved: boolean;
		readonly stale: boolean;
	};
	const movementRows = $derived<readonly MovementRow[]>(
		visibleMovements.map((m) => ({
			$id: m.lineId,
			lineId: m.lineId,
			orderId: m.orderId,
			orderNumber: m.orderNumber,
			direction: m.direction,
			linked: m.linked,
			ownerId: m.ownerId,
			ownerName: m.ownerName,
			batchLabel: m.batchLabel,
			deliveryDate: m.deliveryDate,
			qtyText: fmt(m.openQty),
			reserved: m.reserved,
			stale: m.stale
		}))
	);

	const movementColumns = $derived<readonly Col<MovementRow>[]>([
		{ field: 'deliveryDate', label: ctx.t('stock.forecast.col_date') },
		{
			field: 'qtyText',
			label: ctx.t('stock.forecast.col_delta'),
			align: 'end',
			cell: deltaCell
		},
		{ field: 'orderNumber', label: ctx.t('stock.forecast.col_order'), cell: orderCell },
		{ field: 'ownerName', label: ctx.t('stock.forecast.col_owner') },
		{ field: 'reserved', label: ctx.t('stock.forecast.col_status'), cell: statusCell },
		{ field: 'lineId', label: ctx.t('stock.forecast.col_actions'), align: 'end', cell: actionsCell }
	]);
</script>

{#snippet deltaCell({ row: m }: { row: MovementRow })}
	{@const sign = m.direction === 'purchasing' ? '+' : '-'}
	<span
		class={m.direction === 'purchasing'
			? 'font-medium tabular-nums text-success'
			: 'font-medium tabular-nums text-foreground'}
	>
		{sign}{m.qtyText}
		{shownUnit}
	</span>
{/snippet}

{#snippet orderCell({ row: m }: { row: MovementRow })}
	<span class="font-medium tabular-nums">{m.orderNumber}</span>
	<span class="ms-1 text-xs text-muted-foreground">({m.batchLabel})</span>
{/snippet}

{#snippet statusCell({ row: m }: { row: MovementRow })}
	{#if m.direction === 'purchasing'}
		<Badge variant={m.linked ? 'info' : 'outline'}>
			{ctx.t(m.linked ? 'stock.forecast.status_confirmed_po' : 'stock.forecast.status_draft_po')}
		</Badge>
	{:else if m.stale}
		<Badge variant="destructive">{ctx.t('stock.forecast.status_stale')}</Badge>
	{:else if m.reserved}
		<Badge variant="success">{ctx.t('stock.forecast.status_reserved')}</Badge>
	{:else}
		<Badge variant="warning">{ctx.t('stock.forecast.status_projected_warn')}</Badge>
	{/if}
{/snippet}

{#snippet actionsCell({ row: m }: { row: MovementRow })}
	{@const pingKey = `${m.orderNumber}:${m.lineId}`}
	<Inline align="center" justify="end" gap="xs">
		{#if canOpenMovement(m)}
			<Button
				variant="ghost"
				onclick={() => {
					on_close();
					open_record('orders', m.orderId);
				}}
			>
				{ctx.t('stock.forecast.open_order')}
			</Button>
		{/if}
		{#if m.direction === 'sales' && m.ownerId && m.ownerId !== actorId && canPing}
			<Button
				variant="outline"
				disabled={pingAct.pending || Boolean(pingedOwners[pingKey])}
				onclick={() => sendPing(m)}
			>
				<Icon name="lucide:bell" class="size-3.5" />
				{pingedOwners[pingKey]
					? ctx.t('stock.forecast.ping_sent', { owner: m.ownerName })
					: ctx.t('stock.forecast.ping_holder')}
			</Button>
		{/if}
	</Inline>
{/snippet}

{#snippet drawerHeader()}
	<Stack gap="xs">
		<span class="text-sm font-medium text-foreground">
			{row.product} · {row.region ?? ctx.t('stock.availability.no_region')}
		</span>
		<span class="text-xs text-muted-foreground">
			{row.code} · {ctx.t('stock.forecast.title')}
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
		<!-- 3-Axis KPI Strip -->
		<div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
			<Surface tone="subtle" padding="sm" radius="control">
				<Stack gap="xs">
					<span class="text-xs text-muted-foreground">{ctx.t('stock.availability.actual')}</span>
					<span class="text-base font-medium tabular-nums">
						{fmt(actualBd)}
						{shownUnit}
					</span>
				</Stack>
			</Surface>
			<Surface tone="subtle" padding="sm" radius="control">
				<Stack gap="xs">
					<span class="text-xs text-muted-foreground">{ctx.t('stock.availability.committed')}</span>
					<span class="text-base font-medium tabular-nums">
						{fmt(forecast.committed)}
						{shownUnit}
					</span>
				</Stack>
			</Surface>
			<Surface tone="subtle" padding="sm" radius="control">
				<Stack gap="xs">
					<span class="text-xs text-muted-foreground">{ctx.t('stock.availability.free_now')}</span>
					<span
						class={forecast.overCommitted
							? 'text-base font-medium tabular-nums text-destructive'
							: 'text-base font-medium tabular-nums'}
					>
						{fmt(forecast.freeNow)}
						{shownUnit}
					</span>
				</Stack>
			</Surface>
			<Surface tone="subtle" padding="sm" radius="control">
				<Stack gap="xs">
					<span class="text-xs text-muted-foreground">{ctx.t('stock.forecast.lowest')}</span>
					<span
						class={forecast.lowestProjected &&
						BigDecimal.isNegative(forecast.lowestProjected.balance)
							? 'text-base font-medium tabular-nums text-destructive'
							: 'text-base font-medium tabular-nums'}
					>
						{fmt(forecast.lowestProjected?.balance ?? null)}
						{shownUnit}
						{#if forecast.lowestProjected}
							<span class="block text-xs font-normal text-muted-foreground">
								{forecast.lowestProjected.date}
							</span>
						{/if}
					</span>
				</Stack>
			</Surface>
		</div>

		<!-- Operational Callout Banners -->
		{#if forecast.overCommitted}
			<Alert.Root variant="destructive" size="sm">
				<Alert.Description>
					{ctx.t('stock.forecast.over_committed_banner', {
						deficit: fmt(BigDecimal.abs(forecast.freeNow)),
						unit: shownUnit
					})}
				</Alert.Description>
			</Alert.Root>
		{/if}
		{#if forecast.overdueSales.length > 0}
			<Alert.Root variant="warning" size="sm">
				<Alert.Description>
					{ctx.t('stock.forecast.overdue_so_banner', {
						count: forecast.overdueSales.length,
						qty: fmt(overdueSoQty),
						unit: shownUnit
					})}
				</Alert.Description>
			</Alert.Root>
		{/if}
		{#if forecast.delayedPurchases.length > 0}
			<Alert.Root variant="warning" size="sm">
				<Alert.Description>
					<Stack gap="xs">
						<span>
							{ctx.t('stock.forecast.delayed_po_banner', {
								orders: forecast.delayedPurchases
									.map(
										(p) => `${p.orderNumber} (+${fmt(p.openQty)} ${shownUnit}, ${p.deliveryDate})`
									)
									.join(', ')
							})}
						</span>
						<span class="text-xs text-muted-foreground">
							{ctx.t('stock.forecast.delayed_po_hint')}
						</span>
					</Stack>
				</Alert.Description>
			</Alert.Root>
		{/if}
		{#if row.unassigned_lines.length > 0}
			<Alert.Root variant="info" size="sm">
				<Alert.Description>
					{ctx.t('stock.forecast.unassigned_banner', { count: row.unassigned_lines.length })}
				</Alert.Description>
			</Alert.Root>
		{/if}

		<!-- Chart Toggles -->
		<Cluster align="center" gap="md">
			<label class="inline-flex cursor-pointer items-center gap-2 text-sm">
				<Checkbox
					checked={includeDraftPos}
					on_checked_change={(checked) => (includeDraftPos = checked === true)}
				/>
				<span>{ctx.t('stock.forecast.include_draft_pos')}</span>
			</label>
			{#if hasStaleOverdue}
				<label class="inline-flex cursor-pointer items-center gap-2 text-sm">
					<Checkbox
						checked={excludeStaleOverdue}
						on_checked_change={(checked) => (excludeStaleOverdue = checked === true)}
					/>
					<span>{ctx.t('stock.forecast.exclude_stale')}</span>
				</label>
			{/if}
		</Cluster>

		<!-- Historical + Projected Step-Line Chart -->
		<Surface tone="card" padding="md" radius="control" class="border border-border">
			{#if chartData.length > 0}
				<Bound height="18rem">
					<Chart
						{ctx}
						kind="line"
						interpolation="step"
						of={chartData}
						x="date"
						y={['historical', 'projected']}
						bucket_buttons={false}
						selected={selectedDate}
						reference_lines={[
							{ axis: 'y', value: 0, tone: 'danger', dashed: true },
							{
								axis: 'x',
								value: today,
								label: ctx.t('stock.forecast.today'),
								tone: 'muted',
								dashed: true
							}
						]}
						series_styles={{
							historical: {
								label: ctx.t('stock.forecast.historical'),
								color: 'var(--color-chart-1)'
							},
							projected: {
								label: ctx.t('stock.forecast.projected'),
								color: 'var(--color-chart-2)',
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

		<!-- Interactive Movements Ledger -->
		<Stack gap="sm">
			<Inline align="center" justify="between" gap="sm">
				<h4 class="text-sm font-medium">{ctx.t('stock.forecast.movements_title')}</h4>
				{#if selectedDate !== null}
					<Inline align="center" gap="xs">
						<Badge variant="outline">
							{ctx.t('stock.forecast.filtered_day', { date: selectedDate })}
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
