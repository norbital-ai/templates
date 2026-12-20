<script lang="ts">
	// One product: what can be reserved in each region, the projection of every delivery over all regions, and where
	// reserved goods are managed.
	import { untrack } from 'svelte';
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { BigDecimal } from 'effect';
	import {
		Alert,
		Badge,
		Button,
		Chart,
		Checkbox,
		EmptyState,
		Label,
		SegmentedControl,
		Sheet,
		Table,
		format,
		open_record,
		type Col,
		Icon,
		Tabs
	} from '@norbital-ai/ui';
	import { Bound, Inline, Stack, Scroll } from '@norbital-ai/ui/layout';
	import {
		PICKED_ROW,
		flagText,
		orderInAll,
		orderTotalsFor,
		reservationActions,
		shownText,
		shownUnit,
		type ReservationKind
	} from '../../../lib/cover.js';
	import {
		closingOn,
		firstShort,
		leftBy,
		project,
		supplyPoints,
		toBuyBy,
		type Delivery
	} from '../../../lib/projection.js';
	import { knownThrough } from '../../../lib/past-orders.js';
	import { addDays, toBaseQty } from '../../../lib/quantities.js';
	import { qtyToDisplay } from '../../../lib/unit-display.js';
	import type { ProductStock, StockFigures } from '../../../lib/stock-availability.js';
	import CoverAnswer from '../../../lib/ui/cover-answer.svelte';
	import ReservationDialog, {
		type ReservationIntent
	} from '../../../lib/ui/reservation-dialog.svelte';
	import DeliveryActions from '../../../lib/ui/delivery-actions.svelte';
	import ReportTotals from '../../../lib/ui/report-totals.svelte';
	import DayTotals from './day-totals.svelte';
	import PastDay from './past-day.svelte';
	import Quantity from '../../../lib/ui/quantity.svelte';

	/** Days of past stock left of today. */
	const HISTORY_DAYS = 14;
	/** The days ahead a purchase is sized for. */
	const BUY_DAYS = [1, 7, 14] as const;

	let {
		ctx,
		product,
		opens_on = 'overview',
		on_day = null,
		on_close
	}: {
		ctx: PageContext;
		product: ProductStock;
		/** Which of its two views it opens on, and on which day's movements. */
		opens_on?: 'overview' | 'movements';
		on_day?: string | null;
		on_close: () => void;
	} = $props();

	const day = ctx.clock('day');
	const today = $derived(day.today);
	let horizon = $state<'14' | '30' | '60'>('30');
	let includeDraftPurchases = $state(false);
	let selectedDate = $state<string | null>(untrack(() => on_day));
	let tab = $state<'overview' | 'movements'>(untrack(() => opens_on));
	let intent = $state<ReservationIntent | null>(null);
	/** A picked day that has passed: it is told from what was planned for it, not from the projection. */
	const pastDay = $derived(
		selectedDate !== null && selectedDate < today ? PlainDate.parse(selectedDate) : undefined
	);

	const unit = $derived(product.parts.unit);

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
	const projection = $derived(
		project({
			today,
			stock: product.parts.stock,
			unit,
			lines: product.parts.lines,
			includeDraftPurchases
		})
	);

	const unitName = $derived(shownUnit(ctx, unit));
	const fmt = (value: BigDecimal.BigDecimal | null) => shownText(ctx, value, unit) ?? '—';
	const point = (value: number | null) =>
		value === null ? null : Number(qtyToDisplay(String(value), unit) ?? value);
	const chartData = $derived(
		supplyPoints(projection, {
			today,
			unit,
			ahead: Number(horizon),
			back: HISTORY_DAYS,
			history: historyRead?.current?.stock_balance_history.rows ?? [],
			known_through: knownThrough(product.parts.days_read_at, ctx.tz)
		}).map(({ date, past, needed, available }) => ({
			date,
			past: point(past),
			needed: point(needed),
			available: point(available)
		}))
	);
	const counted = ['stock', 'reserved', 'due', 'available'] as const;
	/** What can be reserved is each region's own: one row for each, and all of them together where there are several. */
	const figures = $derived.by(() => {
		const row = (id: string, region: string, held: StockFigures) => ({
			$id: id,
			region,
			stock: qtyToDisplay(held.stock, unit),
			reserved: qtyToDisplay(held.reserved, unit),
			due: qtyToDisplay(held.due, unit),
			available: qtyToDisplay(held.available, unit)
		});
		const regions = product.regions.map((held) =>
			row(held.region_key ?? 'none', held.region ?? ctx.t('stock.availability.no_region'), held)
		);
		return regions.length === 1
			? regions
			: [...regions, row('all', ctx.t('stock.availability.all_regions'), product)];
	});
	const short = $derived(firstShort(projection));
	const passed = $derived(projection.uncounted.filter(({ why }) => why === 'passed'));
	/** What the reader must know before the figures, in one notice. */
	const notices = $derived([
		...(projection.stocked && !projection.known ? [ctx.t('stock.forecast.unknown_banner')] : []),
		...(short
			? [
					ctx.t('stock.forecast.short_banner', {
						by: fmt(short.by),
						from: format({ kind: 'date' }, short.from, { locale: ctx.locale }),
						unit: unitName
					})
				]
			: []),
		...(passed.length > 0
			? [
					ctx.t('stock.forecast.passed_banner', {
						sales: passed.filter(({ line }) => line.direction === 'sales').length,
						purchases: passed.filter(({ line }) => line.direction === 'purchasing').length
					})
				]
			: [])
	]);

	const member = $derived(ctx.actor?.kind === 'member' ? ctx.actor : null);
	const actorId = $derived(member?.id ?? null);
	const canReadAllOrders = $derived(
		Boolean(
			member &&
			(member.admin ||
				ctx.policies.some((p) => ['manager', 'finance', 'crc', 'logistics'].includes(p)))
		)
	);
	const canOpen = (row: SheetRow) => {
		if (!row.orderId) return false;
		if (canReadAllOrders) return true;
		if (row.direction === 'purchasing' && ctx.policies.includes('procurement')) return true;
		return row.direction === 'sales' && actorId !== null && row.ownerId === actorId;
	};

	/** A row's own delivery, by the row's id: what its answer and its buttons are worked out from. */
	const shownDeliveries = $derived(
		new Map<string, { readonly delivery: Delivery; readonly reserved: boolean }>(
			projection.deliveries.flatMap((delivery) => [
				[`${delivery.line.lineId}:reserved`, { delivery, reserved: true }],
				[`${delivery.line.lineId}:open`, { delivery, reserved: false }]
			])
		)
	);
	const answerOf = (row: SheetRow) => {
		const found = shownDeliveries.get(row.$id);
		return found
			? found.reserved
				? ({ kind: 'reserved' } as const)
				: found.delivery.answer
			: null;
	};
	const actionsOf = (row: SheetRow) => {
		const found = shownDeliveries.get(row.$id);
		return found
			? reservationActions(found.delivery, actorId, projection.deliveries)
					.filter((kind) => (found.reserved ? kind !== 'reserve' : kind === 'reserve'))
					.map((kind) => ({ kind, delivery: found.delivery }))
			: [];
	};
	/** The list as it is walked: reserved goods first, then what arrives and what is wanted, day by day. */
	const rows = $derived.by(() => {
		const until = addDays(today, Number(horizon));
		const lineOf = ({ line }: Pick<Delivery, 'line'>) => ({
			date: line.date,
			orderId: line.orderId,
			orderNumber: line.orderNumber,
			batchLabel: line.batchLabel,
			ownerId: line.ownerId,
			ownerName: line.ownerName,
			direction: line.direction,
			linked: line.linked
		});
		const of = (delivery: Delivery, reserved: boolean) => ({
			$id: `${delivery.line.lineId}:${reserved ? 'reserved' : 'open'}`,
			day: delivery.day,
			arrival: false,
			held: reserved,
			...lineOf(delivery),
			quantity: `−${fmt(reserved ? delivery.reserved : delivery.rest)}`,
			left: reserved ? '—' : fmt(delivery.left),
			short: !reserved && delivery.left !== null && BigDecimal.isNegative(delivery.left),
			// a reservation may itself wait for an approval
			flags: delivery.flags.filter((flag) => !reserved || flag === 'held')
		});
		const held = projection.deliveries.filter(({ reserved }) => BigDecimal.isPositive(reserved));
		const walked = [
			...projection.arrivals.map((arrival) => ({
				$id: arrival.line.lineId,
				day: arrival.day,
				arrival: true,
				held: false,
				...lineOf(arrival),
				quantity: `+${fmt(arrival.quantity)}`,
				left: '—',
				short: false,
				flags: []
			})),
			...projection.deliveries
				.filter(({ rest, answer }) => BigDecimal.isPositive(rest) || answer.kind === 'unknown')
				.map((delivery) => of(delivery, false))
		]
			// what arrives on a day can go out that day; deliveries keep the order they were walked in
			.map((row, index) => ({ row, index }))
			.sort(
				(a, b) =>
					a.row.day.localeCompare(b.row.day) ||
					Number(b.row.arrival) - Number(a.row.arrival) ||
					a.index - b.index
			)
			.map(({ row }) => row);
		// what is late counts for nothing until it has a new date, so it comes first; a past day tells its own
		const late = projection.uncounted.map(({ line }) => ({
			$id: line.lineId,
			day: line.date ?? today,
			arrival: line.direction === 'purchasing',
			held: false,
			...lineOf({ line }),
			quantity: `${line.direction === 'sales' ? '−' : '+'}${fmt(unit ? toBaseQty(line.openQty, line.unit, unit) : null)}`,
			left: '—',
			short: false,
			flags: line.date === null ? (['no_date'] as const) : []
		}));
		// what is reserved is always listed: whoever asks for goods looks for who holds them
		return [
			...late,
			...held.map((delivery) => of(delivery, true)),
			// a day picked on the timeline may lie further ahead
			...walked.filter((row) => selectedDate !== null || row.day <= until)
		].filter((row) => selectedDate === null || row.day === selectedDate);
	});
	type SheetRow = (typeof rows)[number];
	const totals = $derived(
		orderTotalsFor(ctx, [...new Set(rows.flatMap(({ orderId }) => orderId ?? []))])
	);
	const totalOf = $derived(new Map(totals?.current?.orders.rows.map((order) => [order.id, order])));
	const shownRows = $derived(
		rows.map((row) => ({
			...row,
			...orderInAll(ctx, row.orderId === null ? undefined : totalOf.get(row.orderId))
		}))
	);
	/** What is there at the end of a day: in stock on one that has passed, left by the projection from today on. */
	const balance = (on: PlainDate) =>
		on < today
			? closingOn(historyRead?.current?.stock_balance_history.rows ?? [], on, {
					unit,
					known_through: knownThrough(product.parts.days_read_at, ctx.tz)
				})
			: leftBy(projection, on);
	/** A picked day from today on. */
	const nextDay = $derived(
		selectedDate !== null && selectedDate >= today ? PlainDate.parse(selectedDate) : undefined
	);

	/** The row whose actions stand at the foot of the sheet. */
	let pickedId = $state<string | null>(null);
	const picked = $derived(rows.find((row) => row.$id === pickedId) ?? null);
	const act = (row: SheetRow, kind: ReservationKind) => {
		intent = actionsOf(row).find((action) => action.kind === kind) ?? null;
	};
	const openOrder = (row: SheetRow) => {
		on_close();
		if (row.orderId) open_record('orders', row.orderId);
	};
	const inUnit = (text: string) => (unitName ? `${text} (${unitName})` : text);
	const columns = $derived<readonly Col<(typeof shownRows)[number]>[]>([
		{ field: 'orderNumber', label: ctx.t('stock.forecast.col_order'), cell: orderCell },
		{
			field: 'held',
			card_label: ctx.t('cover.answer.label'),
			label: ctx.t('cover.answer.label'),
			cell: answerCell
		},
		{
			field: 'quantity',
			label: inUnit(ctx.t('cover.column.quantity')),
			align: 'end',
			cell: deltaCell
		},
		{
			field: 'order_total',
			label: ctx.t('plan.day.order_total'),
			kind: { kind: 'text', optional: true },
			align: 'end'
		},
		{ field: 'date', label: ctx.t('stock.forecast.col_date'), cell: dateCell },
		{
			field: 'left',
			hide: 'narrow',
			label: inUnit(ctx.t('stock.forecast.col_left')),
			align: 'end',
			cell: leftCell
		}
	]);
