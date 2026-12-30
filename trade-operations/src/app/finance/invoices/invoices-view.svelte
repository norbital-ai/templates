<script lang="ts">
	// Finance Invoices (`1 row = 1 actual Kingdee invoice`):
	// - Crisp default 14-column invoice & settlement table.
	// - Click any row -> opens `transactions/+representation.svelte` Invoice Detail Sheet (items, receipts,
	//   linked PO, duty/tax-paid date, freight, discount, financing interest, commission, gross profit + Order link).
	// - Inline expand (`row_detail`) reveals billed items, receipts, and policy-gated EPG cost/margin summary.
	// - Full Excel export includes policy-gated EPG cost/PO/duty/margin columns for Finance/Managers/Admin only.
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Combobox,
		NestedTable,
		Table,
		format,
		label,
		open_record,
		sum_money,
		type Col,
		type Kind,
		type NestedTableColumn
	} from '@norbital-ai/ui';
	import { Bound, Inline, Stack } from '@norbital-ai/ui/layout';
	import { periodRange, type Period } from '../../../service/period/+service.js';
	import {
		buildInvoiceReport,
		type InvoiceDirectionFilter,
		type InvoiceItemRow,
		type InvoiceReceiptRow,
		type InvoiceReportRow,
		type InvoiceStatusFilter
	} from '../../../service/invoice_report/+service.js';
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
	let direction = $state<InvoiceDirectionFilter>('all');
	let status = $state<InvoiceStatusFilter>('all');

	const range = $derived(periodRange(period, day.today));
	const untilInclusive = $derived(range ? PlainDate.addDays(range.until, -1) : null);

	// Policy-driven gate: only Finance, Managers, and Admin hold `trade_lines` + `source_lot_costs`.
	// Procurement holds neither `source_lot_costs` nor `orders.ledger`, so zero commercial cost/margin enrichment is queried or exported for Procurement.
	const canEnrichMargin = $derived(
		Boolean(ctx.catalog?.trade_lines && ctx.catalog?.source_lot_costs)
	);

	// ── Core invoice & payment reads (parallel, bounded) ──
	const invoicesRead = $derived(
		ctx.query.transactions({
			name: 'default',
			omit: ['source', 'erp_id', 'employee'],
			where: {
				kind: { eq: 'invoice' },
				...(direction !== 'all' ? { order: { is: { direction: { eq: direction } } } } : {}),
				...(status === 'void' ? { status: { eq: 'void' } } : {}),
				...(range ? { issued_on: { gte: range.from, lt: range.until } } : {})
			},
			order_by: [{ issued_on: 'desc' }, { reference: 'desc' }],
			limit: 500
		})
	);
	const paymentsRead = $derived(
		ctx.catalog?.source_payments
			? ctx.query.source_payments({
					name: 'row',
					omit: ['external_code', 'offset_against', 'allocations', 'source', 'order'],
					where: { active: { eq: true }, invoice: { is_null: false } },
					order_by: [{ settled_on: 'desc' }],
					limit: 500
				})
			: null
	);

	// ── Policy-gated EPG contract/cost/PO/duty/commission reads (parallel, zero waterfall) ──
	const ordersEnrichRead = $derived(
		canEnrichMargin
			? ctx.query.orders({
					name: 'ledger',
					as_of: 'approved',
					omit: ['direction', 'linked', 'voided'],
					where: { direction: { eq: 'sales' }, linked: { eq: true }, voided: { eq: false } },
					order_by: [{ ordered_on: 'desc' }, { number: 'desc' }],
					limit: 500
				})
			: null
	);
	const costsRead = $derived(
		canEnrichMargin
			? ctx.query.trade_lines({
					name: 'ledger_costs',
					omit: ['direction', 'kind'],
					where: { direction: { eq: 'sales' }, kind: { eq: 'delivery' } },
					limit: 500
				})
			: null
	);
	const dutyRead = $derived(
		canEnrichMargin && ctx.catalog?.source_purchase_orders
			? ctx.query.source_purchase_orders({ name: 'row', limit: 200 })
			: null
	);
	const settingsRead = $derived(
		canEnrichMargin && ctx.catalog?.commercial_settings
			? ctx.query.commercial_settings({
					name: 'default',
					omit: [
						'code',
						'floor_rule',
						'stock_fresh_minutes',
						'validity_months',
						'remind_days',
						'delivery_order_days',
						'unfulfilled_so_days',
						'unfulfilled_po_days',
						'reservation_release_days',
						'prepayment_days',
						'old_stock_days',
						'overdue_days',
						'product_hidden_when',
						'product_new_when'
					],
					where: { code: { eq: 'default' } },
					limit: 1
				})
			: null
	);
	const commissionRead = $derived(
		canEnrichMargin && ctx.catalog?.commission_lines
			? ctx.query.commission_lines({
					name: 'row',
					omit: [
						'statement',
						'period',
						'subject',
						'reason',
						'reference',
						'invoiced_on',
						'product',
						'quantity',
						'unit',
						'floor_net',
						'spread',
						'basis_unit',
						'receipt',
						'due_on',
						'received_on',
						'days_to_pay',
						'received',
						'paid_before'
					],
					where: {
						order: { is_null: false },
						status: { in: ['earned', 'adjustment'] }
					},
					limit: 500
				})
			: null
	);

	const enrichmentBundle = $derived.by(() => {
		if (!canEnrichMargin || !ordersEnrichRead?.current) return null;
		const duties = (dutyRead?.current?.rows ?? []).flatMap((p) =>
			p.entries.map((e) => ({
				poNumber: e.order_number,
				duty: e.duty ?? null,
				importVat: e.vat_amount ?? null,
				taxPaidOn: e.tax_paid_on ?? null
			}))
		);
		return {
			orders: ordersEnrichRead.current.rows.map((o) => ({
				id: o.id,
				number: o.number,
				party_order_no: o.party_order_no,
				logistics_fee: o.logistics_fee,
				other_freight: o.other_freight,
				acceptance_discount_fee: o.acceptance_discount_fee,
				trade: o.trade,
				party: o.party,
				payment_terms: o.payment_terms,
				logistics_handler: o.logistics_handler,
				lines: o.lines.flatMap((l) =>
					l.product
						? [
								{
									id: l.id,
									product: l.product.id,
									group: l.group,
									purchase_order_no: l.purchase_order_no,
									purchase_order: l.purchase_order,
									purchase_order_line: l.purchase_order_line,
									purchase_links: l.purchase_links
								}
							]
						: []
				),
				transactions: o.transactions
			})),
			costLines: (costsRead?.current?.rows ?? []).map((row) => ({
				order_line: row.order_line,
				order: row.order?.id ?? null,
				quantity: row.quantity,
				unit: row.unit,
				cost_currency: row.cost_currency,
				cost: row.cost,
				margin: row.margin
			})),
			purchaseDuties: duties,
			commissionLines: commissionRead?.current?.rows ?? [],
			financingInterestRatePct:
				settingsRead?.current?.rows[0]?.financing_interest_rate_pct ?? '12.00'
		};
	});

	const report = $derived(
		invoicesRead.current && (!paymentsRead || paymentsRead.current)
			? buildInvoiceReport({
					transactions: invoicesRead.current.rows.map((tx) => ({
						id: tx.id,
						kind: tx.kind,
						reference: tx.reference,
						status: tx.status,
						issued_on: tx.issued_on,
						due_on: tx.due_on,
						currency: tx.currency,
						total: tx.total,
						items: tx.items,
						order: tx.order
							? {
									id: tx.order.id,
									number: tx.order.number,
									direction: tx.order.direction,
									party_name: tx.order.party_name,
									owner_name: tx.order.owner_name,
									currency: tx.order.currency,
									groups: tx.order.groups
								}
							: null
					})),
					payments: paymentsRead?.current?.rows ?? [],
					today: day.today,
					direction,
					status,
					enrichment: enrichmentBundle
				})
			: null
	);

	const failure = $derived((invoicesRead.error ?? paymentsRead?.error)?.message ?? null);

	const fmtMoney = (value: string | null, currency: string) =>
		value === null
			? '—'
			: format({ kind: 'money', currency }, value, { locale: ctx.locale, currency });

	const totalLabels = $derived([
		ctx.t('reports.invoices.total_invoiced'),
		ctx.t('reports.invoices.total_settled'),
		ctx.t('reports.invoices.total_open'),
		ctx.t('reports.invoices.total_overdue')
	]);
	const totals = $derived(
		report
			? report.totals.map((t) => ({
					key: t.currency,
					figures: [
						{
							label: ctx.t('reports.invoices.total_invoiced'),
							value: `${fmtMoney(t.invoicedTotal, t.currency)} (${t.invoiceCount})`
						},
						{
							label: ctx.t('reports.invoices.total_settled'),
							value: fmtMoney(t.settledTotal, t.currency)
						},
						{
							label: ctx.t('reports.invoices.total_open'),
							value: fmtMoney(t.openTotal, t.currency)
						},
						{
							label: ctx.t('reports.invoices.total_overdue'),
							value:
								t.overdueCount > 0
									? `${fmtMoney(t.overdueTotal, t.currency)} (${t.overdueCount})`
									: fmtMoney(t.overdueTotal, t.currency)
						}
					]
				}))
			: null
	);

	const moneyKind: Kind = { kind: 'money', currency: 'currency', optional: true };
	const costMoneyKind: Kind = { kind: 'money', currency: 'costCurrency', optional: true };
	const commMoneyKind: Kind = { kind: 'money', currency: 'commissionCurrency', optional: true };
	const decKind: Kind = { kind: 'decimal', scale: 2, optional: true };
	const dateKind: Kind = { kind: 'date', optional: true };

	// Crisp default 14 columns visible on root Invoices table
	const invoiceColumns = $derived<readonly Col<InvoiceReportRow>[]>([
		{ field: 'reference', label: label(ctx, 'transactions', 'reference') },
		{ field: 'direction', label: ctx.t('models.orders.fields.direction'), cell: directionCell },
		{ field: 'orderNumber', label: ctx.t('cover.column.order'), cell: orderCell },
		{ field: 'partyName', label: ctx.t('models.orders.fields.party') },
		{ field: 'ownerName', hide: 'narrow', label: ctx.t('models.orders.fields.owner') },
		{ field: 'issuedOn', label: ctx.t('models.transactions.fields.issued_on'), kind: dateKind },
		{ field: 'dueOn', label: ctx.t('models.transactions.fields.due_on'), kind: dateKind },
		{ field: 'invoiceStatus', label: label(ctx, 'transactions', 'status'), cell: statusCell },
		{ field: 'total', label: label(ctx, 'transactions', 'total'), kind: moneyKind, align: 'end' },
		{
			field: 'settled',
			hide: 'narrow',
			label: ctx.t('reports.invoices.settled'),
			kind: moneyKind,
			align: 'end'
		},
		{ field: 'open', label: ctx.t('reports.invoices.open'), kind: moneyKind, align: 'end' },
		{
			field: 'paidOn',
			hide: 'narrow',
			label: ctx.t('reports.invoices.paid_on'),
			kind: dateKind
		},
		{
			field: 'collectionDays',
			hide: 'narrow',
			label: ctx.t('reports.invoices.collection_days'),
			kind: { kind: 'int', optional: true },
			align: 'end'
		},
		{
			field: 'daysOverdue',
			hide: 'narrow',
			label: ctx.t('reports.aging.oldest_overdue'),
			kind: { kind: 'int', optional: true },
			align: 'end'
		}
	]);

	// Policy-gated full Excel export columns (extra EPG PO/duty/freight/interest/commission/margin only for Finance/Managers/Admin)
	const exportColumns = $derived<readonly Col<InvoiceReportRow>[]>([
		...invoiceColumns,
		{ field: 'productSummary', label: ctx.t('cover.column.product') },
		...(canEnrichMargin
			? ([
					{ field: 'poNo', label: ctx.t('models.order_lines.fields.purchase_order_no') },
					{ field: 'poDate', label: ctx.t('orders.po_link.date'), kind: dateKind },
					{ field: 'supplier', label: ctx.t('reports.trade.party.purchasing') },
					{ field: 'taxPaidDate', label: ctx.t('reports.ledger.tax_paid_date'), kind: dateKind },
					{ field: 'customsDuty', label: ctx.t('reports.trade.duty'), kind: decKind, align: 'end' },
					{
						field: 'inputVat',
						label: ctx.t('reports.trade.import_vat'),
						kind: decKind,
						align: 'end'
					},
					{
						field: 'logisticsFee',
						label: ctx.t('models.orders.fields.logistics_fee'),
						kind: decKind,
						align: 'end'
					},
					{
						field: 'otherFreight',
						label: ctx.t('models.orders.fields.other_freight'),
						kind: decKind,
						align: 'end'
					},
					{
						field: 'acceptanceDiscountFee',
						label: ctx.t('models.orders.fields.acceptance_discount_fee'),
						kind: decKind,
						align: 'end'
					},
					{
						field: 'financingInterest',
						label: ctx.t('reports.ledger.financing_interest'),
						kind: moneyKind,
						align: 'end'
					},
					{
						field: 'landedCost',
						label: ctx.t('reports.ledger.landed_unit_cost'),
						kind: costMoneyKind,
						align: 'end'
					},
					{
						field: 'grossProfit',
						label: ctx.t('reports.ledger.gross_profit'),
						kind: costMoneyKind,
						align: 'end'
					},
					{
						field: 'commission',
						label: ctx.t('component.commission'),
						kind: commMoneyKind,
						align: 'end'
					}
				] satisfies readonly Col<InvoiceReportRow>[])
			: [])
	]);

	const itemCols = $derived<readonly NestedTableColumn<InvoiceItemRow>[]>([
		{ key: 'productName', label: ctx.t('cover.column.product'), width: 220, cell: itemProductCell },
		{
			key: 'delivery',
			label: ctx.t('delivery_orders.col.do_no'),
			width: 196,
			cell: itemDeliveryCell
		},
		{
			key: 'lotNumber',
			label: ctx.t('models.stock_snapshots.fields.lot_number'),
			width: 172,
			cell: itemLotCell
		},
		{
			key: 'quantityDisplay',
			label: ctx.t('cover.column.quantity'),
			width: 108,
			align: 'end',
			cell: itemQtyCell
		},
		{
			key: 'netAmount',
			label: ctx.t('models.order_lines.fields.net'),
			width: 120,
			align: 'end',
			cell: itemNetCell
		}
	]);

	const receiptCols = $derived<readonly NestedTableColumn<InvoiceReceiptRow>[]>([
		{
			key: 'reference',
			label: ctx.t('component.order_ledger_document'),
			width: 196,
			cell: receiptRefCell
		},
		{
			key: 'kind',
			label: ctx.t('component.order_ledger_type'),
			width: 120,
			cell: receiptKindCell
		},
		{ key: 'date', label: ctx.t('reports.invoices.paid_on'), width: 112, cell: receiptDateCell },
		{
			key: 'amount',
			label: ctx.t('reports.invoices.settled'),
			width: 132,
			align: 'end',
			cell: receiptAmountCell
		}
	]);

	const hasEnrichment = (e: InvoiceReportRow['enrichment']): boolean =>
		Boolean(
			e &&
			(e.poNo ||
				e.customsDuty ||
				e.taxPaidDate ||
				e.logisticsFee ||
				e.otherFreight ||
				e.acceptanceDiscountFee ||
				e.financingInterest ||
				e.commission ||
				e.grossProfit)
		);
