<script lang="ts">
	import type { Snippet } from 'svelte';
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Combobox,
		EmptyState,
		InputGroup,
		Tabs,
		TimeInput,
		TimeRangeInput
	} from '@norbital-ai/ui';
	import { AppShell, Stack } from '@norbital-ai/ui/layout';
	import { DateTime, Schema } from 'effect';
	import KingdeeStatusBadge from '../../../lib/ui/kingdee-status-badge.svelte';
	import type { SalesBasis } from '../../../lib/reports.js';
	import SalesAnalysis from './sales-analysis.svelte';
	import PurchaseListing from './purchase-listing.svelte';
	import ReceivablesAging from './receivables-aging.svelte';
	import PayablesAging from './payables-aging.svelte';
	import CommissionBoard from './commission-board.svelte';
	import CreditReport from './credit-report.svelte';
	let { ctx }: { ctx: PageContext } = $props();
	const DateBounds = Schema.Struct({
		from: Schema.NullOr(Schema.String),
		to: Schema.NullOr(Schema.String)
	});
	// Per-tab scope controls (sales/purchase calendar-month ranges, sales date basis, AR/AP aging cutoffs, commission
	// month), rendered inline at the RHS of each tab's table header via `toolbar.trailing`.
	const day = ctx.clock('day');
	const parseOptDate = (value: string | null): PlainDate | null =>
		value ? (PlainDate.parse(value) ?? null) : null;
	const currentMonth = PlainDate.unsafe(day.today.slice(0, 7) + '-01');
	const lastMonthEnd = PlainDate.unsafe(
		DateTime.formatIsoDateUtc(DateTime.subtract(DateTime.makeUnsafe(currentMonth), { days: 1 }))
	);
	// a link may open one report (`?tab=`) and the aging on its own cutoff (`?as_of=`)
	const linked =
		typeof location === 'undefined' ? new URLSearchParams() : new URL(location.href).searchParams;
	let salesBasis = $state<SalesBasis>('invoice');
	let salesFrom = $state<PlainDate | null>(currentMonth);
	let salesTo = $state<PlainDate | null>(currentMonth);
	let purchaseFrom = $state<PlainDate | null>(currentMonth);
	let purchaseTo = $state<PlainDate | null>(currentMonth);
	let as_of = $state<PlainDate | null>(parseOptDate(linked.get('as_of')) ?? lastMonthEnd);
	let payablesAsOf = $state<PlainDate | null>(parseOptDate(linked.get('as_of')) ?? lastMonthEnd);
	let commissionMonth = $state<PlainDate | null>(currentMonth);
	const invalidSalesRange = $derived(Boolean(salesFrom && salesTo && salesFrom > salesTo));
	const invalidPurchaseRange = $derived(
		Boolean(purchaseFrom && purchaseTo && purchaseFrom > purchaseTo)
	);
	const monthEndOf = (month: PlainDate | null): PlainDate | null =>
		month
			? PlainDate.unsafe(
					DateTime.formatIsoDateUtc(
						DateTime.endOf(DateTime.makeUnsafe(`${month.slice(0, 7)}-01`), 'month')
					)
				)
			: null;
	const salesThrough = $derived(monthEndOf(salesTo));
	const purchaseThrough = $derived(monthEndOf(purchaseTo));
	// each report shows to whoever reads its root: sales lines, purchase orders, AR/AP, statements, credit
	const procurementOnly = $derived(
		Boolean(
			ctx.catalog?.source_purchase_orders &&
			!ctx.catalog?.source_receivables &&
			!ctx.catalog?.commission_statements
		)
	);
	const shown = $derived({
		sales: Boolean(ctx.catalog?.source_sales_lines && !procurementOnly),
		purchases: Boolean(ctx.catalog?.source_purchase_orders),
		aging: Boolean(
			ctx.catalog?.source_receivables ||
			(!procurementOnly && ctx.catalog?.transactions && ctx.catalog?.source_payments)
		),
		payables: Boolean(
			ctx.catalog?.source_payables ||
			(procurementOnly && ctx.catalog?.transactions && ctx.catalog?.source_payments)
		),
		credit: Boolean(
			!procurementOnly &&
			(ctx.catalog?.credit_snapshots ||
				ctx.catalog?.source_receivables ||
				(ctx.catalog?.transactions && ctx.catalog?.source_payments))
		),
		commission: Boolean(ctx.catalog?.commission_statements)
	});
	const tabNames = ['sales', 'purchases', 'aging', 'payables', 'credit', 'commission'] as const;
	let chosenTab = $state<string | null>(linked.get('tab'));
	const tab = $derived(
		tabNames.find((name) => name === chosenTab && shown[name]) ??
			tabNames.find((name) => shown[name]) ??
			null
	);
	function selectTab(next: string) {
		chosenTab = next;
		if (typeof history !== 'undefined' && typeof location !== 'undefined') {
			const url = new URL(location.href);
			url.searchParams.set('tab', next);
			history.replaceState(history.state, '', url);
		}
	}
</script>

