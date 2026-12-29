<script lang="ts">
	// Centralised Reserved Goods view inside Warehouse: lists every visible reserved sales line with its
	// associated sales order, warehouse, delivery date, and inline Release/Give/Ask/Open controls, plus a
	// non-leaking per-unit totals reconciliation strip covering other salespeople's reservations.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Badge, EmptyState, Table, format, open_record, type Col } from '@norbital-ai/ui';
	import { Bound, Stack } from '@norbital-ai/ui/layout';
	import { DECIMAL_ZERO, cmpDecimal, type ScaledDecimal } from '@norbital-ai/fuselage/pure';
	import {
		PICKED_ROW,
		reservableQty,
		reservationActions,
		shownQty,
		shownText,
		shownUnit,
		type ReservationKind
	} from '../../../lib/cover.js';
	import {
		buildReservedGoodsView,
		type ReservedGoodsRow
	} from '../../../service/reserved_goods/+service.js';
	import {
		freshAt,
		type ProjectedStock,
		type StockScope
	} from '../../../service/stock_availability/+service.js';
	import DeliveryActions from '../../../lib/ui/delivery-actions.svelte';
	import ListState from '../../../lib/ui/list-state.svelte';
	import Quantity from '../../../lib/ui/quantity.svelte';
	import ReportTotals from '../../../lib/ui/report-totals.svelte';
	import type { ReservationIntent } from '../../../lib/ui/reservation-dialog.svelte';
	import StockRegionPicker from './stock-region-picker.svelte';
	import { exportAction } from '../../../lib/xlsx.js';

	const reservationDialog = () => import('../../../lib/ui/reservation-dialog.svelte');

	let {
		ctx,
		products,
		freshness,
		scope,
		failure,
		on_scope_change
	}: {
		ctx: PageContext;
		products: readonly ProjectedStock[] | null;
		freshness: number;
		scope: StockScope;
		failure: string | null;
		on_scope_change: (next: StockScope) => void;
	} = $props();

	const day = ctx.clock('day');
	const clock = ctx.clock('minute');
	const actorId = $derived(ctx.actor?.kind === 'member' ? ctx.actor.id : null);

	const view = $derived(products ? buildReservedGoodsView(products, scope) : null);

	type DisplayRow = {
		readonly $id: string;
		readonly productName: string;
		readonly productCode: string;
		readonly warehouse: string;
		readonly orderId: ReservedGoodsRow['orderId'];
		readonly orderNumber: string;
		readonly batchLabel: string;
		readonly ownerName: string;
		readonly date: ReservedGoodsRow['date'];
		readonly reserved: string | null;
		readonly open: string | null;
		readonly unit: string;
		readonly held: boolean;
	};

	const rawById = $derived(new Map((view?.rows ?? []).map((r) => [r.$id, r])));
	const rows = $derived<readonly DisplayRow[] | null>(
		view
			? view.rows.map((r) => ({
					$id: r.$id,
					productName: r.productName,
					productCode: r.productCode,
					warehouse: r.warehouse ?? ctx.t('stock.availability.no_region'),
					orderId: r.orderId,
					orderNumber: r.orderNumber,
					batchLabel: r.batchLabel,
					ownerName: r.ownerName ?? '—',
					date: r.date,
					reserved: shownQty(r.reserved, r.unit),
					open: shownQty(r.open, r.unit),
					unit: shownUnit(ctx, r.unit),
					held: r.held
				}))
			: null
	);

	const fmtQty = (value: ScaledDecimal, unit: string | null) => {
		const text = shownText(ctx, value, unit) ?? '0';
		const u = shownUnit(ctx, unit);
		return u ? `${text} ${u}` : text;
	};

	const hasOthers = $derived(
		Boolean(view?.totalsByUnit.some((u) => cmpDecimal(u.othersReserved, DECIMAL_ZERO) > 0))
	);
	const totalLabels = $derived([
		ctx.t('stock.reserved.visible_total'),
		...(hasOthers ? [ctx.t('stock.reserved.others_total')] : []),
		ctx.t('stock.reserved.grand_total')
	]);
	const totalRows = $derived(
		view
			? view.totalsByUnit.map((entry) => ({
					key: entry.unit ?? 'unit',
					figures: [
						{
							label: ctx.t('stock.reserved.visible_total'),
							value: `${fmtQty(entry.visibleReserved, entry.unit)} · ${ctx.t('stock.reserved.lines_count', { count: entry.visibleLines })}`
						},
						...(hasOthers
							? [
									{
										label: ctx.t('stock.reserved.others_total'),
										value: `${fmtQty(entry.othersReserved, entry.unit)} · ${ctx.t('stock.reserved.lines_count', { count: entry.othersLines })}`
									}
								]
							: []),
						{
							label: ctx.t('stock.reserved.grand_total'),
							value: fmtQty(entry.totalReserved, entry.unit)
						}
					]
				}))
			: null
	);

	let pickedId = $state<string | null>(null);
	const picked = $derived(rows?.find((r) => r.$id === pickedId) ?? null);
	let activeDialog = $state<{
		readonly product: ProjectedStock;
		readonly intent: ReservationIntent;
	} | null>(null);
	const activeProduct = $derived(
		activeDialog ? freshAt(activeDialog.product, freshness, Date.parse(clock.now)) : null
	);

	const actionsFor = (row: DisplayRow): readonly ReservationKind[] => {
		const raw = rawById.get(row.$id);
		if (!raw) return [];
		return reservationActions(raw.delivery, actorId, raw.product.projection.deliveries).filter(
			(kind) => kind !== 'reserve'
		);
	};

	const disabledActionsFor = (
		row: DisplayRow
	): Readonly<Partial<Record<ReservationKind, string>>> => {
		const raw = rawById.get(row.$id);
		if (!raw) return {};
		const kinds = actionsFor(row);
		if (!kinds.includes('reserve')) return {};
		const checked = freshAt(raw.product, freshness, Date.parse(clock.now));
		if (!checked.stock_fresh) return { reserve: ctx.t('orders.create.reserve_stale') };
		const region = raw.product.projection.regions.find((r) => r.regionKey === raw.regionKey);
		if (cmpDecimal(reservableQty(raw.delivery, region, day.today), DECIMAL_ZERO) <= 0) {
			return {
				reserve: ctx.t('orders.fulfillment.reserve_unavailable_hint', {
					unit: row.unit,
					warehouse: row.warehouse
				})
			};
		}
		return {};
	};

	function startAction(row: DisplayRow, kind: ReservationKind) {
		const raw = rawById.get(row.$id);
		if (!raw) return;
		activeDialog = {
			product: raw.product,
			intent: { kind, delivery: raw.delivery }
		};
	}

	const quantityKind = { kind: 'decimal', scale: 3, optional: true } as const;
	const columns = $derived<readonly Col<DisplayRow>[]>([
		{ field: 'productName', label: ctx.t('models.stock_snapshots.fields.product') },
		{ field: 'warehouse', label: ctx.t('models.orders.fields.warehouse') },
		{ field: 'orderNumber', label: ctx.t('cover.column.order'), cell: orderCell },
		{ field: 'ownerName', hide: 'narrow', label: ctx.t('cover.column.owner') },
		{
			field: 'date',
			label: ctx.t('orders.groups.estimated_delivery_date'),
			kind: { kind: 'date' }
		},
		{
			field: 'reserved',
			card_label: ctx.t('stock.availability.reserved'),
			label: ctx.t('stock.availability.reserved'),
			kind: quantityKind,
			align: 'end',
			cell: reservedCell
		},
		{
			field: 'open',
			hide: 'narrow',
			label: ctx.t('models.order_lines.fields.open_qty'),
			kind: quantityKind,
			align: 'end',
			cell: openCell
		}
	]);
