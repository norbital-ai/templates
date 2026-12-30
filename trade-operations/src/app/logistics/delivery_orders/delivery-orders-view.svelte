<script lang="ts">
	// Strictly price-free Logistics Delivery Orders (`1 row = 1 actual DO/GRN`) view.
	// Uses `transactions.logistics` only (DB policy enforces `kind = 'delivery'` and SQL sync writes null prices).
	// Click any row to open `transactions/+representation.svelte`; expand inline for items/lots/warehouse/POD + 1-click Order link.
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Combobox,
		NestedTable,
		Table,
		label,
		type Col,
		type Kind,
		type NestedTableColumn
	} from '@norbital-ai/ui';
	import { Bound } from '@norbital-ai/ui/layout';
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

	let { ctx }: { ctx: AppPageContext<'logistics/delivery_orders', 'delivery_orders'> } = $props();
	const day = ctx.clock('day');
	let period = $state.raw<Period>({ step: 'all', on: null });
	let direction = $state<LogisticsDirectionFilter>('all');
	let docStatus = $state<LogisticsDocStatusFilter>('all');

	const range = $derived(periodRange(period, day.today));
	const scopeMode = $derived(
		ctx.match({
			all: [
				'admin',
				'manager',
				'finance',
				'sales_all_orders',
				'procurement_all_orders',
				'logistics'
			],
			sales: ['sales'],
			purchasing: ['procurement']
		})
	);

	const deliveriesRead = $derived.by(() => {
		const baseWhere = {
			kind: { eq: 'delivery' as const },
			...(docStatus !== 'all' ? { status: { eq: docStatus } } : {}),
			...(range ? { issued_on: { gte: range.from, lt: range.until } } : {})
		};
		if (scopeMode.kind === 'all') {
			return scopeMode.ctx.query.transactions({
				name: 'logistics',
				where: {
					...baseWhere,
					...(direction !== 'all' ? { order: { is: { direction: { eq: direction } } } } : {})
				},
				order_by: [{ issued_on: 'desc' }, { reference: 'desc' }],
				limit: 500
			});
		}
		if (scopeMode.kind === 'sales') {
			if (direction === 'purchasing') return null;
			return scopeMode.ctx.query.transactions({
				name: 'logistics',
				where: baseWhere,
				order_by: [{ issued_on: 'desc' }, { reference: 'desc' }],
				limit: 500
			});
		}
		if (direction === 'sales') return null;
		return scopeMode.ctx.query.transactions({
			name: 'logistics',
			where: baseWhere,
			order_by: [{ issued_on: 'desc' }, { reference: 'desc' }],
			limit: 500
		});
	});

	const report = $derived(
		deliveriesRead === null
			? buildDeliveryOrdersReport({ transactions: [], direction, docStatus })
			: deliveriesRead.current
				? buildDeliveryOrdersReport({
						transactions: deliveriesRead.current.rows,
						direction,
						docStatus
					})
				: null
	);

	const failure = $derived(deliveriesRead?.error?.message ?? null);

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
		{ field: 'orderNumber', label: ctx.t('cover.column.order'), cell: orderCell },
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

	const itemColumns = $derived<readonly NestedTableColumn<DeliveryOrderItemRow>[]>([
		{ key: 'productName', label: ctx.t('cover.column.product'), width: 240, cell: itemProductCell },
		{
			key: 'lotNumber',
			label: ctx.t('models.stock_snapshots.fields.lot_number'),
			width: 180,
			cell: itemLotCell
		},
		{
			key: 'quantityDisplay',
			label: ctx.t('cover.column.quantity'),
			width: 112,
			align: 'end',
			cell: itemQtyCell
		}
	]);
</script>

{#snippet orderCell({ row }: { row: LogisticsDeliveryRow })}
	{#if row.orderId && row.orderNumber}
		<button
			type="button"
			class="underline decoration-dotted underline-offset-2 hover:text-brand"
			onclick={(event) => {
				event.stopPropagation();
				if (row.orderId) ctx.open('orders', row.orderId);
			}}
		>
			{row.orderNumber}
		</button>
	{:else}
		{row.orderNumber ?? '—'}
	{/if}
{/snippet}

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
	<NestedTable columns={itemColumns} rows={row.items} />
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
		has_row_detail={(row) => row.items.length > 0}
		collapsible_detail
		default_detail_collapsed
		on_open={(row) => ctx.open('transactions', row.$id)}
		toolbar={{
			title: false,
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