{#snippet salesControls()}
	<div class="flex min-w-0 max-w-full flex-wrap items-end gap-2 [&>*]:min-w-0 [&>*]:max-w-full">
		<InputGroup label={ctx.t('reports.sales.date_basis')} for="sales-date-basis">
			<Combobox
				id="sales-date-basis"
				value={salesBasis}
				options={[
					{ value: 'invoice', label: ctx.t('reports.sales.date_invoice') },
					{ value: 'delivery', label: ctx.t('reports.sales.date_delivery') }
				]}
				on_change={(value) => {
					if (value !== null) salesBasis = value;
				}}
			/>
		</InputGroup>
		<InputGroup label={ctx.t('reports.period')} for="sales-range">
			<TimeRangeInput
				{ctx}
				id="sales-range"
				of="date"
				precision="month"
				value={{ from: salesFrom, to: salesTo }}
				on_change={(range) => {
					const bounds = Schema.is(DateBounds)(range) ? range : { from: null, to: null };
					salesFrom = parseOptDate(bounds.from);
					salesTo = parseOptDate(bounds.to);
				}}
			/>
		</InputGroup>
	</div>
{/snippet}
{#snippet purchaseControls()}
	<InputGroup label={ctx.t('reports.period')} for="purchase-range">
		<TimeRangeInput
			{ctx}
			id="purchase-range"
			of="date"
			precision="month"
			value={{ from: purchaseFrom, to: purchaseTo }}
			on_change={(range) => {
				const bounds = Schema.is(DateBounds)(range) ? range : { from: null, to: null };
				purchaseFrom = parseOptDate(bounds.from);
				purchaseTo = parseOptDate(bounds.to);
			}}
		/>
	</InputGroup>
{/snippet}
{#snippet agingControls()}
	<InputGroup label={ctx.t('component.aging_as_of')} for="ar-aging-date">
		<TimeInput
			{ctx}
			id="ar-aging-date"
			value={as_of}
			on_change={(value: string | null) => (as_of = parseOptDate(value))}
		/>
	</InputGroup>
{/snippet}
{#snippet payablesControls()}
	<InputGroup label={ctx.t('component.aging_as_of')} for="ap-aging-date">
		<TimeInput
			{ctx}
			id="ap-aging-date"
			value={payablesAsOf}
			on_change={(value: string | null) => (payablesAsOf = parseOptDate(value))}
		/>
	</InputGroup>
{/snippet}
{#snippet commissionControls()}
	<InputGroup label={ctx.t('component.price_book_month')} for="commission-month">
		<TimeInput
			{ctx}
			id="commission-month"
			of="date"
			precision="month"
			value={commissionMonth}
			on_change={(value: string | null) =>
				(commissionMonth = value ? parseOptDate(value.slice(0, 7) + '-01') : null)}
		/>
	</InputGroup>
{/snippet}
{#snippet invalidRange(trailing: Snippet)}
	<Stack size="fill" gap="sm">
		<div class="flex justify-end">{@render trailing()}</div>
		<EmptyState tone="danger" title={ctx.t('errors.report_range')} />
	</Stack>
{/snippet}

{#snippet sales()}
	{#if invalidSalesRange}{@render invalidRange(salesControls)}
	{:else}<SalesAnalysis
			{ctx}
			basis={salesBasis}
			from={salesFrom}
			to={salesThrough}
			trailing={salesControls}
		/>{/if}
{/snippet}
{#snippet purchases()}
	{#if invalidPurchaseRange}{@render invalidRange(purchaseControls)}
	{:else}<PurchaseListing
			{ctx}
			from={purchaseFrom}
			to={purchaseThrough}
			trailing={purchaseControls}
		/>{/if}
{/snippet}
{#snippet aging()}<ReceivablesAging
		{ctx}
		as_of={as_of ?? day.today}
		trailing={agingControls}
	/>{/snippet}
{#snippet payables()}<PayablesAging
		{ctx}
		as_of={payablesAsOf ?? day.today}
		trailing={payablesControls}
	/>{/snippet}
{#snippet credit()}<CreditReport {ctx} />{/snippet}
{#snippet commission()}<CommissionBoard
		{ctx}
		period={commissionMonth ?? currentMonth}
		trailing={commissionControls}
	/>{/snippet}

<AppShell
	description={ctx.t('app.analysis.description')}
	icon="lucide:chart-column"
	title={ctx.t('component.reports')}
	variant="full"
>
	{#snippet actions()}
		<KingdeeStatusBadge {ctx} />
	{/snippet}
	{#if tab !== null}<Stack size="fill" gap="sm">
			<Tabs
				value={tab}
				on_value_change={selectTab}
				tabs={[
					...(shown.sales
						? [{ name: 'sales', title: ctx.t('component.sales_analysis'), body: sales }]
						: []),
					...(shown.purchases
						? [{ name: 'purchases', title: ctx.t('component.purchase_listing'), body: purchases }]
						: []),
					...(shown.aging
						? [{ name: 'aging', title: ctx.t('component.ar_aging'), body: aging }]
						: []),
					...(shown.payables
						? [{ name: 'payables', title: ctx.t('component.ap_aging'), body: payables }]
						: []),
					...(shown.credit
						? [{ name: 'credit', title: ctx.t('reports.credit.title'), body: credit }]
						: []),
					...(shown.commission
						? [{ name: 'commission', title: ctx.t('component.commission'), body: commission }]
						: [])
				]}
			/>
		</Stack>{:else}<EmptyState title={ctx.t('component.reports_access')} />{/if}
</AppShell>
