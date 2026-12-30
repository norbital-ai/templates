<script lang="ts">
	// Lazy per-row detail band for Finance Invoices:
	// - Renders billed items & payment receipts immediately from already-loaded invoice data.
	// - Loads policy-gated EPG contract/PO/duty/freight/interest/commission/margin enrichment
	//   for ONLY this single expanded order (zero cost on initial Invoices page load).
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Badge, NestedTable, format, type NestedTableColumn } from '@norbital-ai/ui';
	import { Inline, Stack } from '@norbital-ai/ui/layout';
	import { parseDecimalUnsafe } from '@norbital-ai/fuselage/pure';
	import {
		buildInvoiceEnrichment,
		type InvoiceItemRow,
		type InvoiceReceiptRow,
		type InvoiceReportRow
	} from '../../../service/invoice_report/+service.js';
	import { displayUnit } from '../../../service/quantities/+service.js';
	import Quantity from '../../../lib/ui/quantity.svelte';

	let {
		ctx,
		row,
		enrich_ctx
	}: {
		ctx: PageContext;
		row: InvoiceReportRow;
		enrich_ctx: PageContext<'manager' | 'finance'> | null;
	} = $props();

	const enrichOrderId = $derived(
		enrich_ctx !== null && row.direction === 'sales' ? row.orderId : null
	);

	// All 5 single-order enrichment reads fire in parallel ONLY when this row is expanded.
	const orderEnrichRead = $derived(
		enrichOrderId && enrich_ctx !== null
			? enrich_ctx.query.orders({
					name: 'ledger',
					as_of: 'approved',
					omit: ['direction', 'linked', 'voided'],
					where: { id: { eq: enrichOrderId } },
					limit: 1
				})
			: null
	);
	const costsRead = $derived(
		enrichOrderId && enrich_ctx !== null
			? enrich_ctx.query.trade_lines({
					name: 'ledger_costs',
					omit: ['direction', 'kind'],
					where: {
						direction: { eq: 'sales' },
						kind: { eq: 'delivery' },
						order: { eq: enrichOrderId }
					},
					limit: 100
				})
			: null
	);
	const dutyRead = $derived(
		enrichOrderId && enrich_ctx !== null
			? enrich_ctx.query.source_purchase_orders({ name: 'row', limit: 200 })
			: null
	);
	const settingsRead = $derived(
		enrichOrderId && enrich_ctx !== null
			? enrich_ctx.query.commercial_settings({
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
		enrichOrderId && enrich_ctx !== null
			? enrich_ctx.query.commission_lines({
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
						order: { eq: enrichOrderId },
						status: { in: ['earned', 'adjustment'] }
					},
					limit: 100
				})
			: null
	);

	const enrichment = $derived.by(() => {
		const o = orderEnrichRead?.current?.rows[0];
		if (!o) return null;
		const duties = (dutyRead?.current?.rows ?? []).flatMap((p) =>
			p.entries.map((entry) => ({
				poNumber: entry.order_number,
				duty: entry.duty ?? null,
				importVat: entry.vat_amount ?? null,
				taxPaidOn: entry.tax_paid_on ?? null
			}))
		);
		return buildInvoiceEnrichment({
			order: {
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
			},
			billedLineIds: new Set(row.items.map((item) => item.orderLineId)),
			total: parseDecimalUnsafe(row.total),
			currency: row.currency,
			collectionDays: row.collectionDays,
			costLines: (costsRead?.current?.rows ?? []).map((c) => ({
				order_line: c.order_line,
				order: c.order?.id ?? null,
				quantity: c.quantity,
				unit: c.unit,
				cost_currency: c.cost_currency,
				cost: c.cost,
				margin: c.margin
			})),
			purchaseDuties: duties,
			commissionLines: commissionRead?.current?.rows ?? [],
			financingInterestRatePct:
				settingsRead?.current?.rows[0]?.financing_interest_rate_pct ?? '12.00'
		});
	});

	const hasEnrichment = $derived(
		Boolean(
			enrichment &&
			(enrichment.poNo ||
				enrichment.customsDuty ||
				enrichment.taxPaidDate ||
				enrichment.logisticsFee ||
				enrichment.otherFreight ||
				enrichment.acceptanceDiscountFee ||
				enrichment.financingInterest ||
				enrichment.commission ||
				enrichment.grossProfit)
		)
	);

	const fmtMoney = (value: string | null, currency: string) =>
		value === null
			? '—'
			: format({ kind: 'money', currency }, value, { locale: ctx.locale, currency });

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
</script>

{#snippet itemProductCell({ row: item }: { row: InvoiceItemRow })}{item.productName}{/snippet}
{#snippet itemDeliveryCell({ row: item }: { row: InvoiceItemRow })}{item.delivery ?? '—'}{/snippet}
{#snippet itemLotCell({ row: item }: { row: InvoiceItemRow })}{item.lotNumber ?? '—'}{/snippet}
{#snippet itemQtyCell({ row: item }: { row: InvoiceItemRow })}
	<Quantity
		{ctx}
		value={item.quantityDisplay}
		unit={displayUnit(item.unit, ctx.locale) || item.unit}
	/>
{/snippet}
{#snippet itemNetCell({ row: item }: { row: InvoiceItemRow })}
	{item.netAmount == null
		? '—'
		: format({ kind: 'decimal', scale: 2 }, item.netAmount, { locale: ctx.locale })}
{/snippet}

{#snippet receiptRefCell({ row: rcpt }: { row: InvoiceReceiptRow })}{rcpt.reference}{/snippet}
{#snippet receiptKindCell({ row: rcpt }: { row: InvoiceReceiptRow })}
	<Badge variant="outline">{ctx.t(`component.order_ledger_kind_${rcpt.kind}`)}</Badge>
{/snippet}
{#snippet receiptDateCell({ row: rcpt }: { row: InvoiceReceiptRow })}
	{format({ kind: 'date' }, rcpt.date, { locale: ctx.locale })}
{/snippet}
{#snippet receiptAmountCell({ row: rcpt }: { row: InvoiceReceiptRow })}
	{fmtMoney(rcpt.amount, rcpt.currency)}
{/snippet}

<Stack gap="none">
	{#if hasEnrichment && enrichment}
		{@const e = enrichment}
		<div style="padding-left:16px">
			<div
				class="border-b border-l border-border bg-[color-mix(in_oklab,var(--color-background)_48%,var(--color-card))] px-3 py-1.5 text-xs text-muted-foreground"
			>
				<Inline align="center" gap="md" class="flex-wrap">
					{#if e.poNo}
						<span
							>{ctx.t('models.order_lines.fields.purchase_order_no')}:
							<span class="font-medium text-foreground">{e.poNo}</span></span
						>
					{/if}
					{#if e.customsDuty}
						<span
							>{ctx.t('reports.trade.duty')}:
							<span class="font-medium text-foreground tabular-nums">{e.customsDuty}</span></span
						>
					{/if}
					{#if e.taxPaidDate}
						<span
							>{ctx.t('reports.ledger.tax_paid_date')}:
							<span class="font-medium text-foreground tabular-nums"
								>{format({ kind: 'date' }, e.taxPaidDate, { locale: ctx.locale })}</span
							></span
						>
					{/if}
					{#if e.logisticsFee}
						<span
							>{ctx.t('models.orders.fields.logistics_fee')}:
							<span class="font-medium text-foreground tabular-nums">{e.logisticsFee}</span></span
						>
					{/if}
					{#if e.otherFreight}
						<span
							>{ctx.t('models.orders.fields.other_freight')}:
							<span class="font-medium text-foreground tabular-nums">{e.otherFreight}</span></span
						>
					{/if}
					{#if e.acceptanceDiscountFee}
						<span
							>{ctx.t('models.orders.fields.acceptance_discount_fee')}:
							<span class="font-medium text-foreground tabular-nums">{e.acceptanceDiscountFee}</span
							></span
						>
					{/if}
					{#if e.financingInterest}
						<span
							>{ctx.t('reports.ledger.financing_interest')}:
							<span class="font-medium text-foreground tabular-nums"
								>{fmtMoney(e.financingInterest, row.currency)}</span
							></span
						>
					{/if}
					{#if e.commission}
						<span
							>{ctx.t('component.commission')}:
							<span class="font-medium text-foreground tabular-nums"
								>{fmtMoney(e.commission, e.commissionCurrency ?? row.currency)}</span
							></span
						>
					{/if}
					{#if e.grossProfit}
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
