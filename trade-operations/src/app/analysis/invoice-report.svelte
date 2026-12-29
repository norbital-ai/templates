<script lang="ts">
	// Finance Invoices & Contract-to-Settlement Master Ledger under Analysis.
	// - "Invoices" view lists all sales/purchase invoices with payment status, collection days, and overdue totals.
	// - "Contract & Settlement" view neatly organizes Sales Contract, Receivables, Linked Purchase & Tax, and
	//   Finance Gross Profit columns (and exports the full master workbook to Excel).
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Combobox,
		InputGroup,
		InputGroupLabel,
		Table,
		format,
		label,
		open_record,
		sum_money,
		type Col,
		type Kind
	} from '@norbital-ai/ui';
	import { Bound, Stack } from '@norbital-ai/ui/layout';
	import { periodRange, type Period } from '../../service/period/+service.js';
	import {
		buildContractSettlementLedger,
		buildInvoiceReport,
		type ContractSettlementRow,
		type InvoiceDirectionFilter,
		type InvoiceReportRow,
		type InvoiceStatusFilter
	} from '../../service/invoice_report/+service.js';
	import { displayUnit } from '../../service/quantities/+service.js';
	import ListState from '../../lib/ui/list-state.svelte';
	import PeriodPicker from '../../lib/ui/period-picker.svelte';
	import Quantity from '../../lib/ui/quantity.svelte';
	import ReportScope from '../../lib/ui/report-scope.svelte';
	import ReportTotals from '../../lib/ui/report-totals.svelte';
	import { exportAction } from '../../lib/xlsx.js';

	let { ctx }: { ctx: PageContext } = $props();
	const day = ctx.clock('day');

	type ViewMode = 'invoices' | 'ledger';
	type LedgerFocus = 'overview' | 'receivables' | 'purchase' | 'margin';

	let view = $state<ViewMode>('invoices');
	let focus = $state<LedgerFocus>('overview');
	let period = $state.raw<Period>({ step: 'month', on: null });
	let direction = $state<InvoiceDirectionFilter>('all');
	let status = $state<InvoiceStatusFilter>('all');

	const range = $derived(periodRange(period, day.today));
	const untilInclusive = $derived(range ? PlainDate.addDays(range.until, -1) : null);

	// ── Invoices view queries (parallel, bounded) ──
	const invoicesRead = $derived(
		view === 'invoices'
			? ctx.query.transactions({
					name: 'default',
					omit: ['items', 'source', 'erp_id', 'employee'],
					where: {
						kind: { eq: 'invoice' },
						...(range ? { issued_on: { gte: range.from, lt: range.until } } : {})
					},
					order_by: [{ issued_on: 'desc' }, { reference: 'desc' }],
					limit: 500
				})
			: null
	);
	const invoicePaymentsRead = $derived(
		view === 'invoices' && ctx.catalog?.source_payments
			? ctx.query.source_payments({
					name: 'row',
					omit: ['external_code', 'reference', 'offset_against', 'allocations', 'source', 'order'],
					where: { active: { eq: true }, invoice: { is_null: false } },
					order_by: [{ settled_on: 'desc' }],
					limit: 500
				})
			: null
	);

	// ── Contract & Settlement Ledger queries (parallel, bounded) ──
	const ledgerOrdersRead = $derived(
		view === 'ledger'
			? ctx.query.orders({
					name: 'ledger',
					as_of: 'approved',
					omit: ['direction', 'linked', 'voided'],
					where: {
						direction: { eq: 'sales' },
						linked: { eq: true },
						voided: { eq: false },
						...(range ? { ordered_on: { gte: range.from, lt: range.until } } : {})
					},
					order_by: [{ ordered_on: 'desc' }, { number: 'desc' }],
					limit: 500
				})
			: null
	);
	const ledgerPaymentsRead = $derived(
		view === 'ledger' && ctx.catalog?.source_payments
			? ctx.query.source_payments({
					name: 'row',
					omit: ['external_code', 'reference', 'offset_against', 'allocations', 'source', 'order'],
					where: { active: { eq: true }, invoice: { is_null: false } },
					order_by: [{ settled_on: 'desc' }],
					limit: 500
				})
			: null
	);
	const ledgerCostsRead = $derived(
		view === 'ledger' && ctx.catalog?.trade_lines
			? ctx.query.trade_lines({
					name: 'row',
					omit: [
						'source',
						'external_code',
						'reference',
						'dated_on',
						'party',
						'product',
						'lot_number',
						'currency',
						'net',
						'tax'
					],
					where: {
						direction: { eq: 'sales' },
						kind: { eq: 'delivery' },
						...(range
							? { order: { is: { ordered_on: { gte: range.from, lt: range.until } } } }
							: {})
					},
					limit: 500
				})
			: null
	);
	const ledgerDutyRead = $derived(
		view === 'ledger' && ctx.catalog?.source_purchase_orders
			? ctx.query.source_purchase_orders({
					name: 'row',
					limit: 200
				})
			: null
	);
	const ledgerSettingsRead = $derived(
		view === 'ledger' && ctx.catalog?.commercial_settings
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
	const ledgerCommissionRead = $derived(
		view === 'ledger' && ctx.catalog?.commission_lines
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

	// ── Computed reports ──
	const invoiceReport = $derived(
		invoicesRead?.current && (!invoicePaymentsRead || invoicePaymentsRead.current)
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
					payments: invoicePaymentsRead?.current?.rows ?? [],
					today: day.today,
					direction,
					status
				})
			: null
	);

	const ledgerReport = $derived.by(() => {
		if (view !== 'ledger' || !ledgerOrdersRead?.current) return null;
		if (ledgerPaymentsRead && !ledgerPaymentsRead.current) return null;
		if (ledgerCostsRead && !ledgerCostsRead.current) return null;
		if (ledgerDutyRead && !ledgerDutyRead.current) return null;
		if (ledgerSettingsRead && !ledgerSettingsRead.current) return null;
		if (ledgerCommissionRead && !ledgerCommissionRead.current) return null;
		const duties = (ledgerDutyRead?.current?.rows ?? []).flatMap((p) =>
			p.entries.map((e) => ({
				poNumber: e.order_number,
				duty: e.duty ?? null,
				importVat: e.vat_amount ?? null,
				taxPaidOn: e.tax_paid_on ?? null
			}))
		);
		const interestRate =
			ledgerSettingsRead?.current?.rows[0]?.financing_interest_rate_pct ?? '12.00';
		return buildContractSettlementLedger({
			orders: ledgerOrdersRead.current.rows.map((o) => ({
				id: o.id,
				number: o.number,
				direction: 'sales' as const,
				ordered_on: o.ordered_on,
				estimated_delivery_date: o.estimated_delivery_date,
				currency: o.currency,
				party_order_no: o.party_order_no,
				owner_name: o.owner_name,
				logistics_fee: o.logistics_fee,
				other_freight: o.other_freight,
				acceptance_discount_fee: o.acceptance_discount_fee,
				trade: o.trade,
				kingdee: o.kingdee,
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
									net: l.net,
									tax: l.tax,
									total: l.total,
									packaging: l.packaging,
									group: l.group,
									product_detail: l.product,
									purchase_order_no: l.purchase_order_no,
									purchase_order: l.purchase_order,
									purchase_order_line: l.purchase_order_line
								}
							]
						: []
				),
				transactions: o.transactions
			})),
			payments: ledgerPaymentsRead?.current?.rows ?? [],
			costLines: ledgerCostsRead?.current?.rows ?? [],
			purchaseDuties: duties,
			commissionLines: ledgerCommissionRead?.current?.rows ?? [],
			financingInterestRatePct: interestRate
		});
	});

	const failure = $derived(
		view === 'invoices'
			? ((invoicesRead?.error ?? invoicePaymentsRead?.error)?.message ?? null)
			: ((
					ledgerOrdersRead?.error ??
					ledgerPaymentsRead?.error ??
					ledgerCostsRead?.error ??
					ledgerDutyRead?.error ??
					ledgerSettingsRead?.error ??
					ledgerCommissionRead?.error
				)?.message ?? null)
	);

	const fmtMoney = (value: string | null, currency: string) =>
		value === null
			? '—'
			: format({ kind: 'money', currency }, value, { locale: ctx.locale, currency });

	const invoiceTotalLabels = $derived([
		ctx.t('reports.invoices.total_invoiced'),
		ctx.t('reports.invoices.total_settled'),
		ctx.t('reports.invoices.total_open'),
		ctx.t('reports.invoices.total_overdue')
	]);
	const invoiceTotals = $derived(
		invoiceReport
			? invoiceReport.totals.map((t) => ({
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

	const ledgerTotalLabels = $derived([
		ctx.t('reports.ledger.sales_total'),
		ctx.t('reports.ledger.received_total'),
		ctx.t('reports.ledger.receivable_total'),
		ctx.t('reports.ledger.gross_profit')
	]);
	const ledgerTotals = $derived(
		ledgerReport
			? ledgerReport.totals.map((t) => ({
					key: t.currency,
					figures: [
						{
							label: ctx.t('reports.ledger.sales_total'),
							value: `${fmtMoney(t.salesTotal, t.currency)} (${t.lineCount})`
						},
						{
							label: ctx.t('reports.ledger.received_total'),
							value: fmtMoney(t.receivedTotal, t.currency)
						},
						{
							label: ctx.t('reports.ledger.receivable_total'),
							value: fmtMoney(t.receivableTotal, t.currency)
						},
						{
							label: ctx.t('reports.ledger.gross_profit'),
							value: t.grossProfitTotal
								? fmtMoney(t.grossProfitTotal, t.costCurrency ?? t.currency)
								: '—'
						}
					]
				}))
			: null
	);

	const moneyKind: Kind = { kind: 'money', currency: 'currency', optional: true };
	const salesMoney: Kind = { kind: 'money', currency: 'salesCurrency', optional: true };
	const poMoney: Kind = { kind: 'money', currency: 'poCurrency', optional: true };
	const costMoney: Kind = { kind: 'money', currency: 'costCurrency', optional: true };
	const commMoney: Kind = { kind: 'money', currency: 'commissionCurrency', optional: true };
	const baseDecimal: Kind = { kind: 'decimal', scale: 2, optional: true };
	const dateKind: Kind = { kind: 'date', optional: true };

	const invoiceColumns = $derived<readonly Col<InvoiceReportRow>[]>([
		{ field: 'reference', label: label(ctx, 'transactions', 'reference') },
		{
			field: 'direction',
			label: ctx.t('models.orders.fields.direction'),
			cell: directionCell
		},
		{ field: 'orderNumber', label: ctx.t('cover.column.order') },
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

	// All unified columns (zero duplicates) for full Excel export of the Contract & Settlement Master Ledger.
	const allLedgerColumns = $derived<readonly Col<ContractSettlementRow>[]>([
		{ field: 'contNo', label: ctx.t('reports.ledger.cont_no') },
		{ field: 'contDate', label: ctx.t('reports.ledger.cont_date'), kind: dateKind },
		{ field: 'shippedOn', label: ctx.t('reports.ledger.shipped_on'), kind: dateKind },
		{ field: 'arrivedOn', label: ctx.t('models.order_groups.fields.arrived_on'), kind: dateKind },
		{ field: 'deliveryDate', label: ctx.t('reports.ledger.delivery_date'), kind: dateKind },
		{ field: 'commodity', label: ctx.t('models.products.fields.category') },
		{ field: 'grade', label: ctx.t('reports.ledger.grade') },
		{ field: 'brand', label: ctx.t('models.products.fields.brand') },
		{ field: 'packaging', label: ctx.t('models.order_lines.fields.packaging') },
		{
			field: 'qtyDisplay',
			label: ctx.t('cover.column.quantity'),
			kind: { kind: 'decimal', scale: 3, optional: true },
			align: 'end',
			cell: ledgerQtyCell
		},
		{ field: 'customer', label: ctx.t('reports.trade.party.sales') },
		{ field: 'customerNature', label: ctx.t('reports.party.relation'), cell: natureCell },
		{ field: 'customerPoNo', label: ctx.t('component.party_order_no_sales') },
		{
			field: 'salesUnitPrice',
			label: ctx.t('models.order_lines.fields.unit_price'),
			kind: salesMoney,
			align: 'end'
		},
		{ field: 'shippingMode', label: ctx.t('reports.ledger.shipping_mode'), cell: shippingCell },
		{ field: 'paymentTerms', label: ctx.t('models.orders.fields.payment_terms') },
		{
			field: 'salesTotal',
			label: ctx.t('reports.ledger.sales_total'),
			kind: salesMoney,
			align: 'end'
		},
		{ field: 'invoiceNo', label: ctx.t('reports.trade.document.invoice') },
		{ field: 'invoiceDate', label: ctx.t('reports.trade.dated.invoice'), kind: dateKind },
		{
			field: 'receivableBalance',
			label: ctx.t('reports.ledger.receivable_total'),
			kind: salesMoney,
			align: 'end'
		},
		{
			field: 'receivedAmount',
			label: ctx.t('reports.ledger.received_total'),
			kind: salesMoney,
			align: 'end'
		},
		{ field: 'receiptDate', label: ctx.t('reports.invoices.paid_on'), kind: dateKind },
		{
			field: 'acceptanceDiscountFee',
			label: ctx.t('models.orders.fields.acceptance_discount_fee'),
			kind: baseDecimal,
			align: 'end'
		},
		{
			field: 'collectionDays',
			label: ctx.t('reports.invoices.collection_days'),
			kind: { kind: 'int', optional: true },
			align: 'end'
		},
		{
			field: 'financingInterest',
			label: ctx.t('reports.ledger.financing_interest'),
			kind: salesMoney,
			align: 'end'
		},
		{ field: 'supplier', label: ctx.t('reports.trade.party.purchasing') },
		{ field: 'poNo', label: ctx.t('models.order_lines.fields.purchase_order_no') },
		{ field: 'poContractNo', label: ctx.t('component.party_order_no_purchasing') },
		{ field: 'poDate', label: ctx.t('orders.po_link.date'), kind: dateKind },
		{ field: 'poExchangeRate', label: ctx.t('reports.ledger.exchange_rate') },
		{ field: 'estFxRate', label: ctx.t('models.orders.fields.estimated_fx_rate') },
		{
			field: 'poUnitPrice',
			label: ctx.t('reports.ledger.po_ex_tax_price'),
			kind: poMoney,
			align: 'end'
		},
		{
			field: 'estTaxInclUnitPriceRmb',
			label: ctx.t('reports.ledger.est_tax_incl_price'),
			kind: baseDecimal,
			align: 'end'
		},
		{ field: 'poTerms', label: ctx.t('reports.ledger.po_terms') },
		{
			field: 'poExTaxValue',
			label: ctx.t('reports.ledger.po_ex_tax'),
			kind: poMoney,
			align: 'end'
		},
		{ field: 'poTotal', label: ctx.t('reports.ledger.po_total'), kind: poMoney, align: 'end' },
		{ field: 'inputInvoiceNo', label: ctx.t('reports.ledger.input_invoice_no') },
		{
			field: 'inputInvoiceDate',
			label: ctx.t('reports.ledger.input_invoice_date'),
			kind: dateKind
		},
		{ field: 'taxPaidDate', label: ctx.t('reports.ledger.tax_paid_date'), kind: dateKind },
		{
			field: 'customsDuty',
			label: ctx.t('reports.trade.duty'),
			kind: baseDecimal,
			align: 'end'
		},
		{
			field: 'inputVat',
			label: ctx.t('reports.trade.import_vat'),
			kind: baseDecimal,
			align: 'end'
		},
		{
			field: 'poPaidAmount',
			label: ctx.t('reports.ledger.po_paid'),
			kind: poMoney,
			align: 'end'
		},
		{
			field: 'poPayableBalance',
			label: ctx.t('reports.ledger.po_payable'),
			kind: poMoney,
			align: 'end'
		},
		{ field: 'poPaidDate', label: ctx.t('reports.ledger.po_paid_date'), kind: dateKind },
		{
			field: 'logisticsFee',
			label: ctx.t('models.orders.fields.logistics_fee'),
			kind: baseDecimal,
			align: 'end'
		},
		{
			field: 'otherFreight',
			label: ctx.t('models.orders.fields.other_freight'),
			kind: baseDecimal,
			align: 'end'
		},
		{
			field: 'estGrossProfit',
			label: ctx.t('reports.ledger.est_gross_profit'),
			kind: baseDecimal,
			align: 'end'
		},
		{
			field: 'estGrossProfitPerUnit',
			label: ctx.t('reports.ledger.est_gross_profit_per_unit'),
			kind: baseDecimal,
			align: 'end'
		},
		{
			field: 'landedUnitCost',
			label: ctx.t('reports.ledger.landed_unit_cost'),
			kind: costMoney,
			align: 'end'
		},
		{
			field: 'grossProfit',
			label: ctx.t('reports.ledger.gross_profit'),
			kind: costMoney,
			align: 'end'
		},
		{
			field: 'grossProfitPerUnit',
			label: ctx.t('reports.ledger.gross_profit_per_unit'),
			kind: costMoney,
			align: 'end'
		},
		{
			field: 'commission',
			label: ctx.t('component.commission'),
			kind: commMoney,
			align: 'end'
		},
		{ field: 'salesPic', label: ctx.t('models.orders.fields.owner') },
		{ field: 'logPic', label: ctx.t('models.orders.fields.logistics_handler') }
	]);

	// Focused interactive column groups so desktop & phone tables remain clean and scannable without overlap.
	const focusFields: Readonly<Record<LedgerFocus, readonly string[]>> = {
		overview: [
			'contNo',
			'contDate',
			'customer',
			'customerNature',
			'customerPoNo',
			'commodity',
			'grade',
			'brand',
			'packaging',
			'qtyDisplay',
			'salesUnitPrice',
			'shippingMode',
			'salesTotal',
			'poNo',
			'poDate',
			'salesPic',
			'logPic'
		],
		receivables: [
			'contNo',
			'customer',
			'shippedOn',
			'arrivedOn',
			'deliveryDate',
			'paymentTerms',
			'salesTotal',
			'invoiceNo',
			'invoiceDate',
			'receivedAmount',
			'receiptDate',
			'receivableBalance',
			'acceptanceDiscountFee',
			'collectionDays',
			'financingInterest'
		],
		purchase: [
			'contNo',
			'grade',
			'supplier',
			'poNo',
			'poContractNo',
			'poDate',
			'poExchangeRate',
			'estFxRate',
			'poUnitPrice',
			'estTaxInclUnitPriceRmb',
			'poTerms',
			'poExTaxValue',
			'poTotal',
			'inputInvoiceNo',
			'inputInvoiceDate',
			'taxPaidDate',
			'customsDuty',
			'inputVat',
			'poPaidAmount',
			'poPayableBalance',
			'poPaidDate'
		],
		margin: [
			'contNo',
			'customer',
			'grade',
			'qtyDisplay',
			'salesTotal',
			'poNo',
			'poTotal',
			'landedUnitCost',
			'logisticsFee',
			'otherFreight',
			'estGrossProfit',
			'estGrossProfitPerUnit',
			'grossProfit',
			'grossProfitPerUnit',
			'commission',
			'salesPic'
		]
	};

	const visibleLedgerColumns = $derived(
		allLedgerColumns.filter((col) =>
			focusFields[focus].includes(typeof col === 'string' ? col : col.field)
		)
	);
</script>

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

{#snippet ledgerQtyCell({ row }: { row: ContractSettlementRow })}
	<Quantity {ctx} value={row.qtyDisplay} unit={displayUnit(row.unit, ctx.locale) || row.unit} />
{/snippet}

{#snippet natureCell({ row }: { row: ContractSettlementRow })}
	<Badge variant="outline">
		{ctx.t(
			row.customerNature === 'related' ? 'reports.party.related' : 'reports.party.third_party'
		)}
	</Badge>
{/snippet}

{#snippet shippingCell({ row }: { row: ContractSettlementRow })}
	{#if row.shippingMode.startsWith('foreign:')}
		{row.shippingMode.slice(8).toUpperCase()}
	{:else}
		{ctx.t(row.shippingMode === 'foreign' ? 'component.order_foreign' : 'component.order_domestic')}
	{/if}
{/snippet}

<Stack size="fill" gap="sm">
	<ReportScope
		label={ctx.t('reports.scope.filters')}
		title={ctx.t(view === 'invoices' ? 'reports.invoices.title' : 'reports.ledger.title')}
	>
		<InputGroup label={ctx.t('reports.trade.view')} for="fin-report-view">
			<Combobox
				id="fin-report-view"
				searchable={false}
				value={view}
				options={[
					{ value: 'invoices', label: ctx.t('reports.invoices.view_invoices') },
					{ value: 'ledger', label: ctx.t('reports.invoices.view_ledger') }
				]}
				on_change={(next) => {
					if (next === 'invoices' || next === 'ledger') view = next;
				}}
			/>
			{#if view === 'invoices'}
				<InputGroupLabel for="inv-dir">{ctx.t('models.orders.fields.direction')}</InputGroupLabel>
				<Combobox
					id="inv-dir"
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
				<InputGroupLabel for="inv-status">{label(ctx, 'transactions', 'status')}</InputGroupLabel>
				<Combobox
					id="inv-status"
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
			{:else}
				<InputGroupLabel for="ledger-focus">{ctx.t('reports.ledger.columns_group')}</InputGroupLabel
				>
				<Combobox
					id="ledger-focus"
					searchable={false}
					value={focus}
					options={(['overview', 'receivables', 'purchase', 'margin'] as const).map((v) => ({
						value: v,
						label: ctx.t(`reports.ledger.group.${v}`)
					}))}
					on_change={(next) => {
						if (
							next === 'overview' ||
							next === 'receivables' ||
							next === 'purchase' ||
							next === 'margin'
						) {
							focus = next;
						}
					}}
				/>
			{/if}
		</InputGroup>
		<PeriodPicker
			{ctx}
			id="fin-invoices-period"
			label={ctx.t(
				view === 'invoices'
					? 'models.transactions.fields.issued_on'
					: 'models.orders.fields.ordered_on'
			)}
			{period}
			paginate={false}
			on_change={(next) => (period = next)}
		/>
	</ReportScope>

	{#if view === 'invoices'}
		<ReportTotals rows={failure === null ? invoiceTotals : null} labels={invoiceTotalLabels} />
		<Bound size="fill" min_height="18rem">
			<Table
				{ctx}
				of={invoiceReport?.rows ?? []}
				key="finance_invoices_report"
				columns={invoiceColumns}
				selection_matrix_aggregation={{
					total: sum_money(label(ctx, 'transactions', 'total')),
					settled: sum_money(ctx.t('reports.invoices.settled')),
					open: sum_money(ctx.t('reports.invoices.open'))
				}}
				on_open={(row) => {
					if (row.orderId) open_record('orders', row.orderId);
				}}
				toolbar={{
					title: false,
					description: ctx.t('reports.invoices.description'),
					new: false,
					export: true,
					actions: exportAction(
						ctx.t('reports.export_all'),
						'invoices',
						untilInclusive ?? day.today,
						invoiceColumns,
						invoiceReport?.rows ?? null
					)
				}}
			>
				{#snippet empty()}
					<ListState
						{ctx}
						{failure}
						loading={!invoiceReport}
						title={ctx.t('reports.invoices.empty')}
					/>
				{/snippet}
			</Table>
		</Bound>
	{:else}
		<ReportTotals rows={failure === null ? ledgerTotals : null} labels={ledgerTotalLabels} />
		<Bound size="fill" min_height="18rem">
			<Table
				{ctx}
				of={ledgerReport?.rows ?? []}
				key={`finance_contract_ledger_${focus}`}
				columns={visibleLedgerColumns}
				on_open={(row) => open_record('orders', row.orderId)}
				toolbar={{
					title: false,
					description: ctx.t('reports.ledger.description'),
					new: false,
					export: true,
					actions: exportAction(
						ctx.t('reports.ledger.export_full'),
						'contract-settlement-ledger',
						untilInclusive ?? day.today,
						allLedgerColumns,
						ledgerReport?.rows ?? null
					)
				}}
			>
				{#snippet empty()}
					<ListState
						{ctx}
						{failure}
						loading={!ledgerReport}
						title={ctx.t('reports.ledger.empty')}
					/>
				{/snippet}
			</Table>
		</Bound>
	{/if}
</Stack>
