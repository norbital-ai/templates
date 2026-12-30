<script lang="ts">
	// Finance Invoices (`1 row = 1 actual Kingdee invoice`):
	// - Crisp default 14-column invoice & settlement table backed by 2 lean parallel queries
	//   (`transactions.invoice_list` + `source_payments.row`) for instant initial paint.
	// - Click any row -> opens `transactions/+representation.svelte` Invoice Detail Sheet.
	// - Inline expand (`row_detail`) renders `<InvoiceRowDetail>` which lazily fetches policy-gated EPG
	//   cost/margin enrichment for ONLY that expanded order.
	// - Full Excel export fetches policy-gated EPG enrichment on-demand when clicked.
	import { PlainDate, type Id } from '@norbital-ai/fuselage';
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { Effect } from 'effect';
	import {
		Badge,
		Combobox,
		Table,
		format,
		label,
		sum_money,
		type Col,
		type Kind
	} from '@norbital-ai/ui';
	import { Bound } from '@norbital-ai/ui/layout';
	import { periodRange, type Period } from '../../../service/period/+service.js';
	import {
		buildInvoiceReport,
		type InvoiceDirectionFilter,
		type InvoiceEnrichmentBundle,
		type InvoiceReportRow,
		type InvoiceStatusFilter
	} from '../../../service/invoice_report/+service.js';
	import ListState from '../../../lib/ui/list-state.svelte';
	import PeriodPicker from '../../../lib/ui/period-picker.svelte';
	import ReportScope from '../../../lib/ui/report-scope.svelte';
	import ReportTotals from '../../../lib/ui/report-totals.svelte';
	import { downloadXlsx } from '../../../lib/xlsx.js';
	import InvoiceRowDetail from './invoice-row-detail.svelte';

	let { ctx }: { ctx: AppPageContext<'finance/invoices', 'invoices'> } = $props();
	const day = ctx.clock('day');
	let period = $state.raw<Period>({ step: 'all', on: null });
	let direction = $state<InvoiceDirectionFilter>('all');
	let status = $state<InvoiceStatusFilter>('all');

	const range = $derived(periodRange(period, day.today));
	const untilInclusive = $derived(range ? PlainDate.addDays(range.until, -1) : null);

	// Policy-driven gate: only Finance, Managers, and Admin hold `trade_lines` + `source_lot_costs` + `orders.ledger`.
	// Procurement holds neither `source_lot_costs` nor `orders.ledger`, so zero commercial cost/margin enrichment is queried or exported for Procurement.
	const enrichCtx = $derived(ctx.for('manager', 'finance'));
	const canEnrichMargin = $derived(enrichCtx !== null);
	const scopeMode = $derived(
		ctx.match({
			all: ['admin', 'manager', 'finance', 'sales_all_orders', 'procurement_all_orders'],
			purchasing: ['procurement']
		})
	);

	// ── Lean initial page load: 2 parallel queries only (no 4-level ledger joins on open) ──
	const invoicesRead = $derived.by(() => {
		const baseWhere = {
			kind: { eq: 'invoice' as const },
			...(status === 'void' ? { status: { eq: 'void' as const } } : {}),
			...(range ? { issued_on: { gte: range.from, lt: range.until } } : {})
		};
		if (scopeMode.kind === 'all') {
			return scopeMode.ctx.query.transactions({
				name: 'invoice_list',
				where: {
					...baseWhere,
					...(direction !== 'all' ? { order: { is: { direction: { eq: direction } } } } : {})
				},
				order_by: [{ issued_on: 'desc' }, { reference: 'desc' }],
				limit: 500
			});
		}
		if (direction === 'sales') return null;
		return scopeMode.ctx.query.transactions({
			name: 'invoice_list',
			where: baseWhere,
			order_by: [{ issued_on: 'desc' }, { reference: 'desc' }],
			limit: 500
		});
	});
	const paymentsRead = $derived(
		ctx.query.source_payments({
			name: 'row',
			omit: ['external_code', 'offset_against', 'allocations', 'source', 'order'],
			where: { active: { eq: true }, invoice: { is_null: false } },
			order_by: [{ settled_on: 'desc' }],
			limit: 500
		})
	);

	const invoiceInputs = $derived(
		invoicesRead === null
			? []
			: (invoicesRead.current?.rows.map((tx) => ({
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
								currency: tx.order.currency
							}
						: null
				})) ?? null)
	);

	const report = $derived(
		invoiceInputs !== null && paymentsRead.current
			? buildInvoiceReport({
					transactions: invoiceInputs,
					payments: paymentsRead.current.rows,
					today: day.today,
					direction,
					status,
					enrichment: null
				})
			: null
	);

	const failure = $derived((invoicesRead?.error ?? paymentsRead.error)?.message ?? null);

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

	// On-demand full ledger enrichment export (zero DB cost unless Export is clicked).
	const exportInvoices = (): Effect.Effect<void, Error> =>
		Effect.gen(function* () {
			if (!report || !invoiceInputs) return;
			if (enrichCtx === null) {
				downloadXlsx('invoices', untilInclusive ?? day.today, exportColumns, report.rows);
				return;
			}
			const salesOrderIds = [
				...new Set(
					report.rows.flatMap((row): readonly Id<'orders'>[] =>
						row.direction === 'sales' && row.orderId !== null ? [row.orderId] : []
					)
				)
			];
			const enrichment: InvoiceEnrichmentBundle | null =
				salesOrderIds.length === 0
					? null
					: yield* Effect.all(
							{
								orders: enrichCtx.query.orders({
									name: 'ledger',
									as_of: 'approved',
									omit: ['direction', 'linked', 'voided'],
									where: { id: { in: salesOrderIds } },
									limit: Math.max(1, salesOrderIds.length)
								}),
								costs: enrichCtx.query.trade_lines({
									name: 'ledger_costs',
									omit: ['direction', 'kind'],
									where: {
										direction: { eq: 'sales' },
										kind: { eq: 'delivery' },
										order: { in: salesOrderIds }
									},
									limit: 500
								}),
								duties: enrichCtx.query.source_purchase_orders({ name: 'row', limit: 200 }),
								settings: enrichCtx.query.commercial_settings({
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
								}),
								commissions: enrichCtx.query.commission_lines({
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
										order: { in: salesOrderIds },
										status: { in: ['earned', 'adjustment'] }
									},
									limit: 500
								})
							},
							{ concurrency: 'unbounded' }
						).pipe(
							Effect.map(({ orders, costs, duties, settings, commissions }) => ({
								orders: orders.rows.map((o) => ({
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
								costLines: costs.rows.map((c) => ({
									order_line: c.order_line,
									order: c.order?.id ?? null,
									quantity: c.quantity,
									unit: c.unit,
									cost_currency: c.cost_currency,
									cost: c.cost,
									margin: c.margin
								})),
								purchaseDuties: duties.rows.flatMap((p) =>
									p.entries.map((entry) => ({
										poNumber: entry.order_number,
										duty: entry.duty ?? null,
										importVat: entry.vat_amount ?? null,
										taxPaidOn: entry.tax_paid_on ?? null
									}))
								),
								commissionLines: commissions.rows,
								financingInterestRatePct: settings.rows[0]?.financing_interest_rate_pct ?? '12.00'
							}))
						);
			const enriched = buildInvoiceReport({
				transactions: invoiceInputs,
				payments: paymentsRead?.current?.rows ?? [],
				today: day.today,
				direction,
				status,
				enrichment
			});
			downloadXlsx('invoices', untilInclusive ?? day.today, exportColumns, enriched.rows);
		}).pipe(
			Effect.mapError((cause) => (cause instanceof Error ? cause : new Error(String(cause))))
		);
</script>

{#snippet orderCell({ row }: { row: InvoiceReportRow })}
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

{#snippet rowDetail(row: InvoiceReportRow)}
	<InvoiceRowDetail {ctx} {row} enrich_ctx={enrichCtx} />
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
			row.items.length > 0 ||
			row.payments.length > 0 ||
			(canEnrichMargin && row.direction === 'sales' && row.orderId !== null)}
		collapsible_detail
		default_detail_collapsed
		selection_matrix_aggregation={{
			total: sum_money(label(ctx, 'transactions', 'total')),
			settled: sum_money(ctx.t('reports.invoices.settled')),
			open: sum_money(ctx.t('reports.invoices.open'))
		}}
		on_open={(row) => ctx.open('transactions', row.$id)}
		toolbar={{
			title: false,
			trailing: scopeBar,
			description: ctx.t('reports.invoices.description'),
			new: false,
			export: true,
			actions: report?.rows.length
				? [
						{
							icon: 'lucide:file-spreadsheet',
							name: ctx.t(canEnrichMargin ? 'reports.ledger.export_full' : 'reports.export_all'),
							run: () => exportInvoices()
						}
					]
				: []
		}}
		summary={invoicesSummary}
	>
		{#snippet empty()}
			<ListState {ctx} {failure} loading={!report} title={ctx.t('reports.invoices.empty')} />
		{/snippet}
	</Table>
</Bound>
