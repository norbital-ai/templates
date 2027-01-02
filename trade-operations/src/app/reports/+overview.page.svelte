<script lang="ts">
	// Purely analytical reports: Sales, Purchases, Contract settlement (sales contracts & invoiced settlement
	// with XLSX export), Receivables aging, Payables aging, Credit, and Inventory aging.
	// Operational Delivery Plan lives in Warehouse; read-only Deliveries (DO) live under Logistics.
	import { PlainDate } from '@norbital-ai/fuselage';
	import { ConnectionBadge, type AppPageContext } from '@norbital-ai/fuselage/page';
	import { Tabs } from '@norbital-ai/ui';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { AppShell, Stack } from '@norbital-ai/ui/layout';
	import { periodSteps } from '../../service/period/+service.js';
	import { tradeBases } from '../../service/trade_reports/+service.js';
	import TradeReport from './trade-report.svelte';
	import type { TradePeriod } from '../../lib/reports/trade-period.js';
	import ContractSettlementReport from './contract-settlement-report.svelte';
	import AgingReport from './aging-report.svelte';
	import CreditReport from './credit-report.svelte';
	import StockAging from './stock-aging.svelte';

	let { ctx }: { ctx: AppPageContext<'reports', 'overview'> } = $props();
	const day = ctx.clock('day');
	const parseOptDate = (value: string | null): PlainDate | null =>
		value ? (PlainDate.parse(value) ?? null) : null;
	const linked =
		typeof location === 'undefined' ? new URLSearchParams() : new URL(location.href).searchParams;
	// both sides are read for one period: this month, as orders were written, unless a link names another
	let period = $state.raw<TradePeriod>({
		basis: tradeBases.find((name) => name === linked.get('basis')) ?? 'order',
		step: periodSteps.find((name) => name === linked.get('step')) ?? 'month',
		on: parseOptDate(linked.get('on')),
		to: parseOptDate(linked.get('to'))
	});
	let as_of = $state<PlainDate>(parseOptDate(linked.get('as_of')) ?? day.today);
	const tabNames = [
		'sales',
		'purchases',
		'settlement',
		'aging',
		'payables',
		'credit',
		'stock'
	] as const;
	let chosenTab = $state<string | null>(linked.get('tab'));
	const tab = $derived(tabNames.find((name) => name === chosenTab) ?? tabNames[0]);
	watch([() => tab, () => as_of, () => period], () => {
		if (typeof history === 'undefined' || typeof location === 'undefined') return;
		const url = new URL(location.href),
			q = url.searchParams;
		for (const key of ['as_of', 'month', 'from', 'to', 'basis', 'step', 'on']) q.delete(key);
		q.set('tab', tab);
		if (tab === 'aging' || tab === 'payables') q.set('as_of', as_of);
		if (tab === 'sales' || tab === 'purchases') {
			q.set('basis', period.basis);
			q.set('step', period.step);
			if (period.on) q.set('on', period.on);
			if (period.step === 'range' && period.to) q.set('to', period.to);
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
{#snippet settlement()}<ContractSettlementReport {ctx} />{/snippet}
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
{#snippet stock()}<StockAging {ctx} />{/snippet}

<AppShell
	description={ctx.t('app.reports.description')}
	icon="lucide:chart-column"
	title={ctx.t('component.reports')}
	variant="full"
>
	{#snippet actions()}
		<ConnectionBadge {ctx} of="kingdee" name={ctx.t('component.kingdee')} />
	{/snippet}
	<Stack size="fill" gap="sm">
		<Tabs
			value={tab}
			on_value_change={(next) => (chosenTab = next)}
			tabs={[
				{ name: 'sales', title: ctx.t('reports.trade.sales'), body: sales },
				{ name: 'purchases', title: ctx.t('reports.trade.purchases'), body: purchases },
				{ name: 'settlement', title: ctx.t('reports.settlement.title'), body: settlement },
				{ name: 'aging', title: ctx.t('component.ar_aging'), body: receivables },
				{ name: 'payables', title: ctx.t('component.ap_aging'), body: payables },
				{ name: 'credit', title: ctx.t('reports.credit.title'), body: credit },
				{ name: 'stock', title: ctx.t('component.stock_aging'), body: stock }
			]}
		/>
	</Stack>
</AppShell>
