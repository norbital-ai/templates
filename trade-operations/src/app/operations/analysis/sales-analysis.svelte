<script lang="ts">
	import ReportScope from './report-scope.svelte';
	import ReportTotals from './report-totals.svelte';
	// Sales analysis: every sold line in the period, read left to right as the goods and the money moved — its lot,
	// its order, the delivery or invoice it is, how it was billed and collected, and the margin it left.
	import type { Snippet } from 'svelte';
	import type { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { BigDecimal } from 'effect';
	import {
		Badge,
		Chart,
		EmptyState,
		Show,
		Table,
		TableSkeleton,
		label,
		open_record,
		sum_money,
		sum_quantity_by_unit,
		type Col,
		type Kind,
		type ShowProps
	} from '@norbital-ai/ui';
	import { Bound, Grid, Stack } from '@norbital-ai/ui/layout';
	import { cachedReport, viewerCacheKey, watermarkOf } from '../../../lib/report-cache.svelte.js';
	import { salesAnalysisCache } from '../../../lib/report-caches.js';
	import { marginSeries, readSalesAnalysis, type SalesBasis } from '../../../lib/reports.js';
	import { downloadXlsx } from '../../../lib/xlsx.js';
	import { displayUnit, priceToDisplay, qtyToDisplay } from '../../../lib/unit-display.js';

	let {
		ctx,
		basis,
		from,
		to,
		scope
	}: {
		ctx: PageContext;
		basis: SalesBasis;
		from: PlainDate | null;
		to: PlainDate | null;
		scope?: Snippet;
	} = $props();
	const day = ctx.clock('day');
	const commercial = $derived(ctx.catalog?.source_sales_lines?.output === 'commercial');
	const purchased = $derived(Boolean(ctx.catalog?.source_purchase_lines));
	const canCollect = $derived(Boolean(ctx.catalog?.transactions && ctx.catalog?.source_payments));
	const salesWatermark = $derived(
		ctx.query({
			...(ctx.catalog?.orders
				? {
						orders: {
							where: { direction: { eq: 'sales' as const } },
							aggregate: { count: true, max: ['updated_at'] as const }
						}
					}
				: {}),
			source_sales_lines: {
				...(commercial ? { output: 'commercial' as const } : {}),
				where: {
					active: { eq: true },
					...(from || to
						? {
								business_on: {
									...(from ? { gte: from } : {}),
									...(to ? { lte: to } : {})
								}
							}
						: {})
				},
				aggregate: { count: true, max: ['updated_at'] as const }
			},
			...(canCollect
				? {
						transactions: {
							where: { kind: { eq: 'invoice' as const }, status: { eq: 'issued' as const } },
							aggregate: { count: true, max: ['updated_at'] as const }
						},
						source_payments: {
							where: { active: { eq: true } },
							aggregate: { count: true, max: ['updated_at'] as const }
						}
					}
				: {}),
			...(purchased
				? {
						source_purchase_lines: {
							aggregate: { count: true, max: ['updated_at'] as const }
						}
					}
				: {})
		})
	);
	const analysis = cachedReport(salesAnalysisCache, {
		key: () =>
			`sales:${viewerCacheKey(ctx)}:${commercial ? 'c' : 'f'}:${canCollect ? '1' : '0'}:${purchased ? '1' : '0'}:${basis}:${from ?? ''}:${to ?? ''}`,
		watermark: () => watermarkOf(salesWatermark.current),
		load: () =>
			readSalesAnalysis(ctx, { basis, from, to }, commercial, {
				collection: canCollect,
				purchases: purchased
			})
	});
	const rows = $derived.by(() => {
		const raw = analysis.current;
		if (!raw) return null;
		return raw.map((row) => ({
			...row,
			quantity: qtyToDisplay(row.quantity, row.unit) ?? row.quantity,
			unit: displayUnit(row.unit, ctx.locale) || row.unit,
			sold_price: priceToDisplay(row.sold_price, row.unit),
			purchase_price: priceToDisplay(row.purchase_price ?? row.lot_unit_cost, row.unit),
			purchase_price_currency:
				row.purchase_price !== null
					? row.purchase_price_currency
					: row.lot_unit_cost !== null
						? (row.cost_currency ?? row.currency)
						: null,
			supplier_payment_label: row.supplier_payment
				? ctx.t(`reports.sales.supplier_payment.${row.supplier_payment}`)
				: '',
			kind_label: ctx.t(`reports.sales.kind.${row.kind}`),
			party_relation: ctx.t(
				row.related_party ? 'reports.party.related' : 'reports.party.third_party'
			),
			collection_label: row.collection ? ctx.t(`reports.sales.collection.${row.collection}`) : ''
		}));
	});
	const hasCost = $derived(!commercial);
	// each currency's totals; cost and margin count in the cost's currency, and only the lines whose cost is known
	const totals = $derived.by(() => {
		const all = rows ?? [];
		const sum = (values: readonly (string | null)[]) =>
			BigDecimal.sumAll(
				values.flatMap((value) => (value === null ? [] : [BigDecimal.fromStringUnsafe(value)]))
			);
		const figure = (
			field: 'covered_net' | 'net' | 'tax' | 'freight' | 'cost' | 'margin',
			value: BigDecimal.BigDecimal
		) => ({
			field,
			value: BigDecimal.format(value)
		});
		const marginIn = (line: (typeof all)[number]) => line.cost_currency ?? line.currency;
		const currencies = new Set(
			all.flatMap((line) => [line.currency, ...(line.margin === null ? [] : [marginIn(line)])])
		);
		return [...currencies].map((currency) => {
			const lines = all.filter((line) => line.currency === currency);
			const priced = all.filter((line) => line.margin !== null && marginIn(line) === currency);
			const cost = sum(priced.map((line) => line.cost));
			const margin = sum(priced.map((line) => line.margin));
			// the net the margin was taken from, in the cost's currency
			const costedNet = BigDecimal.sum(cost, margin);
			const netTotal = lines.every((line) => line.net !== null)
				? sum(lines.map((line) => line.net))
				: null;
			const units = [...Map.groupBy(lines, (line) => line.unit)];
			const quantityText = units
				.map(
					([unit, group]) =>
						`${BigDecimal.format(
							BigDecimal.scale(
								BigDecimal.round(sum(group.map((line) => line.quantity)), { scale: 3 }),
								3
							)
						)} ${unit}`
				)
				.join(' · ');
			// 5 executive KPIs: quantity (+ lines), net sales, delivery cost, gross margin, margin %
			return {
				currency,
				lines: lines.length,
				missingNet: lines.filter((line) => line.net === null).length,
				pricedLines: lines.filter((line) => line.margin !== null).length,
				quantity_text: quantityText,
				figures: [
					...(netTotal !== null && lines.length ? [figure('net', netTotal)] : []),
					...(hasCost && priced.length
						? [figure('covered_net', costedNet), figure('cost', cost), figure('margin', margin)]
						: [])
				],
				margin_rate:
					hasCost && priced.length && BigDecimal.isPositive(costedNet)
						? BigDecimal.format(
								BigDecimal.scale(
									BigDecimal.round(
										BigDecimal.divideUnsafe(
											BigDecimal.multiply(margin, BigDecimal.fromBigInt(100n)),
											costedNet
										),
										{ scale: 1 }
									),
									1
								)
							)
						: null
			};
		});
	});
	let chart = $state(false);
	const moneyKind: Kind = { kind: 'money', currency: 'currency', optional: true };
	const costKind: Kind = { kind: 'money', currency: 'cost_currency', optional: true };
	const dateKind: Kind = { kind: 'date', optional: true };
</script>

{#snippet badge({ value }: { value: ShowProps['value'] })}{#if value}<Badge variant="outline">
			{String(value)}
		</Badge>{/if}{/snippet}

<Stack size="fill" min_height="18rem" gap="sm">
	<ReportScope label={ctx.t('reports.scope.filters')}>{@render scope?.()}</ReportScope>
	{#if analysis.error}
		<EmptyState tone="danger" title={ctx.t('reports.sales.incomplete')} />
	{:else if rows}
		{#each totals as total (total.currency)}
			<ReportTotals>
				{#if total.lines > 0}
					<div>
						<dt>{ctx.t('reports.sales.lines')}</dt>
						<dd>{total.lines}</dd>
					</div>
					<div>
						<dt>{ctx.t('reports.sales.total_quantity')}</dt>
						<dd>{total.quantity_text || '—'}</dd>
					</div>
				{/if}
				{#if total.missingNet}
					<div>
						<dt>{ctx.t('reports.sales.net_missing')}</dt>
						<dd>{total.missingNet} / {total.lines}</dd>
					</div>
				{/if}
				{#if hasCost && total.lines && total.pricedLines < total.lines}
					<div>
						<dt>{ctx.t('reports.sales.costed_lines')}</dt>
						<dd>{total.pricedLines} / {total.lines}</dd>
					</div>
				{/if}
				{#each total.figures as figure (figure.field)}
					<div>
						<dt>
							{figure.field === 'margin'
								? ctx.t('reports.sales.covered_margin')
								: ctx.t(`reports.sales.${figure.field}`)}
						</dt>
						<dd>
							<Show {ctx} kind={moneyKind} value={figure.value} row={total} />
						</dd>
					</div>
				{/each}
				{#if total.margin_rate !== null}
					<div>
						<dt>{ctx.t('reports.sales.covered_rate')}</dt>
						<dd>{total.margin_rate}%</dd>
					</div>
				{/if}
			</ReportTotals>
		{/each}
		{#if chart}
			{@const series = marginSeries(rows).filter((row) => row.margin !== null)}
			{@const currencies = [...new Set(series.map((row) => row.currency))]}
			{#if currencies.length > 0}
				<Grid minimum="panel" gap="sm">
					{#each currencies as currency (currency)}
						<Bound height="18rem">
							<Chart
								{ctx}
								of={series.filter((row) => row.currency === currency)}
								x="salesperson"
								y="margin"
								orientation="horizontal"
								title={`${ctx.t('component.actual_margins')} · ${currency}`}
							/>
						</Bound>
					{/each}
				</Grid>
			{:else}
				<p class="text-sm text-muted-foreground">
					{ctx.t('component.unpriced_margin')}
				</p>
			{/if}
		{/if}
		{@const columns: readonly Col<(typeof rows)[number]>[] = [
			{ field: 'order_number', label: ctx.t('models.orders.singular') },
			{ field: 'ordered_on', label: label(ctx, 'orders', 'ordered_on'), kind: dateKind },
			{ field: 'party_name', label: label(ctx, 'orders', 'party_name') },
			{ field: 'party_relation', label: ctx.t('reports.party.relation'), cell: badge },
			{ field: 'owner_name', label: label(ctx, 'orders', 'owner_name') },
			{ field: 'product_name', label: ctx.t('reports.sales.product') },
			{ field: 'product_category', label: ctx.t('models.products.fields.category') },
			{
				field: 'quantity',
				label: label(ctx, 'orders', 'quantity'),
				kind: { kind: 'decimal', scale: 3 },
				align: 'end'
			},
			{ field: 'unit', label: ctx.t('reports.sales.unit') },
			{
				field: 'sold_price',
				label: ctx.t('reports.sales.sold_price'),
				kind: { kind: 'money', currency: 'currency', scale: 4, optional: true },
				align: 'end'
			},
			{ field: 'lot_number', label: ctx.t('models.stock_snapshots.fields.lot_number') },
			{ field: 'kind_label', label: ctx.t('reports.sales.kind'), cell: badge },
			{ field: 'reference', label: ctx.t('reports.sales.reference') },
			{
				field: 'business_on',
				label: ctx.t(basis === 'invoice' ? 'reports.sales.date_invoice' : 'reports.sales.date_delivery'),
				kind: { kind: 'date' }
			},
			{ field: 'invoice_numbers', label: ctx.t('reports.sales.invoice_numbers') },
			...(basis === 'invoice'
				? []
				: [{ field: 'invoiced_on' as const, label: ctx.t('reports.sales.date_invoice'), kind: dateKind }]),
			{ field: 'due_on', label: label(ctx, 'orders', 'due_on'), kind: dateKind },
			{ field: 'collection_label', label: ctx.t('reports.sales.collection'), cell: badge },
			{ field: 'collected_on', label: ctx.t('reports.sales.collected_on'), kind: dateKind },
			...(purchased
				? [
						{ field: 'order_reference' as const, label: ctx.t('reports.sales.order_reference') },
						{ field: 'supplier' as const, label: ctx.t('reports.sales.supplier') }
					]
				: []),
			...(hasCost
				? [
						{
							field: 'purchase_price' as const,
							label: ctx.t('reports.sales.purchase_price'),
							kind: {
								kind: 'money',
								currency: 'purchase_price_currency',
								scale: 4,
								optional: true
							} as const,
							align: 'end' as const
						}
					]
				: []),
			...(purchased
				? [
						{ field: 'first_received_on' as const, label: ctx.t('reports.sales.first_received_on'), kind: dateKind },
						{ field: 'purchase_invoices' as const, label: ctx.t('reports.sales.purchase_invoices') },
						{
							field: 'purchase_invoiced_on' as const,
							label: ctx.t('reports.sales.purchase_invoiced_on'),
							kind: dateKind
						},
						{
							field: 'supplier_payment_label' as const,
							label: ctx.t('reports.sales.supplier_payment'),
							cell: badge
						},
						{ field: 'supplier_paid_on' as const, label: ctx.t('reports.sales.supplier_paid_on'), kind: dateKind }
					]
				: []),
			...(['net', 'tax', 'freight'] as const).map((field) => ({
				field,
				label: ctx.t(`reports.sales.${field}`),
				kind: moneyKind,
				align: 'end' as const
			})),
			...(hasCost
				? [
						...(['cost', 'margin'] as const).map((field) => ({
							field,
							label: ctx.t(`reports.sales.${field}`),
							kind: costKind,
							align: 'end' as const
						})),
						{
							field: 'margin_rate' as const,
							label: ctx.t('reports.sales.margin_rate'),
							kind: { kind: 'decimal', scale: 1, optional: true } as const,
							align: 'end' as const
						}
					]
				: [])
		]}
		<Table
			{ctx}
			layout="grid"
			of={rows}
			key="sales_analysis"
			{columns}
			selection_matrix_aggregation={{
				quantity: sum_quantity_by_unit(label(ctx, 'orders', 'quantity')),
				net: sum_money(ctx.t('reports.sales.net')),
				tax: sum_money(ctx.t('reports.sales.tax')),
				freight: sum_money(ctx.t('reports.sales.freight')),
				...(hasCost
					? {
							cost: sum_money(ctx.t('reports.sales.cost'), { currency_field: 'cost_currency' }),
							margin: sum_money(ctx.t('reports.sales.margin'), { currency_field: 'cost_currency' })
						}
					: {})
			}}
			on_open={(row) => {
				if (row.order) open_record('orders', row.order);
			}}
			toolbar={{
				title: false,
				description: ctx.t(
					basis === 'invoice' ? 'reports.sales.invoice_scope' : 'reports.sales.delivery_scope'
				),
				new: false,
				export: true,

				actions:
					rows.length > 0
						? [
								{
									icon: 'lucide:chart-column',
									name: ctx.t('component.actual_margins'),
									run: () => {
										chart = !chart;
									}
								},
								{
									icon: 'lucide:file-spreadsheet',
									name: ctx.t('reports.export_all'),
									run: () => downloadXlsx('sales-analysis', day.today, columns, rows)
								}
							]
						: []
			}}
		>
			{#snippet empty()}<EmptyState
					title={ctx.t(
						basis === 'invoice' ? 'reports.sales.no_invoices' : 'reports.sales.no_deliveries'
					)}
				/>{/snippet}
		</Table>
	{:else}
		<div aria-busy="true" aria-label={ctx.t('component.reports_loading')}><TableSkeleton /></div>
	{/if}
</Stack>
