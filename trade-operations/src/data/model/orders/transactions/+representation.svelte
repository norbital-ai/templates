<script lang="ts">
	// Unified read-only Detail Sheet for Kingdee `transactions`:
	// - Delivery Orders (`kind === 'delivery'`): strictly price-free DO/GRN view (reference, direction, status,
	//   issued date, warehouse, POD arrived date, delivered items/lots, 1-click parent Order link).
	// - Invoices (`kind === 'invoice'`): full invoice & settlement detail (reference, direction, status, dates,
	//   collection/overdue days, Total/Settled/Open KPI strip, billed line items, payment receipts, plus
	//   policy-gated EPG Contract Cost & Settlement breakdown for Finance/Managers/Admin only + 1-click Order link).
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		Icon,
		NestedTable,
		RecordShell,
		Section,
		format,
		label
	} from '@norbital-ai/ui';
	import { Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import {
		buildInvoiceReport,
		type InvoiceItemRow,
		type InvoiceReceiptRow
	} from '../../../../service/invoice_report/+service.js';
	import {
		summarizeDeliveryItems,
		type DeliveryOrderItemRow
	} from '../../../../service/logistics_report/+service.js';
	import { displayUnit } from '../../../../service/quantities/+service.js';
	import Quantity from '../../../../lib/ui/quantity.svelte';
	import ReportTotals from '../../../../lib/ui/report-totals.svelte';

	let {
		ctx,
		view
	}: {
		ctx: ModelPageContext<'transactions'>;
		view: ModelRecordView<'transactions'>;
	} = $props();
	const day = ctx.clock('day');
	const tx = $derived(view.mode === 'create' ? null : view.record);
	const isDelivery = $derived(tx?.kind === 'delivery');
	const isInvoice = $derived(tx?.kind === 'invoice');

	// Policy-driven gate: Logistics holds only `transactions.logistics` (never `source_payments`, `trade_lines`, or prices).
	const mode = $derived(
		ctx.match({
			commercial: [
				'admin',
				'manager',
				'finance',
				'sales',
				'sales_all_orders',
				'procurement',
				'procurement_all_orders',
				'$approval'
			],
			logistics: ['logistics']
		})
	);
	const paymentsCtx = $derived(ctx.with({ query: { source_payments: 'row' } }));
	const enrichCtx = $derived(ctx.for('manager', 'finance'));
	const canEnrichMargin = $derived(isInvoice && enrichCtx !== null);
	const orderId = $derived(tx?.order ?? null);

	// Split typed reads (zero waterfall; all dependent reads fire in parallel using `tx.id` and `tx.order`)
	const txLogisticsRead = $derived(
		tx && mode.kind === 'logistics'
			? mode.ctx.query.transactions({
					name: 'logistics',
					where: { id: { eq: tx.id } },
					limit: 1
				})
			: null
	);
	const txDefaultRead = $derived(
		tx && mode.kind === 'commercial'
			? mode.ctx.query.transactions({
					name: 'default',
					where: { id: { eq: tx.id } },
					limit: 1
				})
			: null
	);
	const logisticsRow = $derived(txLogisticsRead?.current?.rows[0] ?? null);
	const defaultRow = $derived(txDefaultRead?.current?.rows[0] ?? null);
	const detailRow = $derived(defaultRow ?? logisticsRow);
	const orderRef = $derived(detailRow?.order ?? null);

	// ── Delivery Order summary (strictly price-free) ──
	const deliveryItems = $derived(
		isDelivery ? summarizeDeliveryItems(detailRow?.items ?? tx?.items) : null
	);
	const arrivedOn = $derived.by(() => {
		const groups = orderRef?.groups ?? [];
		let best: string | null = null;
		for (const g of groups) {
			if (g.arrived_on && (best === null || g.arrived_on > best)) best = g.arrived_on;
		}
		return best;
	});

	// ── Invoice settlement & policy-gated EPG enrichment reads (parallel using `tx.id` & `orderId`) ──
	const paymentsRead = $derived(
		isInvoice && paymentsCtx !== null && tx
			? paymentsCtx.query.source_payments({
					name: 'row',
					omit: ['external_code', 'offset_against', 'allocations', 'source', 'order'],
					where: { active: { eq: true }, invoice: { eq: tx.id } },
					order_by: [{ settled_on: 'desc' }],
					limit: 100
				})
			: null
	);
	const orderEnrichRead = $derived(
		isInvoice && enrichCtx !== null && orderId
			? enrichCtx.query.orders({
					name: 'ledger',
					as_of: 'approved',
					omit: ['direction', 'linked', 'voided'],
					where: { id: { eq: orderId } },
					limit: 1
				})
			: null
	);
	const costLinesRead = $derived(
		isInvoice && enrichCtx !== null && orderId
			? enrichCtx.query.trade_lines({
					name: 'ledger_costs',
					omit: ['direction', 'kind'],
					where: {
						direction: { eq: 'sales' },
						kind: { eq: 'delivery' },
						order: { eq: orderId }
					},
					limit: 100
				})
			: null
	);
	const dutyRead = $derived(
		isInvoice && enrichCtx !== null
			? enrichCtx.query.source_purchase_orders({ name: 'row', limit: 200 })
			: null
	);
	const settingsRead = $derived(
		isInvoice && enrichCtx !== null
			? enrichCtx.query.commercial_settings({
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
		isInvoice && enrichCtx !== null && orderId
			? enrichCtx.query.commission_lines({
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
					where: { order: { eq: orderId }, status: { in: ['earned', 'adjustment'] } },
					limit: 100
				})
			: null
	);

	const invoiceRow = $derived.by(() => {
		if (!isInvoice || !defaultRow) return null;
		const orderInput = orderEnrichRead?.current?.rows[0];
		const enrichment =
			canEnrichMargin && orderInput
				? {
						orders: [
							{
								id: orderInput.id,
								number: orderInput.number,
								party_order_no: orderInput.party_order_no,
								logistics_fee: orderInput.logistics_fee,
								other_freight: orderInput.other_freight,
								acceptance_discount_fee: orderInput.acceptance_discount_fee,
								trade: orderInput.trade,
								party: orderInput.party,
								payment_terms: orderInput.payment_terms,
								logistics_handler: orderInput.logistics_handler,
								lines: orderInput.lines.flatMap((l) =>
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
								transactions: orderInput.transactions
							}
						],
						costLines: (costLinesRead?.current?.rows ?? []).map((row) => ({
							order_line: row.order_line,
							order: row.order?.id ?? null,
							quantity: row.quantity,
							unit: row.unit,
							cost_currency: row.cost_currency,
							cost: row.cost,
							margin: row.margin
						})),
						purchaseDuties: (dutyRead?.current?.rows ?? []).flatMap((p) =>
							p.entries.map((e) => ({
								poNumber: e.order_number,
								duty: e.duty ?? null,
								importVat: e.vat_amount ?? null,
								taxPaidOn: e.tax_paid_on ?? null
							}))
						),
						commissionLines: commissionRead?.current?.rows ?? [],
						financingInterestRatePct:
							settingsRead?.current?.rows[0]?.financing_interest_rate_pct ?? '12.00'
					}
				: null;

		const report = buildInvoiceReport({
			transactions: [
				{
					id: defaultRow.id,
					kind: defaultRow.kind,
					reference: defaultRow.reference,
					status: defaultRow.status,
					credit_note: defaultRow.credit_note,
					debit_note: defaultRow.debit_note,
					original_invoice: defaultRow.original_invoice,
					issued_on: defaultRow.issued_on,
					due_on: defaultRow.due_on,
					currency: defaultRow.currency,
					total: defaultRow.total,
					items: defaultRow.items,
					order: defaultRow.order
						? {
								id: defaultRow.order.id,
								number: defaultRow.order.number,
								direction: defaultRow.order.direction,
								party_name: defaultRow.order.party_name,
								owner_name: defaultRow.order.owner_name,
								currency: defaultRow.order.currency,
								groups: defaultRow.order.groups
							}
						: null
				}
			],
			payments: paymentsRead?.current?.rows ?? [],
			today: day.today,
			direction: 'all',
			status: 'all',
			enrichment
		});
		return report.rows[0] ?? null;
	});

	const invoiceSide = $derived(
		(invoiceRow?.direction ?? orderRef?.direction) === 'purchasing'
			? ('purchasing' as const)
			: ('sales' as const)
	);
	const invoiceDocKind = $derived(
		invoiceRow?.creditNote
			? ('credit_note' as const)
			: invoiceRow?.debitNote
				? ('debit_note' as const)
				: ('invoice' as const)
	);
	const invoiceTypeLabel = $derived(
		ctx.t(`component.order_ledger_kind_${invoiceSide}_${invoiceDocKind}`)
	);

	const fmtDate = (d: string | null | undefined) =>
		d ? format({ kind: 'date' }, d, { locale: ctx.locale }) : '—';
	const fmtMoney = (v: string | null | undefined, currency: string) =>
		v == null ? '—' : format({ kind: 'money', currency }, v, { locale: ctx.locale, currency });

	const deliveryItemCols = $derived([
		{ key: 'productName', label: ctx.t('cover.column.product'), cell: doProductCell },
		{ key: 'lotNumber', label: ctx.t('models.stock_snapshots.fields.lot_number'), cell: doLotCell },
		{
			key: 'quantityDisplay',
			label: ctx.t('cover.column.quantity'),
			align: 'end' as const,
			cell: doQtyCell
		}
	]);

	const invoiceItemCols = $derived([
		{ key: 'productName', label: ctx.t('cover.column.product'), cell: invProductCell },
		{ key: 'delivery', label: ctx.t('delivery_orders.col.do_no'), cell: invDeliveryCell },
		{
			key: 'lotNumber',
			label: ctx.t('models.stock_snapshots.fields.lot_number'),
			cell: invLotCell
		},
		{
			key: 'quantityDisplay',
			label: ctx.t('cover.column.quantity'),
			align: 'end' as const,
			cell: invQtyCell
		},
		{
			key: 'netAmount',
			label: ctx.t('models.order_lines.fields.net'),
			align: 'end' as const,
			cell: invNetCell
		}
	]);

	const receiptCols = $derived([
		{ key: 'reference', label: ctx.t('component.order_ledger_document'), cell: rcptRefCell },
		{ key: 'kind', label: ctx.t('component.order_ledger_type'), cell: rcptKindCell },
		{ key: 'date', label: ctx.t('reports.invoices.paid_on'), cell: rcptDateCell },
		{
			key: 'amount',
			label: ctx.t('reports.invoices.settled'),
			align: 'end' as const,
			cell: rcptAmountCell
		}
	]);
</script>

{#snippet doProductCell({ row }: { row: DeliveryOrderItemRow })}{row.productName}{/snippet}
{#snippet doLotCell({ row }: { row: DeliveryOrderItemRow })}{row.lotNumber ?? '—'}{/snippet}
{#snippet doQtyCell({ row }: { row: DeliveryOrderItemRow })}
	<Quantity
		{ctx}
		value={row.quantityDisplay}
		unit={displayUnit(row.unit, ctx.locale) || row.unit}
	/>
{/snippet}

{#snippet invProductCell({ row }: { row: InvoiceItemRow })}{row.productName}{/snippet}
{#snippet invDeliveryCell({ row }: { row: InvoiceItemRow })}{row.delivery ?? '—'}{/snippet}
{#snippet invLotCell({ row }: { row: InvoiceItemRow })}{row.lotNumber ?? '—'}{/snippet}
{#snippet invQtyCell({ row }: { row: InvoiceItemRow })}
	<Quantity
		{ctx}
		value={row.quantityDisplay}
		unit={displayUnit(row.unit, ctx.locale) || row.unit}
	/>
{/snippet}
{#snippet invNetCell({ row }: { row: InvoiceItemRow })}
	{row.netAmount == null
		? '—'
		: format({ kind: 'decimal', scale: 2 }, row.netAmount, { locale: ctx.locale })}
{/snippet}

{#snippet rcptRefCell({ row }: { row: InvoiceReceiptRow })}{row.reference}{/snippet}
{#snippet rcptKindCell({ row }: { row: InvoiceReceiptRow })}
	<Badge variant="outline">{ctx.t(`component.order_ledger_kind_${row.kind}`)}</Badge>
{/snippet}
{#snippet rcptDateCell({ row }: { row: InvoiceReceiptRow })}{fmtDate(row.date)}{/snippet}
{#snippet rcptAmountCell({ row }: { row: InvoiceReceiptRow })}
	{fmtMoney(row.amount, row.currency)}
{/snippet}

{#snippet fact(term: string, val: string | null | undefined, numeric = false)}
	<div class="flex flex-col gap-0.5">
		<span class="text-xs text-muted-foreground">{term}</span>
		<span class={numeric ? 'text-sm font-medium tabular-nums' : 'text-sm font-medium'}>
			{val && val !== '' ? val : '—'}
		</span>
	</div>
{/snippet}

<RecordShell
	{ctx}
	of="transactions"
	mode={view.mode}
	{...tx === null ? { values: view.mode === 'create' ? view.values : {} } : { id: tx.id }}
	subtitle={tx
		? [tx.kind === 'delivery' ? ctx.t('app.delivery_orders.title') : invoiceTypeLabel]
		: []}
>
	{#snippet actions()}
		{#if orderRef}
			<Button variant="outline" onclick={() => ctx.open('orders', orderRef.id)}>
				<Icon name="lucide:external-link" class="size-3.5" />
				{ctx.t('delivery_orders.open_order', { number: orderRef.number })}
			</Button>
		{/if}
	{/snippet}

	{#if tx !== null}
		<Stack gap="md">
			{#if isDelivery}
				<Section first name="delivery_overview">
					<Grid gap="md" minimum="compact">
						{@render fact(ctx.t('delivery_orders.col.do_no'), tx.reference)}
						<div class="flex flex-col gap-0.5">
							<span class="text-xs text-muted-foreground">
								{ctx.t('models.orders.fields.direction')}
							</span>
							<Inline align="center" gap="xs">
								<Badge variant="outline">
									{ctx.t(
										(orderRef?.direction ?? 'sales') === 'sales'
											? 'delivery_orders.dir.sales_do'
											: 'delivery_orders.dir.purchase_grn'
									)}
								</Badge>
							</Inline>
						</div>
						<div class="flex flex-col gap-0.5">
							<span class="text-xs text-muted-foreground">
								{label(ctx, 'transactions', 'status')}
							</span>
							<Inline align="center" gap="xs">
								<Badge
									variant={tx.status === 'void'
										? 'destructive'
										: tx.status === 'draft'
											? 'warning'
											: 'success'}
								>
									{ctx.t(`models.transactions.fields.status.${tx.status}`)}
								</Badge>
							</Inline>
						</div>
						{@render fact(ctx.t('cover.column.order'), orderRef?.number)}
						{@render fact(ctx.t('models.orders.fields.party'), orderRef?.party_name)}
						{@render fact(ctx.t('models.orders.fields.warehouse'), orderRef?.warehouse?.name)}
						{@render fact(
							ctx.t('models.transactions.fields.issued_on'),
							fmtDate(tx.issued_on),
							true
						)}
						{@render fact(ctx.t('models.order_groups.fields.arrived_on'), fmtDate(arrivedOn), true)}
					</Grid>
				</Section>

				{#if deliveryItems && deliveryItems.items.length > 0}
					<Section name="delivery_items" title={ctx.t('delivery_orders.section.items')}>
						<NestedTable columns={deliveryItemCols} rows={deliveryItems.items} />
					</Section>
				{/if}
			{:else if isInvoice && invoiceRow}
				{@const e = invoiceRow.enrichment}
				<ReportTotals
					rows={[
						{
							key: invoiceRow.currency,
							figures: [
								{
									label: label(ctx, 'transactions', 'total'),
									value: fmtMoney(invoiceRow.total, invoiceRow.currency)
								},
								{
									label: ctx.t('reports.invoices.settled'),
									value: fmtMoney(invoiceRow.settled, invoiceRow.currency)
								},
								{
									label: ctx.t('reports.invoices.open'),
									value: fmtMoney(invoiceRow.open, invoiceRow.currency)
								}
							]
						}
					]}
					labels={[
						label(ctx, 'transactions', 'total'),
						ctx.t('reports.invoices.settled'),
						ctx.t('reports.invoices.open')
					]}
				/>

				<Section first name="invoice_overview">
					<Grid gap="md" minimum="compact">
						{@render fact(label(ctx, 'transactions', 'reference'), invoiceRow.reference)}
						<div class="flex flex-col gap-0.5">
							<span class="text-xs text-muted-foreground">
								{ctx.t('component.order_ledger_type')}
							</span>
							<Inline align="center" gap="xs">
								<Badge
									variant={invoiceRow.creditNote
										? 'warning'
										: invoiceRow.debitNote
											? 'info'
											: 'outline'}
								>
									{invoiceTypeLabel}
								</Badge>
								{#if (invoiceRow.creditNote || invoiceRow.debitNote) && invoiceRow.originalInvoice}
									<span class="text-xs text-muted-foreground">
										{ctx.t(
											invoiceRow.creditNote
												? 'component.order_ledger_credits_ref'
												: 'component.order_ledger_debits_ref',
											{
												invoice: invoiceRow.originalInvoice
											}
										)}
									</span>
								{/if}
							</Inline>
						</div>
						<div class="flex flex-col gap-0.5">
							<span class="text-xs text-muted-foreground">
								{label(ctx, 'transactions', 'status')}
							</span>
							<Inline align="center" gap="xs">
								<Badge
									variant={invoiceRow.invoiceStatus === 'settled'
										? 'success'
										: invoiceRow.invoiceStatus === 'overdue' || invoiceRow.invoiceStatus === 'void'
											? 'destructive'
											: invoiceRow.invoiceStatus === 'draft'
												? 'warning'
												: 'outline'}
								>
									{ctx.t(`reports.invoices.status.${invoiceRow.invoiceStatus}`)}
								</Badge>
							</Inline>
						</div>
						{@render fact(
							ctx.t('models.orders.fields.direction'),
							ctx.t(`models.orders.fields.direction.${invoiceRow.direction}`)
						)}
						{@render fact(ctx.t('cover.column.order'), invoiceRow.orderNumber)}
						{@render fact(ctx.t('models.orders.fields.party'), invoiceRow.partyName)}
						{@render fact(ctx.t('models.orders.fields.owner'), invoiceRow.ownerName)}
						{@render fact(
							ctx.t('models.transactions.fields.issued_on'),
							fmtDate(invoiceRow.issuedOn),
							true
						)}
						{@render fact(
							ctx.t('models.transactions.fields.due_on'),
							fmtDate(invoiceRow.dueOn),
							true
						)}
						{@render fact(ctx.t('reports.invoices.paid_on'), fmtDate(invoiceRow.paidOn), true)}
						{@render fact(
							ctx.t('reports.invoices.collection_days'),
							invoiceRow.collectionDays === null ? '—' : String(invoiceRow.collectionDays),
							true
						)}
						{@render fact(
							ctx.t('reports.aging.oldest_overdue'),
							invoiceRow.daysOverdue === null ? '—' : String(invoiceRow.daysOverdue),
							true
						)}
					</Grid>
				</Section>

				{#if invoiceRow.items.length > 0}
					<Section name="invoice_items" title={ctx.t('invoices.detail.items')}>
						<NestedTable columns={invoiceItemCols} rows={invoiceRow.items} />
					</Section>
				{/if}

				{#if invoiceRow.payments.length > 0}
					<Section name="invoice_receipts" title={ctx.t('invoices.detail.receipts')}>
						<NestedTable columns={receiptCols} rows={invoiceRow.payments} />
					</Section>
				{/if}

				{#if e}
					<Section name="invoice_cost_settlement" title={ctx.t('invoices.detail.cost_settlement')}>
						<Grid gap="md" minimum="compact">
							{@render fact(ctx.t('models.order_lines.fields.purchase_order_no'), e.poNo)}
							{@render fact(ctx.t('orders.po_link.date'), fmtDate(e.poDate), true)}
							{@render fact(ctx.t('reports.trade.party.purchasing'), e.supplier)}
							{@render fact(ctx.t('reports.ledger.exchange_rate'), e.poExchangeRate, true)}
							{@render fact(ctx.t('models.orders.fields.estimated_fx_rate'), e.estFxRate, true)}
							{@render fact(ctx.t('reports.ledger.tax_paid_date'), fmtDate(e.taxPaidDate), true)}
							{@render fact(ctx.t('reports.trade.duty'), e.customsDuty, true)}
							{@render fact(ctx.t('reports.trade.import_vat'), e.inputVat, true)}
							{@render fact(ctx.t('models.orders.fields.logistics_fee'), e.logisticsFee, true)}
							{@render fact(ctx.t('models.orders.fields.other_freight'), e.otherFreight, true)}
							{@render fact(
								ctx.t('models.orders.fields.acceptance_discount_fee'),
								e.acceptanceDiscountFee,
								true
							)}
							{@render fact(
								ctx.t('reports.ledger.financing_interest'),
								fmtMoney(e.financingInterest, invoiceRow.currency),
								true
							)}
							{@render fact(
								ctx.t('reports.ledger.landed_unit_cost'),
								fmtMoney(e.landedCost, e.costCurrency ?? invoiceRow.currency),
								true
							)}
							{@render fact(
								ctx.t('reports.ledger.gross_profit'),
								fmtMoney(e.grossProfit, e.costCurrency ?? invoiceRow.currency),
								true
							)}
							{@render fact(
								ctx.t('reports.ledger.net_margin'),
								fmtMoney(e.netMargin, e.costCurrency ?? invoiceRow.currency),
								true
							)}
							{@render fact(
								ctx.t('component.commission'),
								fmtMoney(e.commission, e.commissionCurrency ?? invoiceRow.currency),
								true
							)}
							{@render fact(
								ctx.t('models.order_groups.fields.arrived_on'),
								fmtDate(e.arrivedOn),
								true
							)}
						</Grid>
					</Section>
				{/if}
			{/if}
		</Stack>
	{/if}
</RecordShell>
