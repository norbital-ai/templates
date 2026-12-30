<script lang="ts">
	// Strictly price-free Logistics Delivery Orders (`1 row = 1 actual DO/GRN`) view.
	// Uses `transactions.logistics` only (DB policy enforces `kind = 'delivery'` and SQL sync writes null prices).
	// Click any row to open `transactions/+representation.svelte`; expand inline for items/lots/warehouse/POD + 1-click Order link.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		Combobox,
		Icon,
		NestedTable,
		Table,
		format,
		label,
		open_record,
		type Col,
		type Kind
	} from '@norbital-ai/ui';
	import { Bound, Inline, Stack } from '@norbital-ai/ui/layout';
	import { periodRange, type Period } from '../../../service/period/+service.js';
	import {
		buildDeliveryOrdersReport,
		type DeliveryOrderItemRow,
		type LogisticsDeliveryRow,
		type LogisticsDirectionFilter,
		type LogisticsDocStatusFilter
	} from '../../../service/logistics_report/+service.js';
	import { displayUnit } from '../../../service/quantities/+service.js';
	import ListState from '../../../lib/ui/list-state.svelte';
	import PeriodPicker from '../../../lib/ui/period-picker.svelte';
	import Quantity from '../../../lib/ui/quantity.svelte';
	import ReportScope from '../../../lib/ui/report-scope.svelte';
	import ReportTotals from '../../../lib/ui/report-totals.svelte';
	import { exportAction } from '../../../lib/xlsx.js';

	let { ctx }: { ctx: PageContext } = $props();
	const day = ctx.clock('day');
	let period = $state.raw<Period>({ step: 'all', on: null });
	let direction = $state<LogisticsDirectionFilter>('all');
	let docStatus = $state<LogisticsDocStatusFilter>('all');

	const range = $derived(periodRange(period, day.today));

	const deliveriesRead = $derived(
		ctx.query.transactions({
			name: 'logistics',
			where: {
				kind: { eq: 'delivery' },
				...(direction !== 'all' ? { order: { is: { direction: { eq: direction } } } } : {}),
				...(docStatus !== 'all' ? { status: { eq: docStatus } } : {}),
				...(range ? { issued_on: { gte: range.from, lt: range.until } } : {})
			},
			order_by: [{ issued_on: 'desc' }, { reference: 'desc' }],
			limit: 500
		})
	);

	const report = $derived(
		deliveriesRead.current
			? buildDeliveryOrdersReport({
					transactions: deliveriesRead.current.rows,
					direction,
					docStatus
				})
			: null
	);

	const failure = $derived(deliveriesRead.error?.message ?? null);

	const summaryLabels = $derived([
		ctx.t('delivery_orders.kpi.total'),
		ctx.t('delivery_orders.kpi.sales_do'),
		ctx.t('delivery_orders.kpi.purchase_grn'),
		ctx.t('reports.logistics.deliveries_issued'),
		ctx.t('reports.logistics.deliveries_draft'),
		ctx.t('delivery_orders.kpi.void')
	]);

	const summaryRows = $derived(
		report
			? [
					{
						key: 'delivery_orders',
						figures: [
							{
								label: ctx.t('delivery_orders.kpi.total'),
								value: String(report.summary.totalDeliveries)
							},
							{
								label: ctx.t('delivery_orders.kpi.sales_do'),
								value: String(report.summary.salesDeliveries)
							},
							{
								label: ctx.t('delivery_orders.kpi.purchase_grn'),
								value: String(report.summary.purchaseReceipts)
							},
							{
								label: ctx.t('reports.logistics.deliveries_issued'),
								value: String(report.summary.issuedDeliveries)
							},
							{
								label: ctx.t('reports.logistics.deliveries_draft'),
								value: String(report.summary.draftDeliveries)
							},
							{
								label: ctx.t('delivery_orders.kpi.void'),
								value: String(report.summary.voidDeliveries)
							}
						]
					}
				]
			: null
	);

	const dateKind: Kind = { kind: 'date', optional: true };

	const deliveryColumns = $derived<readonly Col<LogisticsDeliveryRow>[]>([
		{ field: 'reference', label: ctx.t('delivery_orders.col.do_no') },
		{ field: 'direction', label: ctx.t('models.orders.fields.direction'), cell: docDirCell },
		{ field: 'orderNumber', label: ctx.t('cover.column.order') },
		{ field: 'partyName', label: ctx.t('models.orders.fields.party') },
		{ field: 'productSummary', label: ctx.t('cover.column.product') },
		{
			field: 'totalQtyDisplay',
			label: ctx.t('cover.column.quantity'),
			align: 'end',
			cell: qtyCell
		},
		{ field: 'warehouseName', hide: 'narrow', label: ctx.t('models.orders.fields.warehouse') },
		{ field: 'issuedOn', label: ctx.t('models.transactions.fields.issued_on'), kind: dateKind },
		{
			field: 'arrivedOn',
			hide: 'narrow',
			label: ctx.t('models.order_groups.fields.arrived_on'),
			kind: dateKind
		},
		{ field: 'status', label: label(ctx, 'transactions', 'status'), cell: docStatusCell }
	]);

	const itemColumns = $derived([
		{ key: 'productName', label: ctx.t('cover.column.product'), cell: itemProductCell },
		{
			key: 'lotNumber',
			label: ctx.t('models.stock_snapshots.fields.lot_number'),
			cell: itemLotCell
		},
		{
			key: 'quantityDisplay',
			label: ctx.t('cover.column.quantity'),
			align: 'end' as const,
			cell: itemQtyCell
		}
	]);
