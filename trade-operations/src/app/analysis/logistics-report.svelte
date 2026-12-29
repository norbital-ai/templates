<script lang="ts">
	// Strictly price-free Logistics Operations & Deliveries report under Analysis.
	// Uses only `transactions.logistics` and `order_lines.logistics` so Logistics users never receive
	// commercial pricing, currencies, invoices, or margins.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Combobox,
		InputGroup,
		InputGroupLabel,
		Table,
		label,
		open_record,
		type Col,
		type Kind
	} from '@norbital-ai/ui';
	import { Bound, Stack } from '@norbital-ai/ui/layout';
	import { periodRange, type Period } from '../../service/period/+service.js';
	import {
		buildLogisticsReport,
		type LogisticsDeliveryRow,
		type LogisticsDirectionFilter,
		type LogisticsDocStatusFilter,
		type LogisticsFulfilmentRow
	} from '../../service/logistics_report/+service.js';
	import { displayUnit } from '../../service/quantities/+service.js';
	import ListState from '../../lib/ui/list-state.svelte';
	import PeriodPicker from '../../lib/ui/period-picker.svelte';
	import Quantity from '../../lib/ui/quantity.svelte';
	import ReportScope from '../../lib/ui/report-scope.svelte';
	import ReportTotals from '../../lib/ui/report-totals.svelte';
	import { exportAction } from '../../lib/xlsx.js';

	let { ctx }: { ctx: PageContext } = $props();
	const day = ctx.clock('day');

	type ViewMode = 'fulfilment' | 'deliveries';
	let view = $state<ViewMode>('fulfilment');
	let period = $state.raw<Period>({ step: 'month', on: null });
	let direction = $state<LogisticsDirectionFilter>('all');
	let docStatus = $state<LogisticsDocStatusFilter>('all');

	const range = $derived(periodRange(period, day.today));

	const deliveriesRead = $derived(
		ctx.query.transactions({
			name: 'logistics',
			where: {
				kind: { eq: 'delivery' },
				...(view === 'deliveries' && range
					? { issued_on: { gte: range.from, lt: range.until } }
					: {})
			},
			order_by: [{ issued_on: 'desc' }, { reference: 'desc' }],
			limit: 500
		})
	);

	const linesRead = $derived(
		ctx.query.order_lines({
			name: 'logistics',
			omit: ['product_code', 'remaining_quantity', 'line_closed'],
			where: {
				order: {
					is: {
						active: { eq: true },
						...(view === 'fulfilment' && range
							? { ordered_on: { gte: range.from, lt: range.until } }
							: {})
					}
				}
			},
			order_by: [{ created_at: 'desc' }],
			limit: 500
		})
	);

	const report = $derived(
		deliveriesRead.current && linesRead.current
			? buildLogisticsReport({
					transactions: deliveriesRead.current.rows,
					lines: linesRead.current.rows,
					today: day.today,
					direction,
					docStatus
				})
			: null
	);

	const failure = $derived((deliveriesRead.error ?? linesRead.error)?.message ?? null);

	const summaryLabels = $derived([
		ctx.t('reports.logistics.open_sales'),
		ctx.t('reports.logistics.open_purchases'),
		ctx.t('reports.logistics.reserved_lines'),
		ctx.t('reports.logistics.overdue_lines'),
		ctx.t('reports.logistics.deliveries_issued'),
		ctx.t('reports.logistics.deliveries_draft')
	]);

	const summaryRows = $derived(
		report
			? [
					{
						key: 'logistics',
						figures: [
							{
								label: ctx.t('reports.logistics.open_sales'),
								value: String(report.summary.openSalesLines)
							},
							{
								label: ctx.t('reports.logistics.open_purchases'),
								value: String(report.summary.openPurchaseLines)
							},
							{
								label: ctx.t('reports.logistics.reserved_lines'),
								value: String(report.summary.reservedLines)
							},
							{
								label: ctx.t('reports.logistics.overdue_lines'),
								value: String(report.summary.overdueLines)
							},
							{
								label: ctx.t('reports.logistics.deliveries_issued'),
								value: String(report.summary.issuedDeliveries)
							},
							{
								label: ctx.t('reports.logistics.deliveries_draft'),
								value: String(report.summary.draftDeliveries)
							}
						]
					}
				]
			: null
	);

	const dateKind: Kind = { kind: 'date', optional: true };
	const qtyKind: Kind = { kind: 'decimal', scale: 3, optional: true };
	const feeKind: Kind = { kind: 'decimal', scale: 2, optional: true };

	const fulfilmentColumns = $derived<readonly Col<LogisticsFulfilmentRow>[]>([
		{ field: 'orderNumber', label: ctx.t('cover.column.order') },
		{ field: 'direction', label: ctx.t('models.orders.fields.direction'), cell: fulfilDirCell },
		{ field: 'partyName', label: ctx.t('models.orders.fields.party') },
		{ field: 'partyOrderNo', hide: 'narrow', label: ctx.t('models.orders.fields.party_order_no') },
		{ field: 'commodity', hide: 'narrow', label: ctx.t('models.products.fields.category') },
		{ field: 'grade', label: ctx.t('reports.ledger.grade') },
		{ field: 'brand', hide: 'narrow', label: ctx.t('models.products.fields.brand') },
		{ field: 'packaging', label: ctx.t('models.order_lines.fields.packaging') },
		{
			field: 'quantityDisplay',
			label: ctx.t('cover.column.quantity'),
			kind: qtyKind,
			align: 'end',
			cell: qtyCell
		},
		{
			field: 'shippedDisplay',
			hide: 'narrow',
			label: ctx.t('component.order_fulfilled'),
			kind: qtyKind,
			align: 'end',
			cell: qtyCell
		},
		{
			field: 'openDisplay',
			label: ctx.t('models.order_lines.fields.open_qty'),
			kind: qtyKind,
			align: 'end',
			cell: qtyCell
		},
		{
			field: 'reservedDisplay',
			hide: 'narrow',
			label: ctx.t('models.order_lines.fields.reserved'),
			kind: qtyKind,
			align: 'end',
			cell: qtyCell
		},
		{ field: 'plannedDate', label: ctx.t('orders.groups.estimated_delivery_date'), kind: dateKind },
		{
			field: 'lastDeliveryOn',
			hide: 'narrow',
			label: ctx.t('reports.ledger.shipped_on'),
			kind: dateKind
		},
		{
			field: 'arrivedOn',
			hide: 'narrow',
			label: ctx.t('models.order_groups.fields.arrived_on'),
			kind: dateKind
		},
		{ field: 'warehouseName', hide: 'narrow', label: ctx.t('models.orders.fields.warehouse') },
		{
			field: 'logisticsFee',
			hide: 'narrow',
			label: ctx.t('models.orders.fields.logistics_fee'),
			kind: feeKind,
			align: 'end'
		},
		{
			field: 'otherFreight',
			hide: 'narrow',
			label: ctx.t('models.orders.fields.other_freight'),
			kind: feeKind,
			align: 'end'
		},
		{
			field: 'shippingMode',
			hide: 'narrow',
			label: ctx.t('reports.ledger.shipping_mode'),
			cell: shipModeCell
		},
		{
			field: 'purchaseOrderNo',
			hide: 'narrow',
			label: ctx.t('models.order_lines.fields.purchase_order_no')
		},
		{ field: 'salesPic', hide: 'narrow', label: ctx.t('models.orders.fields.owner') },
		{ field: 'logPic', hide: 'narrow', label: ctx.t('models.orders.fields.logistics_handler') },
		{ field: 'status', label: ctx.t('cover.answer.label'), cell: fulfilStatusCell }
	]);

	const deliveryColumns = $derived<readonly Col<LogisticsDeliveryRow>[]>([
		{ field: 'reference', label: label(ctx, 'transactions', 'reference') },
		{ field: 'direction', label: ctx.t('models.orders.fields.direction'), cell: docDirCell },
		{ field: 'orderNumber', label: ctx.t('cover.column.order') },
		{ field: 'partyName', label: ctx.t('models.orders.fields.party') },
		{ field: 'issuedOn', label: ctx.t('models.transactions.fields.issued_on'), kind: dateKind },
		{ field: 'status', label: label(ctx, 'transactions', 'status'), cell: docStatusCell }
	]);
