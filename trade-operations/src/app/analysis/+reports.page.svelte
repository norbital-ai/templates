<script lang="ts">
	import { PlainDate } from '@norbital-ai/fuselage';
	import { ConnectionBadge, type PageContext } from '@norbital-ai/fuselage/page';
	import { EmptyState, Tabs } from '@norbital-ai/ui';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { AppShell, Stack } from '@norbital-ai/ui/layout';
	import { periodSteps } from '../../service/period/+service.js';
	import { tradeBases } from '../../service/trade_reports/+service.js';
	import TradeReport from './trade-report.svelte';
	import { basesFor, buysOnly, type TradePeriod } from '../../lib/reports/trade-period.js';
	import AgingReport from './aging-report.svelte';
	import CreditReport from './credit-report.svelte';
	import InvoiceReport from './invoice-report.svelte';
	import LogisticsReport from './logistics-report.svelte';
	import StockAging from './stock-aging.svelte';
	let { ctx }: { ctx: PageContext } = $props();
	const day = ctx.clock('day');
	const parseOptDate = (value: string | null): PlainDate | null =>
		value ? (PlainDate.parse(value) ?? null) : null;
	const currentMonth = PlainDate.unsafe(day.today.slice(0, 7) + '-01');
	const linked =
		typeof location === 'undefined' ? new URLSearchParams() : new URL(location.href).searchParams;
	const month = (key: string) => parseOptDate(`${linked.get(key)?.slice(0, 7)}-01`);
	// both sides are read for one period: this month, as orders were written, unless a link names another
	let period = $state.raw<TradePeriod>({
		basis: tradeBases.find((name) => name === linked.get('basis')) ?? 'order',
		step: periodSteps.find((name) => name === linked.get('step')) ?? 'month',
		on: parseOptDate(linked.get('on'))
	});
	let as_of = $state<PlainDate>(parseOptDate(linked.get('as_of')) ?? day.today);
	// each report shows purely from the viewer's catalog grants: zero hardcoded role checks
	const procurementOnly = $derived(buysOnly(ctx));
	const ages = $derived(Boolean(ctx.catalog?.account_entries));
	const shown = $derived({
		sales: basesFor(ctx, 'sales').length > 0,
		purchases: basesFor(ctx, 'purchasing').length > 0,
		invoices: Boolean(ctx.catalog?.transactions?.fields?.total),
		aging: ages && !procurementOnly,
		payables: ages,
		credit: !procurementOnly && (ages || Boolean(ctx.catalog?.credit_snapshots)),
		logistics: Boolean(ctx.catalog?.transactions) && !procurementOnly,
		stock: Boolean(ctx.catalog?.stock_snapshots)
	});
	const tabNames = [
		'sales',
		'purchases',
		'invoices',
		'aging',
		'payables',
		'credit',
		'logistics',
		'stock'
	] as const;
	let chosenTab = $state<string | null>(linked.get('tab'));
	const tab = $derived(
		tabNames.find((name) => name === chosenTab && shown[name]) ??
			tabNames.find((name) => shown[name]) ??
			null
	);
	watch([() => tab, () => as_of, () => period], () => {
		if (!tab || typeof history === 'undefined' || typeof location === 'undefined') return;
		const url = new URL(location.href),
			q = url.searchParams;
		for (const key of ['as_of', 'month', 'from', 'to', 'basis', 'step', 'on']) q.delete(key);
		q.set('tab', tab);
		if (tab === 'aging' || tab === 'payables') q.set('as_of', as_of);
		if (tab === 'sales' || tab === 'purchases') {
			q.set('basis', period.basis);
			q.set('step', period.step);
			if (period.on) q.set('on', period.on);
		}
		if (url.href !== location.href) history.replaceState(history.state, '', url);
	});
</script>

{#snippet sales()}<TradeReport
		{ctx}
		direction="sales"
		{period}
		on_change={(next) => (period = next)}
	/>{/snippet}
{#snippet purchases()}<TradeReport
		{ctx}
		direction="purchasing"
		{period}
		on_change={(next) => (period = next)}
	/>{/snippet}
{#snippet aging(direction: 'sales' | 'purchasing')}
	<AgingReport
		{ctx}
		{direction}
		on={as_of}
		on_change={(value) => (as_of = parseOptDate(value) ?? day.today)}
	/>
{/snippet}
{#snippet receivables()}{@render aging('sales')}{/snippet}
{#snippet payables()}{@render aging('purchasing')}{/snippet}
{#snippet credit()}<CreditReport {ctx} />{/snippet}
{#snippet invoices()}<InvoiceReport {ctx} />{/snippet}
{#snippet logistics()}<LogisticsReport {ctx} />{/snippet}
{#snippet stock()}<StockAging {ctx} />{/snippet}

<AppShell
	description={ctx.t('app.analysis.description')}
	icon="lucide:chart-column"
	title={ctx.t('component.analysis')}
	variant="full"
>
	{#snippet actions()}
		<ConnectionBadge {ctx} of="kingdee" name={ctx.t('component.kingdee')} />
	{/snippet}
	{#if tab !== null}<Stack size="fill" gap="sm">
			<Tabs
				value={tab}
				on_value_change={(next) => (chosenTab = next)}
				tabs={[
					...(shown.sales
						? [{ name: 'sales', title: ctx.t('reports.trade.sales'), body: sales }]
						: []),
					...(shown.purchases
						? [{ name: 'purchases', title: ctx.t('reports.trade.purchases'), body: purchases }]
						: []),
					...(shown.invoices
						? [{ name: 'invoices', title: ctx.t('reports.invoices.tab'), body: invoices }]
						: []),
					...(shown.aging
						? [{ name: 'aging', title: ctx.t('component.ar_aging'), body: receivables }]
						: []),
					...(shown.payables
						? [{ name: 'payables', title: ctx.t('component.ap_aging'), body: payables }]
						: []),
					...(shown.credit
						? [{ name: 'credit', title: ctx.t('reports.credit.title'), body: credit }]
						: []),
					...(shown.logistics
						? [{ name: 'logistics', title: ctx.t('reports.logistics.tab'), body: logistics }]
						: []),
					...(shown.stock
						? [{ name: 'stock', title: ctx.t('component.stock_aging'), body: stock }]
						: [])
				]}
			/>
		</Stack>{:else}<EmptyState title={ctx.t('component.reports_access')} />{/if}
</AppShell>