</script>

{#snippet orderCell({ row }: { row: InvoiceReportRow })}
	{#if row.orderId && row.orderNumber}
		<button
			type="button"
			class="underline decoration-dotted underline-offset-2 hover:text-brand"
			onclick={(event) => {
				event.stopPropagation();
				if (row.orderId) open_record('orders', row.orderId);
			}}
		>
			{row.orderNumber}
		</button>
	{:else}
		{row.orderNumber ?? '—'}
	{/if}
{/snippet}

{#snippet directionCell({ row }: { row: InvoiceReportRow })}
	<Badge variant="outline">
		{ctx.t(`models.orders.fields.direction.${row.direction}`)}
	</Badge>
{/snippet}

{#snippet statusCell({ row }: { row: InvoiceReportRow })}
	<Badge
		variant={row.invoiceStatus === 'settled'
			? 'success'
			: row.invoiceStatus === 'overdue' || row.invoiceStatus === 'void'
				? 'destructive'
				: row.invoiceStatus === 'draft'
					? 'warning'
					: 'outline'}
	>
		{ctx.t(`reports.invoices.status.${row.invoiceStatus}`)}
	</Badge>
{/snippet}

{#snippet itemProductCell({ row }: { row: InvoiceItemRow })}{row.productName}{/snippet}
{#snippet itemDeliveryCell({ row }: { row: InvoiceItemRow })}{row.delivery ?? '—'}{/snippet}
{#snippet itemLotCell({ row }: { row: InvoiceItemRow })}{row.lotNumber ?? '—'}{/snippet}
{#snippet itemQtyCell({ row }: { row: InvoiceItemRow })}
	<Quantity
		{ctx}
		value={row.quantityDisplay}
		unit={displayUnit(row.unit, ctx.locale) || row.unit}
	/>
{/snippet}
{#snippet itemNetCell({ row }: { row: InvoiceItemRow })}
	{row.netAmount == null
		? '—'
		: format({ kind: 'decimal', scale: 2 }, row.netAmount, { locale: ctx.locale })}
{/snippet}

{#snippet receiptRefCell({ row }: { row: InvoiceReceiptRow })}{row.reference}{/snippet}
{#snippet receiptKindCell({ row }: { row: InvoiceReceiptRow })}
	<Badge variant="outline">{ctx.t(`component.order_ledger_kind_${row.kind}`)}</Badge>
{/snippet}
{#snippet receiptDateCell({ row }: { row: InvoiceReceiptRow })}
	{format({ kind: 'date' }, row.date, { locale: ctx.locale })}
{/snippet}
{#snippet receiptAmountCell({ row }: { row: InvoiceReceiptRow })}
	{fmtMoney(row.amount, row.currency)}
{/snippet}

{#snippet rowDetail(row: InvoiceReportRow)}
	{@const e = row.enrichment}
	<Stack gap="none">
		{#if hasEnrichment(e)}
			<div style="padding-left:16px">
				<div
					class="border-b border-l border-border bg-[color-mix(in_oklab,var(--color-background)_48%,var(--color-card))] px-3 py-1.5 text-xs text-muted-foreground"
				>
					<Inline align="center" gap="md" class="flex-wrap">
						{#if e?.poNo}
							<span
								>{ctx.t('models.order_lines.fields.purchase_order_no')}:
								<span class="font-medium text-foreground">{e.poNo}</span></span
							>
						{/if}
						{#if e?.customsDuty}
							<span
								>{ctx.t('reports.trade.duty')}:
								<span class="font-medium text-foreground tabular-nums">{e.customsDuty}</span></span
							>
						{/if}
						{#if e?.taxPaidDate}
							<span
								>{ctx.t('reports.ledger.tax_paid_date')}:
								<span class="font-medium text-foreground tabular-nums"
									>{format({ kind: 'date' }, e.taxPaidDate, { locale: ctx.locale })}</span
								></span
							>
						{/if}
						{#if e?.logisticsFee}
							<span
								>{ctx.t('models.orders.fields.logistics_fee')}:
								<span class="font-medium text-foreground tabular-nums">{e.logisticsFee}</span></span
							>
						{/if}
						{#if e?.otherFreight}
							<span
								>{ctx.t('models.orders.fields.other_freight')}:
								<span class="font-medium text-foreground tabular-nums">{e.otherFreight}</span></span
							>
						{/if}
						{#if e?.acceptanceDiscountFee}
							<span
								>{ctx.t('models.orders.fields.acceptance_discount_fee')}:
								<span class="font-medium text-foreground tabular-nums"
									>{e.acceptanceDiscountFee}</span
								></span
							>
						{/if}
						{#if e?.financingInterest}
							<span
								>{ctx.t('reports.ledger.financing_interest')}:
								<span class="font-medium text-foreground tabular-nums"
									>{fmtMoney(e.financingInterest, row.currency)}</span
								></span
							>
						{/if}
						{#if e?.commission}
							<span
								>{ctx.t('component.commission')}:
								<span class="font-medium text-foreground tabular-nums"
									>{fmtMoney(e.commission, e.commissionCurrency ?? row.currency)}</span
								></span
							>
						{/if}
						{#if e?.grossProfit}
							<span
								>{ctx.t('reports.ledger.gross_profit')}:
								<span class="font-medium text-foreground tabular-nums"
									>{fmtMoney(e.grossProfit, e.costCurrency ?? row.currency)}</span
								></span
							>
						{/if}
					</Inline>
				</div>
			</div>
		{/if}
		{#if row.items.length > 0}
			<NestedTable columns={itemCols} rows={row.items} />
		{/if}
		{#if row.payments.length > 0}
			<NestedTable columns={receiptCols} rows={row.payments} />
		{/if}
	</Stack>
{/snippet}

{#snippet directionControl()}
	<Combobox
		id="inv-dir"
		aria-label={ctx.t('models.orders.fields.direction')}
		class="w-auto"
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
{/snippet}

{#snippet statusControl()}
	<Combobox
		id="inv-status"
		aria-label={label(ctx, 'transactions', 'status')}
		class="w-auto"
		searchable={false}
		value={status}
		options={(['all', 'open', 'overdue', 'settled', 'void'] as const).map((v) => ({
			value: v,
			label: ctx.t(`reports.invoices.filter.${v}`)
		}))}
		on_change={(next) => {
			if (
				next === 'all' ||
				next === 'open' ||
				next === 'overdue' ||
				next === 'settled' ||
				next === 'void'
			) {
				status = next;
			}
		}}
	/>
{/snippet}

{#snippet periodControl()}
	<PeriodPicker
		{ctx}
		id="fin-invoices-period"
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
				active: status !== 'all',
				snippet: statusControl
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

{#snippet invoicesSummary()}
	<ReportTotals rows={failure === null ? totals : null} labels={totalLabels} />
{/snippet}

<Bound size="fill" min_height="18rem">
	<Table
		{ctx}
		of={report?.rows ?? []}
		key="finance_invoices"
		columns={invoiceColumns}
		row_detail={rowDetail}
		has_row_detail={(row) =>
			row.items.length > 0 || row.payments.length > 0 || hasEnrichment(row.enrichment)}
		collapsible_detail
		default_detail_collapsed
		selection_matrix_aggregation={{
			total: sum_money(label(ctx, 'transactions', 'total')),
			settled: sum_money(ctx.t('reports.invoices.settled')),
			open: sum_money(ctx.t('reports.invoices.open'))
		}}
		on_open={(row) => open_record('transactions', row.$id)}
		toolbar={{
			title: false,
			trailing: scopeBar,
			description: ctx.t('reports.invoices.description'),
			new: false,
			export: true,
			actions: exportAction(
				ctx.t(canEnrichMargin ? 'reports.ledger.export_full' : 'reports.export_all'),
				'invoices',
				untilInclusive ?? day.today,
				exportColumns,
				report?.rows ?? null
			)
		}}
		summary={invoicesSummary}
	>
		{#snippet empty()}
			<ListState {ctx} {failure} loading={!report} title={ctx.t('reports.invoices.empty')} />
		{/snippet}
	</Table>
</Bound>
