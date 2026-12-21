<script lang="ts">
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { EmptyState, InputGroup, Tabs, TimeInput } from '@norbital-ai/ui';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { AppShell, Stack } from '@norbital-ai/ui/layout';
	import KingdeeStatusBadge from '../../../lib/ui/kingdee-status-badge.svelte';
	import { periodSteps } from '../../../lib/period.js';
	import { tradeBases } from '../../../lib/reports/trade.js';
	import TradeReport from './trade-report.svelte';
	import { basesFor, buysOnly, type TradePeriod } from './trade-period.js';
	import AgingReport from './aging-report.svelte';
	import CommissionBoard from '../../../lib/ui/commission-board.svelte';
	import CreditReport from './credit-report.svelte';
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
	let commissionMonth = $state<PlainDate | null>(month('month') ?? currentMonth);
	// each report shows to whoever reads its root: sales lines, purchase orders, AR/AP, credit, stock, commission
	const seesCommission = $derived(
		(ctx.actor?.kind === 'member' && ctx.actor.admin) ||
			ctx.policies.some((policy) => ['sales', 'manager', 'finance'].includes(policy))
	);
	const procurementOnly = $derived(buysOnly(ctx));
	const ages = $derived(Boolean(ctx.catalog?.account_entries));
	const shown = $derived({
		sales: basesFor(ctx, 'sales').length > 0,
		purchases: basesFor(ctx, 'purchasing').length > 0,
		aging: ages && !procurementOnly,
		payables: ages,
		credit: !procurementOnly && (ages || Boolean(ctx.catalog?.credit_snapshots)),
		stock: Boolean(ctx.catalog?.stock_snapshots),
		commission: seesCommission
	});
	const tabNames = [
		'sales',
		'purchases',
		'aging',
		'payables',
		'credit',
		'stock',
		'commission'
	] as const;
	let chosenTab = $state<string | null>(linked.get('tab'));
	const tab = $derived(
		tabNames.find((name) => name === chosenTab && shown[name]) ??
			tabNames.find((name) => shown[name]) ??
			null
	);
	watch([() => tab, () => as_of, () => commissionMonth, () => period], () => {
		if (!tab || typeof history === 'undefined' || typeof location === 'undefined') return;
		const url = new URL(location.href),
			q = url.searchParams;
		for (const key of ['as_of', 'month', 'from', 'to', 'basis', 'step', 'on']) q.delete(key);
		q.set('tab', tab);
		if (tab === 'aging' || tab === 'payables') q.set('as_of', as_of);
		if (tab === 'commission') q.set('month', commissionMonth ?? currentMonth);
		if (tab === 'sales' || tab === 'purchases') {
			q.set('basis', period.basis);
			q.set('step', period.step);
			if (period.on) q.set('on', period.on);
		}
		if (url.href !== location.href) history.replaceState(history.state, '', url);
	});
</script>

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
{#snippet stock()}<StockAging {ctx} />{/snippet}
{#snippet commission()}<CommissionBoard
		{ctx}
		period={commissionMonth ?? currentMonth}
		scope={commissionControls}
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
				on_value_change={(next) => (chosenTab = next)}
				tabs={[
					...(shown.sales
						? [{ name: 'sales', title: ctx.t('reports.trade.sales'), body: sales }]
						: []),
					...(shown.purchases
						? [{ name: 'purchases', title: ctx.t('reports.trade.purchases'), body: purchases }]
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
					...(shown.stock
						? [{ name: 'stock', title: ctx.t('component.stock_aging'), body: stock }]
						: []),
					...(shown.commission
						? [{ name: 'commission', title: ctx.t('component.commission'), body: commission }]
						: [])
				]}
			/>
		</Stack>{:else}<EmptyState title={ctx.t('component.reports_access')} />{/if}
</AppShell>
