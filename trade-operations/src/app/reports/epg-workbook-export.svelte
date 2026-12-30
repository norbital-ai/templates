<script lang="ts">
	// Direct 2-sheet EPG Excel workbook export inside `Reports` header (`salecontract` + `payment`).
	// Policy-gated via `reports/+app.ts` to Managers, Finance, and Admin (zero price/margin leak to Logistics).
	// Computes both sheets strictly on-demand from our synced Fuselage models (zero DB cost while browsing Reports).
	import { PlainDate, type Id } from '@norbital-ai/fuselage';
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { Effect } from 'effect';
	import { Alert, Button, Dialog, Icon, label, type Col, type Kind } from '@norbital-ai/ui';
	import { Inline, Stack } from '@norbital-ai/ui/layout';
	import { periodRange, type Period } from '../../service/period/+service.js';
	import {
		buildInvoiceReport,
		buildSalesContractLedger,
		type InvoiceEnrichmentBundle,
		type InvoiceReportRow,
		type SalesContractRow
	} from '../../service/invoice_report/+service.js';
	import PeriodPicker from '../../lib/ui/period-picker.svelte';
	import { downloadWorkbook, reportColumnsToXlsx, xlsxMultiSheetWorkbook } from '../../lib/xlsx.js';

	let { ctx }: { ctx: AppPageContext<'reports', 'overview'> } = $props();
	const day = ctx.clock('day');

	let open = $state(false);
	let period = $state.raw<Period>({ step: 'month', on: null });
	let exporting = $state(false);
	let errorMessage = $state<string | null>(null);

	const moneyKind: Kind = { kind: 'money', currency: 'currency', optional: true };
	const costMoneyKind: Kind = { kind: 'money', currency: 'costCurrency', optional: true };
	const commMoneyKind: Kind = { kind: 'money', currency: 'commissionCurrency', optional: true };
	const decKind: Kind = { kind: 'decimal', scale: 2, optional: true };
	const dateKind: Kind = { kind: 'date', optional: true };

	const saleContractColumns = $derived<readonly Col<SalesContractRow>[]>([
		{ field: 'orderNumber', label: ctx.t('cover.column.order') },
		{ field: 'orderedOn', label: ctx.t('models.orders.fields.ordered_on'), kind: dateKind },
		{
			field: 'estimatedDeliveryDate',
			label: ctx.t('models.orders.fields.estimated_delivery_date'),
			kind: dateKind
		},
		{ field: 'orderStatus', label: ctx.t('component.order_ledger_state') },
		{ field: 'partyName', label: ctx.t('models.orders.fields.party') },
		{ field: 'customerNature', label: ctx.t('reports.party.relation') },
		{ field: 'customerPoNo', label: ctx.t('models.orders.fields.party_order_no') },
		{ field: 'ownerName', label: ctx.t('models.orders.fields.owner') },
		{ field: 'paymentTerms', label: ctx.t('models.orders.fields.payment_terms') },
		{ field: 'shippingMode', label: ctx.t('reports.ledger.shipping_mode') },
		{ field: 'logPic', label: ctx.t('models.orders.fields.logistics_handler') },
		{ field: 'productName', label: ctx.t('cover.column.product') },
		{ field: 'productSpec', label: ctx.t('models.products.fields.spec') },
		{ field: 'packaging', label: ctx.t('models.order_lines.fields.packaging') },
		{ field: 'unit', label: ctx.t('models.order_lines.fields.unit') },
		{ field: 'quantity', label: ctx.t('cover.column.quantity'), align: 'end' },
		{ field: 'shippedQuantity', label: ctx.t('reports.salecontract.shipped'), align: 'end' },
		{ field: 'openQuantity', label: ctx.t('reports.salecontract.open_qty'), align: 'end' },
		{
			field: 'unitPrice',
			label: ctx.t('models.order_lines.fields.unit_price'),
			kind: moneyKind,
			align: 'end'
		},
		{
			field: 'salesNet',
			label: ctx.t('models.order_lines.fields.net'),
			kind: moneyKind,
			align: 'end'
		},
		{
			field: 'salesTotal',
			label: ctx.t('models.order_lines.fields.total'),
			kind: moneyKind,
			align: 'end'
		},
		{ field: 'poNo', label: ctx.t('models.order_lines.fields.purchase_order_no') },
		{ field: 'poDate', label: ctx.t('orders.po_link.date'), kind: dateKind },
		{ field: 'supplier', label: ctx.t('reports.trade.party.purchasing') },
		{ field: 'poCurrency', label: ctx.t('models.orders.fields.currency') },
		{ field: 'poUnitPrice', label: ctx.t('reports.ledger.po_ex_tax_price'), align: 'end' },
		{ field: 'poExchangeRate', label: ctx.t('reports.ledger.exchange_rate') },
		{ field: 'estFxRate', label: ctx.t('models.orders.fields.estimated_fx_rate') },
		{ field: 'taxPaidDate', label: ctx.t('reports.ledger.tax_paid_date'), kind: dateKind },
		{ field: 'customsDuty', label: ctx.t('reports.trade.duty'), kind: decKind, align: 'end' },
		{ field: 'inputVat', label: ctx.t('reports.trade.import_vat'), kind: decKind, align: 'end' },
		{ field: 'shippedOn', label: ctx.t('reports.aging.sales.moved_on'), kind: dateKind },
		{ field: 'arrivedOn', label: ctx.t('models.order_groups.fields.arrived_on'), kind: dateKind },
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
		{ field: 'grossMarginPct', label: ctx.t('reports.salecontract.margin_pct'), align: 'end' },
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
		}
	]);

	const paymentColumns = $derived<readonly Col<InvoiceReportRow>[]>([
		{ field: 'reference', label: label(ctx, 'transactions', 'reference') },
		{ field: 'creditNote', label: ctx.t('models.transactions.fields.credit_note') },
		{ field: 'originalInvoice', label: ctx.t('models.transactions.fields.original_invoice') },
		{ field: 'orderNumber', label: ctx.t('cover.column.order') },
		{ field: 'partyName', label: ctx.t('models.orders.fields.party') },
		{ field: 'ownerName', label: ctx.t('models.orders.fields.owner') },
		{ field: 'productSummary', label: ctx.t('cover.column.product') },
		{ field: 'issuedOn', label: ctx.t('models.transactions.fields.issued_on'), kind: dateKind },
		{ field: 'dueOn', label: ctx.t('models.transactions.fields.due_on'), kind: dateKind },
		{ field: 'invoiceStatus', label: label(ctx, 'transactions', 'status') },
		{ field: 'total', label: label(ctx, 'transactions', 'total'), kind: moneyKind, align: 'end' },
		{ field: 'settled', label: ctx.t('reports.invoices.settled'), kind: moneyKind, align: 'end' },
		{ field: 'open', label: ctx.t('reports.invoices.open'), kind: moneyKind, align: 'end' },
		{ field: 'paidOn', label: ctx.t('reports.invoices.paid_on'), kind: dateKind },
		{
			field: 'collectionDays',
			label: ctx.t('reports.invoices.collection_days'),
			kind: { kind: 'int', optional: true },
			align: 'end'
		},
		{
			field: 'daysOverdue',
			label: ctx.t('reports.aging.oldest_overdue'),
			kind: { kind: 'int', optional: true },
			align: 'end'
		},
		{ field: 'poNo', label: ctx.t('models.order_lines.fields.purchase_order_no') },
		{ field: 'poDate', label: ctx.t('orders.po_link.date'), kind: dateKind },
		{ field: 'supplier', label: ctx.t('reports.trade.party.purchasing') },
		{ field: 'taxPaidDate', label: ctx.t('reports.ledger.tax_paid_date'), kind: dateKind },
		{ field: 'customsDuty', label: ctx.t('reports.trade.duty'), kind: decKind, align: 'end' },
		{ field: 'inputVat', label: ctx.t('reports.trade.import_vat'), kind: decKind, align: 'end' },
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
			field: 'netMargin',
			label: ctx.t('reports.ledger.net_margin'),
			kind: costMoneyKind,
			align: 'end'
		},
		{
			field: 'commission',
			label: ctx.t('component.commission'),
			kind: commMoneyKind,
			align: 'end'
		}
	]);

	async function runExport() {
		if (exporting) return;
		exporting = true;
		errorMessage = null;
		const range = periodRange(period, day.today);
		const tag = range ? `${range.from}_${PlainDate.addDays(range.until, -1)}` : day.today;
		try {
			await Effect.runPromise(
				Effect.gen(function* () {
					// Pass 1: primary period-scoped orders, invoices, payments, duties, settings
					const base = yield* Effect.all(
						{
							orders: ctx.query.orders({
								name: 'ledger',
								as_of: 'approved',
								omit: ['direction', 'linked', 'voided'],
								where: {
									direction: { eq: 'sales' as const },
									voided: { eq: false },
									...(range ? { ordered_on: { gte: range.from, lt: range.until } } : {})
								},
								order_by: [{ ordered_on: 'desc' }, { number: 'desc' }],
								// fuselage-check:allow page-read-limit -- on-demand workbook export triggered explicitly by user click
								limit: 2000
							}),
							invoices: ctx.query.transactions({
								name: 'invoice_list',
								where: {
									kind: { eq: 'invoice' as const },
									order: { is: { direction: { eq: 'sales' as const } } },
									...(range ? { issued_on: { gte: range.from, lt: range.until } } : {})
								},
								order_by: [{ issued_on: 'desc' }, { reference: 'desc' }],
								// fuselage-check:allow page-read-limit -- on-demand workbook export triggered explicitly by user click
								limit: 2000
							}),
							payments: ctx.query.source_payments({
								name: 'row',
								omit: ['external_code', 'offset_against', 'allocations', 'source', 'order'],
								where: { active: { eq: true }, invoice: { is_null: false } },
								order_by: [{ settled_on: 'desc' }],
								// fuselage-check:allow page-read-limit -- on-demand workbook export triggered explicitly by user click
								limit: 5000
							}),
							duties: ctx.query.source_purchase_orders({ name: 'row', limit: 200 }),
							settings: ctx.query.commercial_settings({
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
						},
						{ concurrency: 'unbounded' }
					);

					// Union of order IDs across both sheets (in case an invoice belongs to an earlier-period SO)
					const existingOrderIds = new Set(base.orders.rows.map((o) => o.id));
					const extraInvoiceOrderIds = [
						...new Set(
							base.invoices.rows.flatMap((tx): readonly Id<'orders'>[] =>
								tx.order && !existingOrderIds.has(tx.order.id) ? [tx.order.id] : []
							)
						)
					];
					const allOrderIds = [...existingOrderIds, ...extraInvoiceOrderIds];

					// Pass 2: delivery costs, commissions, and any earlier-period invoiced orders
					const detail =
						allOrderIds.length === 0
							? { extraOrders: [], costs: [], commissions: [] }
							: yield* Effect.all(
									{
										extraOrders:
											extraInvoiceOrderIds.length > 0
												? ctx.query
														.orders({
															name: 'ledger',
															as_of: 'approved',
															omit: ['direction', 'linked', 'voided'],
															where: { id: { in: extraInvoiceOrderIds } },
															// fuselage-check:allow page-read-limit -- on-demand workbook export triggered explicitly by user click
															limit: extraInvoiceOrderIds.length
														})
														.pipe(Effect.map((r) => r.rows))
												: Effect.succeed([]),
										costs: ctx.query
											.trade_lines({
												name: 'ledger_costs',
												omit: ['direction', 'kind'],
												where: {
													direction: { eq: 'sales' as const },
													kind: { eq: 'delivery' as const },
													order: { in: allOrderIds }
												},
												// fuselage-check:allow page-read-limit -- on-demand workbook export triggered explicitly by user click
												limit: 5000
											})
											.pipe(Effect.map((r) => r.rows)),
										commissions: ctx.query
											.commission_lines({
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
													order: { in: allOrderIds },
													status: { in: ['earned', 'adjustment'] }
												},
												// fuselage-check:allow page-read-limit -- on-demand workbook export triggered explicitly by user click
												limit: 5000
											})
											.pipe(Effect.map((r) => r.rows))
									},
									{ concurrency: 'unbounded' }
								);

					const mapOrder = (o: (typeof base.orders.rows)[number]) => ({
						id: o.id,
						number: o.number,
						direction: 'sales' as const,
						linked: o.kingdee !== null,
						voided: false,
						ordered_on: o.ordered_on,
						estimated_delivery_date: o.estimated_delivery_date,
						currency: o.currency,
						party_order_no: o.party_order_no,
						owner_name: o.owner_name,
						logistics_fee: o.logistics_fee,
						other_freight: o.other_freight,
						acceptance_discount_fee: o.acceptance_discount_fee,
						trade: o.trade,
						kingdee: o.kingdee ? { status: o.kingdee.status, closed: o.kingdee.closed } : null,
						party: o.party,
						payment_terms: o.payment_terms,
						logistics_handler: o.logistics_handler,
						lines: o.lines.flatMap((l) =>
							l.product
								? [
										{
											id: l.id,
											product: l.product.id,
											product_name: l.product_name,
											product_spec: l.product_spec,
											unit: l.unit,
											quantity: l.quantity,
											unit_price: l.unit_price,
											shipped_quantity: l.shipped_quantity,
											net: l.net,
											tax: l.tax,
											total: l.total,
											packaging: l.packaging,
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
					});

					const periodOrders = base.orders.rows.map(mapOrder);
					const allEnrichOrders = [...periodOrders, ...detail.extraOrders.map(mapOrder)];
					const costLines = detail.costs.map((c) => ({
						order_line: c.order_line,
						order: c.order?.id ?? null,
						quantity: c.quantity,
						unit: c.unit,
						cost_currency: c.cost_currency,
						cost: c.cost,
						margin: c.margin
					}));
					const purchaseDuties = base.duties.rows.flatMap((p) =>
						p.entries.map((entry) => ({
							poNumber: entry.order_number,
							duty: entry.duty ?? null,
							importVat: entry.vat_amount ?? null,
							taxPaidOn: entry.tax_paid_on ?? null
						}))
					);

					const saleContract = buildSalesContractLedger({
						orders: periodOrders,
						costLines,
						purchaseDuties,
						status: 'all'
					});

					const enrichment: InvoiceEnrichmentBundle = {
						orders: allEnrichOrders,
						costLines,
						purchaseDuties,
						commissionLines: detail.commissions,
						financingInterestRatePct: base.settings.rows[0]?.financing_interest_rate_pct ?? '12.00'
					};
					const payment = buildInvoiceReport({
						transactions: base.invoices.rows.map((tx) => ({
							id: tx.id,
							kind: tx.kind,
							reference: tx.reference,
							status: tx.status,
							credit_note: tx.credit_note,
							original_invoice: tx.original_invoice,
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
						})),
						payments: base.payments.rows,
						today: day.today,
						direction: 'sales',
						status: 'all',
						enrichment
					});

					const bytes = xlsxMultiSheetWorkbook([
						{
							name: 'salecontract',
							columns: reportColumnsToXlsx(saleContractColumns),
							rows: saleContract.rows
						},
						{
							name: 'payment',
							columns: reportColumnsToXlsx(paymentColumns),
							rows: payment.rows
						}
					]);
					downloadWorkbook(`epg-report-${tag}.xlsx`, bytes);
				})
			);
			open = false;
		} catch (cause) {
			errorMessage = cause instanceof Error ? cause.message : String(cause);
		} finally {
			exporting = false;
		}
	}
</script>

<Button
	variant="outline"
	onclick={() => {
		errorMessage = null;
		open = true;
	}}
>
	<Icon name="lucide:file-spreadsheet" class="size-4" />
	{ctx.t('reports.workbook.button')}
</Button>

<Dialog.Root bind:open>
	<Dialog.Content class="max-w-md">
		<Dialog.Header>
			<Dialog.Title>{ctx.t('reports.workbook.title')}</Dialog.Title>
			<Dialog.Description>{ctx.t('reports.workbook.description')}</Dialog.Description>
		</Dialog.Header>
		<Stack gap="md" class="py-2">
			<Inline align="center" justify="between" gap="sm">
				<span class="text-sm font-medium">{ctx.t('component.period')}</span>
				<PeriodPicker
					{ctx}
					id="epg-workbook-period"
					label={ctx.t('component.period')}
					{period}
					paginate={false}
					on_change={(next) => (period = next)}
				/>
			</Inline>
			<p class="text-xs text-muted-foreground">
				{ctx.t('reports.workbook.sheets_hint')}
			</p>
			{#if errorMessage}
				<Alert.Root variant="destructive" size="sm">
					<Alert.Description>{errorMessage}</Alert.Description>
				</Alert.Root>
			{/if}
		</Stack>
		<Dialog.Footer>
			<Button variant="ghost" disabled={exporting} onclick={() => (open = false)}>
				{ctx.t('component.cancel')}
			</Button>
			<Button disabled={exporting} onclick={runExport}>
				<Icon name="lucide:download" class="size-4" />
				{exporting ? ctx.t('reports.workbook.exporting') : ctx.t('reports.workbook.download')}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
