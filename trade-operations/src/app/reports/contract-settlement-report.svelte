<script lang="ts">
	// Reports → Contract settlement (1 row = 1 sales order item):
	// - "Sales contracts" (`salecontract`, exact 33 columns A:AG): order-to-delivery deal ledger with
	//   linked PO, logistics FX estimate, duty-inclusive unit price, and logistics vs. finance gross profit.
	// - "Payment & settlement" (`payment`, exact 48 columns A:AV): contract-to-cash settlement ledger
	//   with sales invoices, cash receipts, open AR, collection cycle, financing interest, linked PO
	//   input invoices/payables/duty/VAT, profit/MT, and commission.
	// Policy-gated via `reports/+app.ts` to Managers, Finance, and Admin (zero price/margin leak to Logistics).
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { Combobox, Table, format, sum_money, type Col, type Kind } from '@norbital-ai/ui';
	import { Bound } from '@norbital-ai/ui/layout';
	import { periodRange, type Period } from '../../service/period/+service.js';
	import {
		buildSalesContractLedger,
		type SalesContractRow
	} from '../../service/invoice_report/+service.js';
	import ListState from '../../lib/ui/list-state.svelte';
	import PeriodPicker from '../../lib/ui/period-picker.svelte';
	import ReportScope from '../../lib/ui/report-scope.svelte';
	import ReportTotals from '../../lib/ui/report-totals.svelte';
	import { exportAction } from '../../lib/xlsx.js';

	let { ctx }: { ctx: AppPageContext<'reports', 'overview'> } = $props();
	const day = ctx.clock('day');

	type ViewKind = 'salecontract' | 'payment';
	let view = $state<ViewKind>('salecontract');
	let period = $state.raw<Period>({ step: 'month', on: null });

	const range = $derived(periodRange(period, day.today));
	const untilInclusive = $derived(range ? PlainDate.addDays(range.until, -1) : null);

	// ── Parallel 1-RTT reads over synced models (zero waterfalls; SO & PO payments nested on `orders.ledger`) ──
	const ordersRead = $derived(
		ctx.query.orders({
			name: 'ledger',
			as_of: 'approved',
			omit: ['direction', 'linked', 'voided'],
			where: {
				direction: { eq: 'sales' as const },
				voided: { eq: false },
				...(range ? { ordered_on: { gte: range.from, lt: range.until } } : {})
			},
			order_by: [{ ordered_on: 'desc' }, { number: 'desc' }],
			limit: 500
		})
	);

	const costsRead = $derived(
		ctx.query.trade_lines({
			name: 'ledger_costs',
			omit: ['direction', 'kind'],
			where: {
				direction: { eq: 'sales' as const },
				kind: { eq: 'delivery' as const },
				...(range ? { order: { is: { ordered_on: { gte: range.from, lt: range.until } } } } : {})
			},
			limit: 500
		})
	);

	// 1 row = 1 calendar month (`200` months = 16+ years of purchase orders & import taxes)
	const dutiesRead = $derived(ctx.query.source_purchase_orders({ name: 'row', limit: 200 }));

	const settingsRead = $derived(
		view === 'payment'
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

	const commissionsRead = $derived(
		view === 'payment'
			? ctx.query.commission_lines({
					name: 'row',
					omit: [
						'statement',
						'period',
						'subject',
						'reason',
						'reference',
						'invoiced_on',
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
						status: { in: ['earned', 'adjustment'] },
						...(range
							? { order: { is: { ordered_on: { gte: range.from, lt: range.until } } } }
							: {})
					},
					limit: 500
				})
			: null
	);

	const interestRatePct = $derived(
		settingsRead?.current?.rows[0]?.financing_interest_rate_pct ?? '12.00'
	);
	const interestRateLabel = $derived(interestRatePct.replace(/\.00$/, ''));

	const costLines = $derived(
		(costsRead.current?.rows ?? []).map((c) => ({
			order_line: c.order_line,
			order: c.order?.id ?? null,
			quantity: c.quantity,
			unit: c.unit,
			cost_currency: c.cost_currency,
			cost: c.cost,
			margin: c.margin
		}))
	);

	const purchaseDuties = $derived(
		(dutiesRead.current?.rows ?? []).flatMap((p) =>
			p.entries.map((entry) => ({
				poNumber: entry.order_number,
				productSpec: entry.product_spec ?? null,
				orderedOn: entry.ordered_on,
				supplierName: entry.supplier_name ?? null,
				settlement: entry.settlement ?? null,
				unit: entry.unit ?? null,
				quantity: entry.quantity ?? null,
				currency: entry.currency ?? null,
				unitPrice: entry.unit_price ?? null,
				exchangeRate: entry.exchange_rate ?? null,
				amountBase: entry.amount_base ?? null,
				invoiceNumbers: entry.invoice_numbers ?? null,
				invoicedOn: entry.invoiced_on ?? null,
				invoiceAmount: entry.invoice_amount ?? null,
				netAmount: entry.net_amount ?? null,
				paidAmount: entry.paid_amount ?? null,
				paidOn: entry.paid_on ?? null,
				duty: entry.duty ?? null,
				importVat: entry.vat_amount ?? null,
				taxPaidOn: entry.tax_paid_on ?? null
			}))
		)
	);

	const mapOrder = (o: NonNullable<typeof ordersRead.current>['rows'][number]) => ({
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
		kingdee: o.kingdee
			? {
					status: o.kingdee.status,
					closed: o.kingdee.closed,
					exchange_rate: o.kingdee.exchange_rate
				}
			: null,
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
							product_category: l.product.category ?? null,
							product_brand: l.product.brand?.name ?? l.product.brand_en ?? null,
							unit: l.unit,
							quantity: l.quantity,
							unit_price: l.unit_price,
							tax_rate: l.tax_rate,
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
		transactions: o.transactions.map((tx) =>
			tx.kind === 'delivery'
				? { ...tx, kind: 'delivery' as const }
				: { ...tx, kind: 'invoice' as const }
		),
		source_payments: o.source_payments
	});

	const ledger = $derived.by(() => {
		if (!ordersRead.current) return null;
		return buildSalesContractLedger({
			orders: ordersRead.current.rows.map(mapOrder),
			costLines,
			purchaseDuties,
			commissionLines: commissionsRead?.current?.rows ?? [],
			financingInterestRatePct: interestRatePct,
			status: 'all'
		});
	});

	const formatNature = (nature: SalesContractRow['customerNature']): string | null =>
		nature === 'related'
			? ctx.t('reports.party.related')
			: nature === 'third_party'
				? ctx.t('reports.party.third_party')
				: null;

	const formatShipping = (mode: string | null): string | null => {
		if (!mode) return null;
		if (mode === 'domestic') return ctx.t('component.order_domestic');
		if (mode === 'foreign') return ctx.t('component.order_foreign');
		if (mode.startsWith('foreign:')) {
			const term = mode.slice('foreign:'.length);
			return `${ctx.t('component.order_foreign')} · ${term.toUpperCase()}`;
		}
		return mode;
	};

	type DisplayRow = Omit<SalesContractRow, 'customerNature' | 'shippingMode'> & {
		readonly customerNature: string | null;
		readonly shippingMode: string | null;
	};

	const displayRows = $derived<readonly DisplayRow[] | null>(
		ledger
			? ledger.rows.map((row) => ({
					...row,
					customerNature: formatNature(row.customerNature),
					shippingMode: formatShipping(row.shippingMode)
				}))
			: null
	);

	const failure = $derived(
		(
			ordersRead.error ??
			costsRead.error ??
			dutiesRead.error ??
			settingsRead?.error ??
			commissionsRead?.error
		)?.message ?? null
	);

	const fmtMoney = (value: string | null, currency: string) =>
		value === null
			? '—'
			: format({ kind: 'money', currency }, value, { locale: ctx.locale, currency });

	const dec2: Kind = { kind: 'decimal', scale: 2, optional: true };
	const dec3: Kind = { kind: 'decimal', scale: 3, optional: true };
	const intKind: Kind = { kind: 'int', optional: true };
	const dateKind: Kind = { kind: 'date', optional: true };

	// ── Exact 33 columns (A:AG) matching `salecontract` sheet 1:1 ──
	const saleContractExportColumns = $derived<readonly Col<DisplayRow>[]>([
		{ field: 'orderNumber', label: ctx.t('reports.ledger.cont_no') },
		{ field: 'orderedOn', label: ctx.t('reports.ledger.cont_date'), kind: dateKind },
		{ field: 'shippedOn', label: ctx.t('reports.ledger.shipped_on'), kind: dateKind },
		{ field: 'arrivedOn', label: ctx.t('models.order_groups.fields.arrived_on'), kind: dateKind },
		{ field: 'commodity', label: ctx.t('reports.ledger.commodity') },
		{ field: 'grade', label: ctx.t('reports.ledger.grade') },
		{ field: 'packaging', label: ctx.t('reports.ledger.packages') },
		{ field: 'qtyMt', label: ctx.t('reports.ledger.qty_mt'), kind: dec3, align: 'end' },
		{ field: 'customer', label: ctx.t('reports.ledger.customer') },
		{ field: 'customerNature', label: ctx.t('reports.ledger.nature') },
		{ field: 'customerPoNo', label: ctx.t('reports.ledger.customer_po_no') },
		{
			field: 'salesPriceRmb',
			label: ctx.t('reports.ledger.sales_price_rmb'),
			kind: dec2,
			align: 'end'
		},
		{ field: 'shippingMode', label: ctx.t('reports.ledger.shipping_mode') },
		{ field: 'paymentTerms', label: ctx.t('reports.ledger.payment_terms') },
		{
			field: 'salesTotalRmb',
			label: ctx.t('reports.ledger.sales_total'),
			kind: dec2,
			align: 'end'
		},
		{ field: 'estFxRate', label: ctx.t('reports.ledger.exchange_rate'), align: 'end' },
		{
			field: 'poExTaxUnitPrice',
			label: ctx.t('reports.ledger.po_ex_tax_price'),
			kind: dec2,
			align: 'end'
		},
		{
			field: 'estTaxInclPriceRmbMt',
			label: ctx.t('reports.ledger.est_tax_incl_price'),
			kind: dec2,
			align: 'end'
		},
		{ field: 'poTerms', label: ctx.t('reports.ledger.po_terms') },
		{ field: 'poTotalRmb', label: ctx.t('reports.ledger.po_total_rmb'), kind: dec2, align: 'end' },
		{ field: 'supplier', label: ctx.t('reports.ledger.supplier') },
		{ field: 'poNo', label: ctx.t('reports.ledger.po_no') },
		{ field: 'poContractNo', label: ctx.t('reports.ledger.po_contract_no') },
		{ field: 'poDate', label: ctx.t('reports.ledger.po_date'), kind: dateKind },
		{ field: 'taxPaidDate', label: ctx.t('reports.ledger.tax_paid_date_finance'), kind: dateKind },
		{
			field: 'systemDutyInclUnitPrice',
			label: ctx.t('reports.ledger.landed_unit_cost'),
			kind: dec2,
			align: 'end'
		},
		{ field: 'brand', label: ctx.t('reports.ledger.brand_maker') },
		{
			field: 'logisticsFee',
			label: ctx.t('reports.ledger.logistics_fee'),
			kind: dec2,
			align: 'end'
		},
		{
			field: 'otherFreight',
			label: ctx.t('reports.ledger.other_freight'),
			kind: dec2,
			align: 'end'
		},
		{
			field: 'estGrossProfit',
			label: ctx.t('reports.ledger.profit_logistics'),
			kind: dec2,
			align: 'end'
		},
		{
			field: 'financeGrossProfit',
			label: ctx.t('reports.ledger.gross_profit'),
			kind: dec2,
			align: 'end'
		},
		{ field: 'salesPic', label: ctx.t('reports.ledger.pic') },
		{ field: 'logPic', label: ctx.t('reports.ledger.log_pic') }
	]);

	const saleContractTableColumns = $derived<readonly Col<DisplayRow>[]>(
		saleContractExportColumns.map((col, idx) =>
			idx === 0 && typeof col !== 'string' ? { ...col, cell: orderLinkCell } : col
		)
	);

	// ── Exact 48 columns (A:AV) matching `payment` sheet 1:1 ──
	const paymentExportColumns = $derived<readonly Col<DisplayRow>[]>([
		{ field: 'orderNumber', label: ctx.t('reports.ledger.cont_no_compact') },
		{ field: 'shippedOn', label: ctx.t('reports.ledger.dispatch_date'), kind: dateKind },
		{ field: 'commodity', label: ctx.t('reports.ledger.commodity') },
		{ field: 'grade', label: ctx.t('reports.ledger.grade') },
		{ field: 'packaging', label: ctx.t('reports.ledger.packages') },
		{ field: 'qtyMt', label: ctx.t('reports.ledger.qty_mt'), kind: dec3, align: 'end' },
		{ field: 'customer', label: ctx.t('reports.ledger.customer') },
		{ field: 'customerNature', label: ctx.t('reports.ledger.customer_nature') },
		{ field: 'customerPoNo', label: ctx.t('reports.ledger.customer_po_no') },
		{
			field: 'salesPriceRmb',
			label: ctx.t('reports.ledger.sales_price_rmb'),
			kind: dec2,
			align: 'end'
		},
		{ field: 'shippingMode', label: ctx.t('reports.ledger.shipping_mode') },
		{ field: 'paymentTerms', label: ctx.t('reports.ledger.payment_terms') },
		{
			field: 'salesTotalRmb',
			label: ctx.t('reports.ledger.sales_total'),
			kind: dec2,
			align: 'end'
		},
		{ field: 'invoiceNo', label: ctx.t('reports.ledger.invoice_no') },
		{ field: 'invoiceDate', label: ctx.t('reports.trade.dated.invoice'), kind: dateKind },
		{
			field: 'receivableBalance',
			label: ctx.t('reports.ledger.receivable_balance'),
			kind: dec2,
			align: 'end'
		},
		{
			field: 'receivedAmount',
			label: ctx.t('reports.ledger.received_amount'),
			kind: dec2,
			align: 'end'
		},
		{ field: 'receiptDate', label: ctx.t('reports.ledger.receipt_date'), kind: dateKind },
		{
			field: 'acceptanceDiscountFee',
			label: ctx.t('models.orders.fields.acceptance_discount_fee'),
			kind: dec2,
			align: 'end'
		},
		{
			field: 'collectionDays',
			label: ctx.t('reports.ledger.collection_cycle'),
			kind: intKind,
			align: 'end'
		},
		{
			field: 'financingInterest',
			label: ctx.t('reports.ledger.financing_interest_pct', { rate: interestRateLabel }),
			kind: dec2,
			align: 'end'
		},
		{ field: 'inputInvoiceNo', label: ctx.t('reports.ledger.input_invoice_no') },
		{
			field: 'inputInvoiceDate',
			label: ctx.t('reports.ledger.input_invoice_date'),
			kind: dateKind
		},
		{
			field: 'taxOrInputInvoiceDate',
			label: ctx.t('reports.ledger.tax_or_input_invoice_date'),
			kind: dateKind
		},
		{
			field: 'financeFxRate',
			label: ctx.t('reports.ledger.finance_exchange_rate'),
			align: 'end'
		},
		{
			field: 'poExTaxUnitPrice',
			label: ctx.t('reports.ledger.po_ex_tax_price'),
			kind: dec2,
			align: 'end'
		},
		{
			field: 'estTaxInclPriceRmbMt',
			label: ctx.t('reports.ledger.est_tax_incl_price'),
			kind: dec2,
			align: 'end'
		},
		{ field: 'poTerms', label: ctx.t('reports.ledger.po_terms') },
		{ field: 'poTotalRmb', label: ctx.t('reports.ledger.po_total_rmb'), kind: dec2, align: 'end' },
		{ field: 'supplier', label: ctx.t('reports.ledger.supplier') },
		{ field: 'poNo', label: ctx.t('reports.ledger.po_no_dot') },
		{ field: 'poContractNo', label: ctx.t('reports.ledger.po_contract_no') },
		{
			field: 'poPayableDiff',
			label: ctx.t('reports.ledger.po_payable_diff'),
			kind: dec2,
			align: 'end'
		},
		{
			field: 'poPaidAmount',
			label: ctx.t('reports.ledger.po_paid_amount'),
			kind: dec2,
			align: 'end'
		},
		{ field: 'poPaidDate', label: ctx.t('reports.ledger.po_paid_date'), kind: dateKind },
		{ field: 'importPaidDate', label: ctx.t('reports.ledger.import_paid_date'), kind: dateKind },
		{
			field: 'poExTaxValue',
			label: ctx.t('reports.ledger.po_ex_tax_value'),
			kind: dec2,
			align: 'end'
		},
		{ field: 'customsDuty', label: ctx.t('reports.trade.duty'), kind: dec2, align: 'end' },
		{ field: 'inputVat', label: ctx.t('reports.ledger.input_vat'), kind: dec2, align: 'end' },
		{ field: 'orderedOn', label: ctx.t('reports.ledger.cont_date'), kind: dateKind },
		{ field: 'deliveryDate', label: ctx.t('reports.ledger.delivery_date'), kind: dateKind },
		{ field: 'salesPic', label: ctx.t('reports.ledger.sales_pic') },
		{ field: 'logPic', label: ctx.t('reports.ledger.log_pic') },
		{
			field: 'logisticsFee',
			label: ctx.t('reports.ledger.logistics_fee'),
			kind: dec2,
			align: 'end'
		},
		{
			field: 'otherFreight',
			label: ctx.t('reports.ledger.other_freight'),
			kind: dec2,
			align: 'end'
		},
		{
			field: 'estGrossProfit',
			label: ctx.t('reports.ledger.est_gross_profit'),
			kind: dec2,
			align: 'end'
		},
		{
			field: 'estGrossProfitPerMt',
			label: ctx.t('reports.ledger.est_gross_profit_per_mt'),
			kind: dec2,
			align: 'end'
		},
		{ field: 'commission', label: ctx.t('reports.ledger.commission'), kind: dec2, align: 'end' }
	]);

	const paymentTableColumns = $derived<readonly Col<DisplayRow>[]>(
		paymentExportColumns.map((col, idx) =>
			idx === 0 && typeof col !== 'string' ? { ...col, cell: orderLinkCell } : col
		)
	);

	// ── KPI totals strip ──
	const contractTotalLabels = $derived([
		ctx.t('reports.settlement.total_sales'),
		ctx.t('models.order_lines.fields.net'),
		ctx.t('reports.ledger.est_gross_profit'),
		ctx.t('reports.ledger.gross_profit')
	]);
	const contractTotals = $derived(
		ledger
			? ledger.totals.map((t) => ({
					key: t.currency,
					figures: [
						{
							label: ctx.t('reports.settlement.total_sales'),
							value: `${fmtMoney(t.salesTotal, t.currency)} (${t.lineCount})`
						},
						{
							label: ctx.t('models.order_lines.fields.net'),
							value: fmtMoney(t.salesNet, t.currency)
						},
						{
							label: ctx.t('reports.ledger.est_gross_profit'),
							value: fmtMoney(t.estGrossProfit, 'CNY')
						},
						{
							label: ctx.t('reports.ledger.gross_profit'),
							value: fmtMoney(t.financeGrossProfit, t.currency)
						}
					]
				}))
			: null
	);

	const paymentTotalLabels = $derived([
		ctx.t('reports.settlement.total_sales'),
		ctx.t('reports.ledger.received_amount'),
		ctx.t('reports.ledger.receivable_balance'),
		ctx.t('reports.ledger.est_gross_profit')
	]);
	const paymentTotals = $derived(
		ledger
			? ledger.totals.map((t) => ({
					key: t.currency,
					figures: [
						{
							label: ctx.t('reports.settlement.total_sales'),
							value: `${fmtMoney(t.salesTotal, t.currency)} (${t.lineCount})`
						},
						{
							label: ctx.t('reports.ledger.received_amount'),
							value: fmtMoney(t.receivedTotal, t.currency)
						},
						{
							label: ctx.t('reports.ledger.receivable_balance'),
							value: fmtMoney(t.receivableTotal, t.currency)
						},
						{
							label: ctx.t('reports.ledger.est_gross_profit'),
							value: fmtMoney(t.estGrossProfit, 'CNY')
						}
					]
				}))
			: null
	);

	const exportDay = $derived(untilInclusive ?? day.today);
</script>

{#snippet orderLinkCell({ row }: { row: DisplayRow })}
	<button
		type="button"
		class="underline decoration-dotted underline-offset-2 hover:text-brand"
		onclick={(event) => {
			event.stopPropagation();
			ctx.open('orders', row.orderId);
		}}
	>
		{row.orderNumber}
	</button>
{/snippet}

{#snippet viewControl()}
	<Combobox
		id="settlement-view"
		aria-label={ctx.t('reports.trade.view')}
		class="w-auto"
		searchable={false}
		value={view}
		options={[
			{ value: 'salecontract', label: ctx.t('reports.settlement.view.salecontract') },
			{ value: 'payment', label: ctx.t('reports.settlement.view.payment') }
		]}
		on_change={(next) => {
			if (next === 'salecontract' || next === 'payment') view = next;
		}}
	/>
{/snippet}

{#snippet periodControl()}
	<PeriodPicker
		{ctx}
		id="rep-settlement-period"
		label={ctx.t('component.period')}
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
				key: 'view',
				label: ctx.t('reports.trade.view'),
				active: view !== 'salecontract',
				snippet: viewControl
			},
			{
				key: 'period',
				label: ctx.t('component.period'),
				active: period.step !== 'month',
				snippet: periodControl
			}
		]}
	/>
{/snippet}

{#snippet contractSummary()}
	<ReportTotals rows={failure === null ? contractTotals : null} labels={contractTotalLabels} />
{/snippet}

{#snippet paymentSummary()}
	<ReportTotals rows={failure === null ? paymentTotals : null} labels={paymentTotalLabels} />
{/snippet}

<Bound size="fill" min_height="18rem">
	{#if view === 'salecontract'}
		<Table
			{ctx}
			of={displayRows ?? []}
			key="reports_contract_settlement_orders"
			columns={saleContractTableColumns}
			selection_matrix_aggregation={{
				salesTotalRmb: sum_money(ctx.t('reports.ledger.sales_total')),
				estGrossProfit: sum_money(ctx.t('reports.ledger.est_gross_profit')),
				financeGrossProfit: sum_money(ctx.t('reports.ledger.gross_profit'))
			}}
			on_open={(row) => ctx.open('orders', row.orderId)}
			toolbar={{
				title: false,
				trailing: scopeBar,
				description: ctx.t('reports.settlement.about.salecontract'),
				new: false,
				export: true,
				actions: exportAction(
					ctx.t('component.export_xlsx'),
					'salecontract',
					exportDay,
					saleContractExportColumns,
					displayRows
				)
			}}
			summary={contractSummary}
		>
			{#snippet empty()}
				<ListState
					{ctx}
					{failure}
					loading={!displayRows}
					title={ctx.t('reports.settlement.empty.salecontract')}
				/>
			{/snippet}
		</Table>
	{:else}
		<Table
			{ctx}
			of={displayRows ?? []}
			key="reports_contract_settlement_payments"
			columns={paymentTableColumns}
			selection_matrix_aggregation={{
				salesTotalRmb: sum_money(ctx.t('reports.ledger.sales_total')),
				receivedAmount: sum_money(ctx.t('reports.ledger.received_amount')),
				receivableBalance: sum_money(ctx.t('reports.ledger.receivable_balance')),
				estGrossProfit: sum_money(ctx.t('reports.ledger.est_gross_profit'))
			}}
			on_open={(row) => ctx.open('orders', row.orderId)}
			toolbar={{
				title: false,
				trailing: scopeBar,
				description: ctx.t('reports.settlement.about.payment'),
				new: false,
				export: true,
				actions: exportAction(
					ctx.t('component.export_xlsx'),
					'payment',
					exportDay,
					paymentExportColumns,
					displayRows
				)
			}}
			summary={paymentSummary}
		>
			{#snippet empty()}
				<ListState
					{ctx}
					{failure}
					loading={!displayRows}
					title={ctx.t('reports.settlement.empty.payment')}
				/>
			{/snippet}
		</Table>
	{/if}
</Bound>