</script>

{#snippet dateCell({ row }: { row: SheetRow })}
	{#if row.date}
		{format({ kind: 'date' }, row.date, { locale: ctx.locale })}
	{:else}
		<span class="text-muted-foreground">—</span>
	{/if}
{/snippet}

{#snippet deltaCell({ row }: { row: SheetRow })}
	<span
		class={row.arrival
			? 'font-medium tabular-nums text-success'
			: 'font-medium tabular-nums text-foreground'}
	>
		{row.quantity}
	</span>
{/snippet}

{#snippet leftCell({ row }: { row: SheetRow })}
	<span class={row.short ? 'font-medium tabular-nums text-destructive' : 'tabular-nums'}>
		{row.left}
	</span>
{/snippet}

{#snippet orderCell({ row }: { row: (typeof shownRows)[number] })}
	<span class="font-medium tabular-nums">{row.orderNumber}</span>
	{#if row.batchLabel}
		<span class="ms-1 text-xs text-muted-foreground">({row.batchLabel})</span>
	{/if}
	{#if row.order_items}
		<span class="ms-1 text-xs text-muted-foreground">{row.order_items}</span>
	{/if}
	{#if row.ownerName}
		<span class="ms-1 text-xs text-muted-foreground">{row.ownerName}</span>
	{/if}
	{#if row.arrival}
		<Badge inline variant={row.linked ? 'info' : 'outline'}>
			{ctx.t(row.linked ? 'stock.forecast.status_confirmed_po' : 'stock.forecast.status_draft_po')}
		</Badge>
	{/if}
	{#each row.flags as flag (flag)}
		<Badge inline variant="outline">{flagText(ctx, flag)}</Badge>
	{/each}
{/snippet}

{#snippet answerCell({ row }: { row: SheetRow })}
	{@const answer = answerOf(row)}
	{#if answer}
		<CoverAnswer {ctx} {answer} {unit} />
	{:else if row.date !== null && row.date < today}
		<Badge inline variant="destructive">
			{ctx.t(row.arrival ? 'plan.risk.overdue_purchase' : 'plan.risk.overdue_sale')}
		</Badge>
	{/if}
{/snippet}

{#snippet horizonControl()}
	<span class="text-xs text-muted-foreground">{ctx.t('stock.forecast.horizon')}</span>
	<SegmentedControl
		label={ctx.t('stock.forecast.horizon')}
		value={horizon}
		on_change={(next) => {
			if (next === '14' || next === '30' || next === '60') horizon = next;
		}}
		options={[
			{ value: '14', label: ctx.t('stock.forecast.horizon_days', { days: 14 }) },
			{ value: '30', label: ctx.t('stock.forecast.horizon_days', { days: 30 }) },
			{ value: '60', label: ctx.t('stock.forecast.horizon_days', { days: 60 }) }
		]}
	/>
{/snippet}
{#snippet overview()}
	<Scroll name={ctx.t('stock.forecast.tab_overview')} size="fill" inset>
		<Stack gap="md">
			{#if notices.length > 0}
				<Alert.Root variant={short ? 'destructive' : 'warning'} size="sm">
					<Alert.Description>
						{#each notices as notice (notice)}<p>{notice}</p>{/each}
					</Alert.Description>
				</Alert.Root>
			{/if}

			<table class="w-full text-sm">
				<thead class="text-xs text-muted-foreground">
					<tr>
						<th class="pb-1 text-start font-normal">
							{ctx.t('models.warehouses.fields.group_code')}
						</th>
						{#each counted as field (field)}
							<th class="pb-1 ps-3 text-end font-normal">{ctx.t(`stock.availability.${field}`)}</th>
						{/each}
					</tr>
				</thead>
				<tbody>
					{#each figures as held (held.$id)}
						<tr>
							<td class="py-1">{held.region}</td>
							{#each counted as field (field)}
								<td class="py-1 ps-3 text-end">
									<Quantity {ctx} value={held[field]} unit={unitName} />
								</td>
							{/each}
						</tr>
					{/each}
				</tbody>
			</table>

			<Stack gap="xs">
				<span class="text-xs text-muted-foreground">{ctx.t('stock.forecast.to_buy')}</span>
				<ReportTotals
					rows={projection.known
						? [
								{
									key: 'buy',
									figures: BUY_DAYS.map((days) => ({
										label: ctx.t(`stock.forecast.to_buy_${days}`),
										value: `${fmt(toBuyBy(projection, addDays(today, days)))} ${unitName}`
									}))
								}
							]
						: null}
					labels={BUY_DAYS.map((days) => ctx.t(`stock.forecast.to_buy_${days}`))}
				/>
			</Stack>

			<Inline align="center" justify="end" gap="sm">{@render horizonControl()}</Inline>
			<Bound height="18rem">
				{#if projection.known}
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
								label: ctx.t('stock.forecast.col_there'),
								color: 'var(--color-chart-3)'
							},
							needed: {
								label: ctx.t('stock.forecast.col_wanted'),
								color: 'var(--destructive)',
								dashed: true
							}
						}}
						on_select={(bucket) => {
							selectedDate = bucket.x;
							tab = 'movements';
						}}
					/>
				{:else}
					<EmptyState size="fill" title={ctx.t('stock.forecast.no_chart_data')} />
				{/if}
			</Bound>
		</Stack>
	</Scroll>
{/snippet}
{#snippet pickedDay()}
	{#if selectedDate !== null}
		<Button variant="outline" onclick={() => (selectedDate = null)}>
			{ctx.t('stock.forecast.filtered_day', {
				date: format({ kind: 'date' }, selectedDate, { locale: ctx.locale })
			})}
			<Icon name="lucide:x" class="size-3.5" />
		</Button>
	{/if}
{/snippet}
{#snippet scope()}
	<Checkbox
		id="stock-draft-purchases"
		checked={includeDraftPurchases}
		on_checked_change={(checked) => (includeDraftPurchases = checked === true)}
	/>
	<Label for="stock-draft-purchases">{ctx.t('stock.forecast.include_draft_pos')}</Label>
	{@render horizonControl()}
{/snippet}
{#snippet rowActions(row: SheetRow)}
	{#if picked?.$id !== row.$id}
		<DeliveryActions
			{ctx}
			kinds={actionsOf(row).map(({ kind }) => kind)}
			on_act={(kind) => act(row, kind)}
			on_open={canOpen(row) ? () => openOrder(row) : undefined}
		/>
	{/if}
{/snippet}
{#snippet movements()}
	{#if pastDay}
		<PastDay {ctx} {product} on={pastDay} {balance} controls={pickedDay} on_leave={on_close} />
	{:else if nextDay}
		<Stack size="fill" gap="sm">
			<DayTotals
				{ctx}
				{unit}
				before={nextDay === today
					? leftBy(projection, today) && BigDecimal.subtract(projection.stock, projection.reserved)
					: balance(addDays(nextDay, -1))}
				out={BigDecimal.sumAll(
					projection.deliveries.flatMap((one) => (one.day === nextDay ? [one.rest] : []))
				)}
				in={BigDecimal.sumAll(
					projection.arrivals.flatMap((one) => (one.day === nextDay ? [one.quantity] : []))
				)}
				after={balance(nextDay)}
				affected={projection.deliveries.filter(
					({ day: on, answer }) => on >= nextDay && answer.kind === 'short'
				).length}
			/>
			{@render planned()}
		</Stack>
	{:else}{@render planned()}{/if}
{/snippet}
{#snippet planned()}
	<Table
		{ctx}
		of={shownRows}
		key="stock_forecast_movements"
		{columns}
		on_open={(row) => {
			if (canOpen(row) || actionsOf(row).length > 0)
				pickedId = pickedId === row.$id ? null : row.$id;
		}}
		row_class={(row) => (row.$id === pickedId ? PICKED_ROW : undefined)}
		row_trailing={rowActions}
		toolbar={{ title: false, new: false, export: true, controls: pickedDay, trailing: scope }}
	>
		{#snippet empty()}
			<EmptyState title={ctx.t('stock.forecast.movements_empty')} />
		{/snippet}
	</Table>
{/snippet}
{#snippet pickedBar()}
	{#if picked}
		{@const row = picked}
		<DeliveryActions
			{ctx}
			name={[row.orderNumber, row.batchLabel, row.ownerName].filter(Boolean).join(' · ')}
			kinds={actionsOf(row).map(({ kind }) => kind)}
			on_act={(kind) => act(row, kind)}
			on_open={canOpen(row) ? () => openOrder(row) : undefined}
		/>
	{/if}
{/snippet}

{#snippet drawerHeader()}
	<Stack gap="xs">
		<span class="text-sm font-medium text-foreground">{product.product}</span>
		<span class="text-xs text-muted-foreground">
			{product.code} · {product.stock_as_of
				? ctx.t('stock.availability.read_at', {
						time: format({ kind: 'instant' }, product.stock_as_of, { locale: ctx.locale })
					})
				: ctx.t('stock.availability.unconfirmed')}
		</span>
	</Stack>
{/snippet}

<Sheet
	open
	side="right"
	class="[--sheet-w:64rem]"
	memory="stock-forecast"
	header={drawerHeader}
	footer={picked && tab === 'movements' ? pickedBar : undefined}
	on_open_change={(open) => {
		if (!open) on_close();
	}}
>
	<Tabs
		value={tab}
		on_value_change={(next) => (tab = next === 'movements' ? 'movements' : 'overview')}
		tabs={[
			{ name: 'overview', title: ctx.t('stock.forecast.tab_overview'), body: overview },
			{ name: 'movements', title: ctx.t('stock.forecast.tab_movements'), body: movements }
		]}
	/>
</Sheet>
{#if intent}
	<ReservationDialog {ctx} {product} {intent} on_close={() => (intent = null)} />
{/if}