</script>

{#snippet qtyCell({
	row,
	value
}: {
	row: LogisticsFulfilmentRow;
	value: string | null | undefined;
})}
	<Quantity {ctx} {value} unit={displayUnit(row.unit, ctx.locale) || row.unit} />
{/snippet}

{#snippet fulfilDirCell({ row }: { row: LogisticsFulfilmentRow })}
	<Badge variant="outline">
		{ctx.t(`models.orders.fields.direction.${row.direction}`)}
	</Badge>
{/snippet}

{#snippet docDirCell({ row }: { row: LogisticsDeliveryRow })}
	<Badge variant="outline">
		{ctx.t(`models.orders.fields.direction.${row.direction}`)}
	</Badge>
{/snippet}

{#snippet shipModeCell({ row }: { row: LogisticsFulfilmentRow })}
	{#if row.shippingMode.startsWith('foreign:')}
		{row.shippingMode.slice(8).toUpperCase()}
	{:else}
		{ctx.t(row.shippingMode === 'foreign' ? 'component.order_foreign' : 'component.order_domestic')}
	{/if}
{/snippet}

{#snippet fulfilStatusCell({ row }: { row: LogisticsFulfilmentRow })}
	<Badge
		variant={row.status === 'fulfilled'
			? 'success'
			: row.status === 'overdue'
				? 'destructive'
				: row.status === 'reserved'
					? 'info'
					: 'outline'}
	>
		{ctx.t(`reports.logistics.status.${row.status}`)}
	</Badge>
{/snippet}

{#snippet docStatusCell({ row }: { row: LogisticsDeliveryRow })}
	<Badge
		variant={row.status === 'void' ? 'destructive' : row.status === 'draft' ? 'warning' : 'success'}
	>
		{ctx.t(`models.transactions.fields.status.${row.status}`)}
	</Badge>
{/snippet}

<Stack size="fill" gap="sm">
	<ReportScope label={ctx.t('reports.scope.filters')} title={ctx.t('reports.logistics.title')}>
		<InputGroup label={ctx.t('reports.trade.view')} for="log-view">
			<Combobox
				id="log-view"
				searchable={false}
				value={view}
				options={[
					{ value: 'fulfilment', label: ctx.t('reports.logistics.view_fulfilment') },
					{ value: 'deliveries', label: ctx.t('reports.logistics.view_deliveries') }
				]}
				on_change={(next) => {
					if (next === 'fulfilment' || next === 'deliveries') view = next;
				}}
			/>
			<InputGroupLabel for="log-dir">{ctx.t('models.orders.fields.direction')}</InputGroupLabel>
			<Combobox
				id="log-dir"
				searchable={false}
				value={direction}
				options={(['all', 'sales', 'purchasing'] as const).map((v) => ({
					value: v,
					label: ctx.t(`reports.invoices.direction.${v}`)
				}))}
				on_change={(next) => {
					if (next === 'all' || next === 'sales' || next === 'purchasing') direction = next;
				}}
			/>
			{#if view === 'deliveries'}
				<InputGroupLabel for="log-doc-status"
					>{label(ctx, 'transactions', 'status')}</InputGroupLabel
				>
				<Combobox
					id="log-doc-status"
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
			{/if}
		</InputGroup>
		<PeriodPicker
			{ctx}
			id="log-period"
			label={ctx.t(
				view === 'deliveries'
					? 'models.transactions.fields.issued_on'
					: 'models.orders.fields.ordered_on'
			)}
			{period}
			paginate={false}
			on_change={(next) => (period = next)}
		/>
	</ReportScope>

	<ReportTotals rows={failure === null ? summaryRows : null} labels={summaryLabels} />

	<Bound size="fill" min_height="18rem">
		{#if view === 'fulfilment'}
			<Table
				{ctx}
				of={report?.fulfilment ?? []}
				key="logistics_fulfilment_report"
				columns={fulfilmentColumns}
				on_open={(row) => open_record('orders', row.orderId)}
				toolbar={{
					title: false,
					description: ctx.t('reports.logistics.description'),
					new: false,
					export: true,
					actions: exportAction(
						ctx.t('reports.export_all'),
						'logistics-fulfilment',
						day.today,
						fulfilmentColumns,
						report?.fulfilment ?? null
					)
				}}
			>
				{#snippet empty()}
					<ListState {ctx} {failure} loading={!report} title={ctx.t('reports.logistics.empty')} />
				{/snippet}
			</Table>
		{:else}
			<Table
				{ctx}
				of={report?.deliveries ?? []}
				key="logistics_deliveries_report"
				columns={deliveryColumns}
				on_open={(row) => {
					if (row.orderId) open_record('orders', row.orderId);
				}}
				toolbar={{
					title: false,
					description: ctx.t('reports.logistics.description'),
					new: false,
					export: true,
					actions: exportAction(
						ctx.t('reports.export_all'),
						'logistics-deliveries',
						day.today,
						deliveryColumns,
						report?.deliveries ?? null
					)
				}}
			>
				{#snippet empty()}
					<ListState
						{ctx}
						{failure}
						loading={!report}
						title={ctx.t('reports.logistics.empty_deliveries')}
					/>
				{/snippet}
			</Table>
		{/if}
	</Bound>
</Stack>
