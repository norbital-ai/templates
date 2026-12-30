<script lang="ts">
	// Reports → Contract settlement:
	// - "Sales contracts" view (1 row = 1 sales order line): order-to-delivery deal margin, linked PO,
	//   customs duty, input VAT, landed cost, gross profit, and gross margin %.
	// - "Invoiced settlement" view (1 row = 1 sales invoice or linked credit note): contract-to-cash,
	//   settled/open balances, collection cycle, financing interest, duty/VAT, gross profit, net margin, and commission.
	// Policy-gated via `reports/+app.ts` to Managers, Finance, and Admin (zero price/margin leak to Logistics).
	import { PlainDate } from '@norbital-ai/fuselage';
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
	import { Bound, Inline } from '@norbital-ai/ui/layout';
	import { periodRange, type Period } from '../../service/period/+service.js';
	import {
		buildInvoiceReport,
		buildSalesContractLedger,
		type InvoiceEnrichmentBundle,
		type InvoiceReportRow,
		type SalesContractRow
	} from '../../service/invoice_report/+service.js';
	import { displayUnit } from '../../service/quantities/+service.js';
	import ListState from '../../lib/ui/list-state.svelte';
	import PeriodPicker from '../../lib/ui/period-picker.svelte';
	import ReportScope from '../../lib/ui/report-scope.svelte';
	import ReportTotals from '../../lib/ui/report-totals.svelte';
	import { downloadWorkbook, reportColumnsToXlsx, xlsxWorkbook } from '../../lib/xlsx.js';

	let { ctx }: { ctx: AppPageContext<'reports', 'overview'> } = $props();
	const day = ctx.clock('day');

	type ViewKind = 'salecontract' | 'payment';
	let view = $state<ViewKind>('salecontract');
	let period = $state.raw<Period>({ step: 'month', on: null });

	const range = $derived(periodRange(period, day.today));
	const untilInclusive = $derived(range ? PlainDate.addDays(range.until, -1) : null);

	// ── Parallel 1-RTT reads (zero waterfalls) ──
	const ordersRead = $derived(
		ctx.query.orders({
			name: 'ledger',
			as_of: 'approved',
			omit: ['direction', 'linked', 'voided'],
			where: {
				direction: { eq: 'sales' as const },
				voided: { eq: false },
				...(view === 'salecontract' && range
					? { ordered_on: { gte: range.from, lt: range.until } }
					: {})
			},
			order_by: [{ ordered_on: 'desc' }, { number: 'desc' }],
			limit: 500
		})
	);

	const invoicesRead = $derived(
		view === 'payment'
			? ctx.query.transactions({
					name: 'invoice_list',
					where: {
						kind: { eq: 'invoice' as const },
						order: { is: { direction: { eq: 'sales' as const } } },
						...(range ? { issued_on: { gte: range.from, lt: range.until } } : {})
					},
					order_by: [{ issued_on: 'desc' }, { reference: 'desc' }],
					limit: 500
				})
			: null
	);
	const paymentsRead = $derived(
		view === 'payment'
			? ctx.query.source_payments({
					name: 'row',
					omit: ['external_code', 'offset_against', 'allocations', 'source', 'order'],
					where: { active: { eq: true }, invoice: { is_null: false } },
					order_by: [{ settled_on: 'desc' }],
					limit: 500
				})
			: null
	);

	const costsRead = $derived(
		ctx.query.trade_lines({
			name: 'ledger_costs',
			omit: ['direction', 'kind'],
			where: {
				direction: { eq: 'sales' as const },
				kind: { eq: 'delivery' as const },
				...(view === 'salecontract' && range
					? { order: { is: { ordered_on: { gte: range.from, lt: range.until } } } }
					: {})
			},
			limit: 500
		})
	);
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
					where: { status: { in: ['earned', 'adjustment'] } },
					limit: 500
				})
			: null
	);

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

	const contractLedger = $derived(
		view === 'salecontract' && ordersRead.current
			? buildSalesContractLedger({
					orders: ordersRead.current.rows.map(mapOrder),
					costLines,
					purchaseDuties,
					status: 'all'
				})
			: null
	);

	const paymentReport = $derived.by(() => {
		if (view !== 'payment' || !invoicesRead?.current || !paymentsRead?.current) return null;
		const enrichment: InvoiceEnrichmentBundle | null = ordersRead.current
			? {
					orders: ordersRead.current.rows.map(mapOrder),
					costLines,
					purchaseDuties,
					commissionLines: commissionsRead?.current?.rows ?? [],
					financingInterestRatePct:
						settingsRead?.current?.rows[0]?.financing_interest_rate_pct ?? '12.00'
				}
			: null;
		return buildInvoiceReport({
			transactions: invoicesRead.current.rows.map((tx) => ({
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
			payments: paymentsRead.current.rows,
			today: day.today,
			direction: 'sales',
			status: 'all',
			enrichment
		});
	});

	const failure = $derived(
		(
			ordersRead.error ??
			invoicesRead?.error ??
			paymentsRead?.error ??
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

	const moneyKind: Kind = { kind: 'money', currency: 'currency', optional: true };
	const costMoneyKind: Kind = { kind: 'money', currency: 'costCurrency', optional: true };
	const commMoneyKind: Kind = { kind: 'money', currency: 'commissionCurrency', optional: true };
	const decKind: Kind = { kind: 'decimal', scale: 2, optional: true };
	const dateKind: Kind = { kind: 'date', optional: true };

	// ── Columns: Sales contracts ──
	const contractColumns = $derived<readonly Col<SalesContractRow>[]>([
		{ field: 'orderNumber', label: ctx.t('cover.column.order'), cell: contractOrderCell },
		{ field: 'orderedOn', label: ctx.t('models.orders.fields.ordered_on'), kind: dateKind },
		{ field: 'partyName', label: ctx.t('models.orders.fields.party') },
		{ field: 'ownerName', hide: 'narrow', label: ctx.t('models.orders.fields.owner') },
		{ field: 'productName', label: ctx.t('cover.column.product') },
		{ field: 'quantity', label: ctx.t('cover.column.quantity'), align: 'end', cell: qtyCell },
		{
			field: 'shippedQuantity',
			hide: 'narrow',
			label: ctx.t('reports.salecontract.shipped'),
			align: 'end'
		},
		{
			field: 'openQuantity',
			hide: 'narrow',
			label: ctx.t('reports.salecontract.open_qty'),
			align: 'end'
		},
		{
			field: 'unitPrice',
			hide: 'narrow',
			label: ctx.t('models.order_lines.fields.unit_price'),
			kind: moneyKind,
			align: 'end'
		},
		{
			field: 'salesNet',
			hide: 'narrow',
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
		{ field: 'poNo', hide: 'narrow', label: ctx.t('models.order_lines.fields.purchase_order_no') },
		{ field: 'supplier', hide: 'narrow', label: ctx.t('reports.trade.party.purchasing') },
		{
			field: 'customsDuty',
			hide: 'narrow',
			label: ctx.t('reports.trade.duty'),
			kind: decKind,
			align: 'end'
		},
		{
			field: 'inputVat',
			hide: 'narrow',
			label: ctx.t('reports.trade.import_vat'),
			kind: decKind,
			align: 'end'
		},
		{
			field: 'landedCost',
			hide: 'narrow',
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
			field: 'grossMarginPct',
			hide: 'narrow',
			label: ctx.t('reports.salecontract.margin_pct'),
			align: 'end',
			cell: marginCell
		}
	]);

	const contractExportColumns = $derived<readonly Col<SalesContractRow>[]>([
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

	// ── Columns: Invoiced settlement ──
	const paymentColumns = $derived<readonly Col<InvoiceReportRow>[]>([
		{ field: 'reference', label: label(ctx, 'transactions', 'reference'), cell: refCell },
		{ field: 'orderNumber', label: ctx.t('cover.column.order'), cell: invoiceOrderCell },
		{ field: 'partyName', label: ctx.t('models.orders.fields.party') },
		{ field: 'ownerName', hide: 'narrow', label: ctx.t('models.orders.fields.owner') },
		{ field: 'issuedOn', label: ctx.t('models.transactions.fields.issued_on'), kind: dateKind },
		{ field: 'dueOn', label: ctx.t('models.transactions.fields.due_on'), kind: dateKind },
		{ field: 'invoiceStatus', label: label(ctx, 'transactions', 'status'), cell: invStatusCell },
		{
			field: 'total',
			label: label(ctx, 'transactions', 'total'),
			kind: moneyKind,
			align: 'end',
			cell: totalCell
		},
		{
			field: 'settled',
			hide: 'narrow',
			label: ctx.t('reports.invoices.settled'),
			kind: moneyKind,
			align: 'end'
		},
		{ field: 'open', label: ctx.t('reports.invoices.open'), kind: moneyKind, align: 'end' },
		{ field: 'paidOn', hide: 'narrow', label: ctx.t('reports.invoices.paid_on'), kind: dateKind },
		{
			field: 'collectionDays',
			hide: 'narrow',
			label: ctx.t('reports.invoices.collection_days'),
			kind: { kind: 'int', optional: true },
			align: 'end'
		},
		{ field: 'poNo', hide: 'narrow', label: ctx.t('models.order_lines.fields.purchase_order_no') },
		{
			field: 'customsDuty',
			hide: 'narrow',
			label: ctx.t('reports.trade.duty'),
			kind: decKind,
			align: 'end'
		},
		{
			field: 'inputVat',
			hide: 'narrow',
			label: ctx.t('reports.trade.import_vat'),
			kind: decKind,
			align: 'end'
		},
		{
			field: 'financingInterest',
			hide: 'narrow',
			label: ctx.t('reports.ledger.financing_interest'),
			kind: moneyKind,
			align: 'end'
		},
		{
			field: 'grossProfit',
			hide: 'narrow',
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
			hide: 'narrow',
			label: ctx.t('component.commission'),
			kind: commMoneyKind,
			align: 'end'
		}
	]);

	const paymentExportColumns = $derived<readonly Col<InvoiceReportRow>[]>([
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

	// ── KPI totals strip ──
	const contractTotalLabels = $derived([
		ctx.t('reports.settlement.total_sales'),
		ctx.t('models.order_lines.fields.net'),
		ctx.t('reports.ledger.landed_unit_cost'),
		ctx.t('reports.ledger.gross_profit')
	]);
	const contractTotals = $derived(
		contractLedger
			? contractLedger.totals.map((t) => ({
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
							label: ctx.t('reports.ledger.landed_unit_cost'),
							value: fmtMoney(t.landedCost, t.currency)
						},
						{
							label: ctx.t('reports.ledger.gross_profit'),
							value: fmtMoney(t.grossProfit, t.currency)
						}
					]
				}))
			: null
	);

	const paymentTotalLabels = $derived([
		ctx.t('component.order_ledger_invoiced_net'),
		ctx.t('reports.invoices.settled'),
		ctx.t('reports.invoices.open'),
		ctx.t('reports.aging.overdue')
	]);
	const paymentTotals = $derived(
		paymentReport
			? paymentReport.totals.map((t) => ({
					key: t.currency,
					figures: [
						{
							label: ctx.t('component.order_ledger_invoiced_net'),
							value: `${fmtMoney(t.invoicedTotal, t.currency)} (${t.invoiceCount})`
						},
						{
							label: ctx.t('reports.invoices.settled'),
							value: fmtMoney(t.settledTotal, t.currency)
						},
						{
							label: ctx.t('reports.invoices.open'),
							value: fmtMoney(t.openTotal, t.currency)
						},
						{
							label: ctx.t('reports.aging.overdue'),
							value:
								t.overdueCount > 0
									? `${fmtMoney(t.overdueTotal, t.currency)} (${t.overdueCount})`
									: fmtMoney(t.overdueTotal, t.currency)
						}
					]
				}))
			: null
	);

	const exportActiveTable = (): Effect.Effect<void, Error> =>
		Effect.sync(() => {
			const tag = untilInclusive ?? day.today;
			if (view === 'salecontract' && contractLedger) {
				const bytes = xlsxWorkbook(
					'salecontract',
					reportColumnsToXlsx(contractExportColumns),
					contractLedger.rows
				);
				downloadWorkbook(`salecontract-${tag}.xlsx`, bytes);
			} else if (view === 'payment' && paymentReport) {
				const bytes = xlsxWorkbook(
					'payment',
					reportColumnsToXlsx(paymentExportColumns),
					paymentReport.rows
				);
				downloadWorkbook(`payment-${tag}.xlsx`, bytes);
			}
		});
</script>

{#snippet contractOrderCell({ row }: { row: SalesContractRow })}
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

{#snippet qtyCell({ row }: { row: SalesContractRow })}
	<span class="tabular-nums">
		{row.quantity}
		{displayUnit(row.unit, ctx.locale) || row.unit}
	</span>
{/snippet}

{#snippet marginCell({ row }: { row: SalesContractRow })}
	<span class="tabular-nums">
		{row.grossMarginPct === null ? '—' : `${row.grossMarginPct}%`}
	</span>
{/snippet}

{#snippet refCell({ row }: { row: InvoiceReportRow })}
	<Inline align="center" gap="xs" class="flex-wrap">
		<span class="font-medium tabular-nums">{row.reference}</span>
		{#if row.creditNote}
			<Badge variant="warning">{ctx.t('component.order_ledger_kind_credit_note')}</Badge>
			{#if row.originalInvoice}
				<span class="text-xs text-muted-foreground">
					{ctx.t('component.order_ledger_credits_ref', { invoice: row.originalInvoice })}
				</span>
			{/if}
		{/if}
	</Inline>
{/snippet}

{#snippet invoiceOrderCell({ row }: { row: InvoiceReportRow })}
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

{#snippet invStatusCell({ row }: { row: InvoiceReportRow })}
	<Badge
		variant={row.invoiceStatus === 'settled'
			? 'success'
			: row.invoiceStatus === 'overdue' || row.invoiceStatus === 'void'
				? 'destructive'
				: row.invoiceStatus === 'draft'
					? 'warning'
					: 'outline'}
	>
		{row.creditNote
			? ctx.t(`models.transactions.fields.status.${row.status}`)
			: ctx.t(`reports.invoices.status.${row.invoiceStatus}`)}
	</Badge>
{/snippet}

{#snippet totalCell({ row }: { row: InvoiceReportRow })}
	<span class={row.creditNote ? 'font-medium tabular-nums text-destructive' : 'tabular-nums'}>
		{fmtMoney(row.total, row.currency)}
	</span>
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
			of={contractLedger?.rows ?? []}
			key="reports_contract_settlement_orders"
			columns={contractColumns}
			selection_matrix_aggregation={{
				salesNet: sum_money(ctx.t('models.order_lines.fields.net')),
				salesTotal: sum_money(ctx.t('models.order_lines.fields.total'))
			}}
			on_open={(row) => ctx.open('orders', row.orderId)}
			toolbar={{
				title: false,
				trailing: scopeBar,
				description: ctx.t('reports.settlement.about.salecontract'),
				new: false,
				export: true,
				actions: contractLedger?.rows.length
					? [
							{
								icon: 'lucide:file-spreadsheet',
								name: ctx.t('component.export_xlsx'),
								run: () => exportActiveTable()
							}
						]
					: []
			}}
			summary={contractSummary}
		>
			{#snippet empty()}
				<ListState
					{ctx}
					{failure}
					loading={!contractLedger}
					title={ctx.t('reports.settlement.empty.salecontract')}
				/>
			{/snippet}
		</Table>
	{:else}
		<Table
			{ctx}
			of={paymentReport?.rows ?? []}
			key="reports_contract_settlement_payments"
			columns={paymentColumns}
			selection_matrix_aggregation={{
				total: sum_money(label(ctx, 'transactions', 'total')),
				settled: sum_money(ctx.t('reports.invoices.settled')),
				open: sum_money(ctx.t('reports.invoices.open'))
			}}
			on_open={(row) => ctx.open('transactions', row.$id)}
			toolbar={{
				title: false,
				trailing: scopeBar,
				description: ctx.t('reports.settlement.about.payment'),
				new: false,
				export: true,
				actions: paymentReport?.rows.length
					? [
							{
								icon: 'lucide:file-spreadsheet',
								name: ctx.t('component.export_xlsx'),
								run: () => exportActiveTable()
							}
						]
					: []
			}}
			summary={paymentSummary}
		>
			{#snippet empty()}
				<ListState
					{ctx}
					{failure}
					loading={!paymentReport}
					title={ctx.t('reports.settlement.empty.payment')}
				/>
			{/snippet}
		</Table>
	{/if}
</Bound>