</script>

{#snippet docDirCell({ row }: { row: LogisticsDeliveryRow })}
	<Badge variant="outline">
		{ctx.t(
			row.direction === 'sales'
				? 'delivery_orders.dir.sales_do'
				: 'delivery_orders.dir.purchase_grn'
		)}
	</Badge>
{/snippet}

{#snippet qtyCell({ row }: { row: LogisticsDeliveryRow })}
	{#if row.totalQtyDisplay !== null && row.totalQtyUnit !== null}
		<Quantity
			{ctx}
			value={row.totalQtyDisplay}
			unit={displayUnit(row.totalQtyUnit, ctx.locale) || row.totalQtyUnit}
		/>
	{:else if row.itemCount > 0}
		<span class="text-muted-foreground tabular-nums">
			{ctx.t('delivery_orders.items_count', { count: row.itemCount })}
		</span>
	{:else}
		<span class="text-muted-foreground">—</span>
	{/if}
{/snippet}

{#snippet docStatusCell({ row }: { row: LogisticsDeliveryRow })}
	<Badge
		variant={row.status === 'void' ? 'destructive' : row.status === 'draft' ? 'warning' : 'success'}
	>
		{ctx.t(`models.transactions.fields.status.${row.status}`)}
	</Badge>
{/snippet}

{#snippet itemProductCell({ row }: { row: DeliveryOrderItemRow })}{row.productName}{/snippet}
{#snippet itemLotCell({ row }: { row: DeliveryOrderItemRow })}{row.lotNumber ?? '—'}{/snippet}
{#snippet itemQtyCell({ row }: { row: DeliveryOrderItemRow })}
	<Quantity
		{ctx}
		value={row.quantityDisplay}
		unit={displayUnit(row.unit, ctx.locale) || row.unit}
	/>
{/snippet}

{#snippet rowDetail(row: LogisticsDeliveryRow)}
	<Stack gap="xs">
		<Inline
			align="center"
			justify="between"
			gap="sm"
			class="flex-wrap text-xs text-muted-foreground"
		>
			<Inline align="center" gap="md" class="flex-wrap">
				{#if row.warehouseName}
					<span
						>{ctx.t('models.orders.fields.warehouse')}:
						<span class="font-medium text-foreground">{row.warehouseName}</span></span
					>
				{/if}
				{#if row.arrivedOn}
					<span
						>{ctx.t('models.order_groups.fields.arrived_on')}:
						<span class="font-medium text-foreground tabular-nums"
							>{format({ kind: 'date' }, row.arrivedOn, { locale: ctx.locale })}</span
						></span
					>
				{/if}
			</Inline>
			{#if row.orderId}
				<Button variant="ghost" onclick={() => row.orderId && open_record('orders', row.orderId)}>
					<Icon name="lucide:external-link" class="size-3.5" />
					{ctx.t('delivery_orders.open_order', { number: row.orderNumber })}
				</Button>
			{/if}
		</Inline>
		{#if row.items.length > 0}
			<NestedTable columns={itemColumns} rows={row.items} />
		{/if}
	</Stack>
{/snippet}

{#snippet directionControl()}
	<Combobox
		id="do-dir"
		aria-label={ctx.t('models.orders.fields.direction')}
		class="w-auto"
		searchable={false}
		value={direction}
		options={(['all', 'sales', 'purchasing'] as const).map((v) => ({
			value: v,
			label:
				v === 'all'
					? ctx.t('reports.invoices.direction.all')
					: ctx.t(
							v === 'sales' ? 'delivery_orders.dir.sales_do' : 'delivery_orders.dir.purchase_grn'
						)
		}))}
		on_change={(next) => {
			if (next === 'all' || next === 'sales' || next === 'purchasing') direction = next;
		}}
	/>
{/snippet}

{#snippet docStatusControl()}
	<Combobox
		id="do-status"
		aria-label={label(ctx, 'transactions', 'status')}
		class="w-auto"
		searchable={false}
		value={docStatus}
		options={(['all', 'draft', 'issued', 'void'] as const).map((v) => ({
			value: v,
			label:
				v === 'all'
					? ctx.t('reports.invoices.filter.all')
					: ctx.t(`models.transactions.fields.status.${v}`)
		}))}
		on_change={(next) => {
			if (next === 'all' || next === 'draft' || next === 'issued' || next === 'void')
				docStatus = next;
		}}
	/>
{/snippet}

{#snippet periodControl()}
	<PeriodPicker
		{ctx}
		id="do-period"
		label={ctx.t('models.transactions.fields.issued_on')}
		{period}
		paginate={false}
		on_change={(next) => (period = next)}
	/>
{/snippet}

{#snippet scopeBar()}
	<ReportScope
		label={ctx.t('reports.scope.filters')}
		items={[
			{
				key: 'direction',
				label: ctx.t('models.orders.fields.direction'),
				active: direction !== 'all',
				snippet: directionControl
			},
			{
				key: 'status',
				label: label(ctx, 'transactions', 'status'),
				active: docStatus !== 'all',
				snippet: docStatusControl
			},
			{
				key: 'period',
				label: ctx.t('component.period'),
				active: period.step !== 'all',
				snippet: periodControl
			}
		]}
	/>
{/snippet}

{#snippet deliverySummary()}
	<ReportTotals rows={failure === null ? summaryRows : null} labels={summaryLabels} />
{/snippet}

<Bound size="fill" min_height="18rem">
	<Table
		{ctx}
		of={report?.deliveries ?? []}
		key="logistics_delivery_orders"
		columns={deliveryColumns}
		row_detail={rowDetail}
		has_row_detail={(row) => row.items.length > 0 || row.orderId !== null}
		collapsible_detail
		default_detail_collapsed
		on_open={(row) => open_record('transactions', row.$id)}
		toolbar={{
			title: ctx.t('app.delivery_orders.title'),
			trailing: scopeBar,
			description: ctx.t('app.delivery_orders.description'),
			new: false,
			export: true,
			actions: exportAction(
				ctx.t('reports.export_all'),
				'delivery-orders',
				day.today,
				deliveryColumns,
				report?.deliveries ?? null
			)
		}}
		summary={deliverySummary}
	>
		{#snippet empty()}
			<ListState {ctx} {failure} loading={!report} title={ctx.t('reports.logistics.empty')} />
		{/snippet}
	</Table>
</Bound>