</script>

{#snippet orderCell({ row }: { row: DisplayRow })}
	<span class="font-medium tabular-nums">{row.orderNumber}</span>
	{#if row.batchLabel}
		{' '}<span class="text-xs text-muted-foreground">({row.batchLabel})</span>
	{/if}
	{#if row.held}
		<Badge inline variant="outline">{ctx.t('cover.flag.held')}</Badge>
	{/if}
{/snippet}

{#snippet reservedCell({ row, value }: { row: DisplayRow; value: string | null | undefined })}
	<Quantity {ctx} {value} unit={row.unit} />
{/snippet}

{#snippet openCell({ row, value }: { row: DisplayRow; value: string | null | undefined })}
	<Quantity {ctx} {value} unit={row.unit} />
{/snippet}

{#snippet rowTrailing(row: DisplayRow)}
	<DeliveryActions
		{ctx}
		kinds={actionsFor(row)}
		disabled={disabledActionsFor(row)}
		on_act={(kind) => startAction(row, kind)}
		on_open={row.orderId ? () => open_record('orders', row.orderId!) : undefined}
	/>
{/snippet}

{#snippet regionPicker()}
	<StockRegionPicker
		{ctx}
		regions={products?.flatMap((product) => product.regions) ?? []}
		{scope}
		on_change={on_scope_change}
	/>
{/snippet}

<Stack size="fill" gap="sm">
	{#if totalRows && totalRows.length > 0}
		<ReportTotals rows={totalRows} labels={totalLabels} />
	{/if}
	<Bound size="fill" min_height="18rem">
		<Table
			{ctx}
			of={rows ?? []}
			key="warehouse_reserved_goods"
			{columns}
			on_open={(row) => {
				if (row.orderId) open_record('orders', row.orderId);
				else pickedId = pickedId === row.$id ? null : row.$id;
			}}
			row_class={(row) => (row.$id === pickedId ? PICKED_ROW : undefined)}
			row_trailing={rowTrailing}
			toolbar={{
				title: ctx.t('stock.reserved.title'),
				description: ctx.t('stock.reserved.description'),
				new: false,
				trailing: regionPicker,
				actions: exportAction(
					ctx.t('component.export_xlsx'),
					'reserved-goods',
					day.today,
					columns,
					rows
				)
			}}
		>
			{#snippet empty()}
				{#if failure || !rows}
					<ListState {ctx} {failure} loading={!rows} title={ctx.t('stock.reserved.empty')} />
				{:else}
					<EmptyState
						title={ctx.t('stock.reserved.empty')}
						{...hasOthers ? { hint: ctx.t('stock.reserved.others_only_hint') } : {}}
					/>
				{/if}
			{/snippet}
		</Table>
	</Bound>
</Stack>

{#if activeDialog && activeProduct}
	{#await reservationDialog() then { default: ReservationDialog }}
		<ReservationDialog
			{ctx}
			product={activeProduct}
			intent={activeDialog.intent}
			on_close={() => (activeDialog = null)}
		/>
	{/await}
{/if}
