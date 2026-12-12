<script lang="ts">
	/**
	 * Every line of the book; open one to change its figures, set its research direction and read what the agent found.
	 * The actions menu imports a statement over the book and runs the report.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { EmptyState, Table, TableSkeleton } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';
	let { ctx }: { ctx: PageContext } = $props();

	const mayManage = $derived(
		(ctx.actor?.kind === 'member' && ctx.actor.admin) || ctx.policies.includes('portfolio_manage')
	);
	const settings = ctx.query({
		portfolio_settings: { output: 'currency', fields: ['base_currency'], limit: 1 }
	});
	const baseCurrency = $derived(
		settings.current === undefined
			? null
			: (settings.current.portfolio_settings.rows[0]?.base_currency ?? 'USD')
	);
</script>

<AppShell
	title={ctx.t('component.holdings.title')}
	description={ctx.t('component.holdings.description')}
	icon="lucide:trending-up"
>
	{#if settings.error}
		<EmptyState title={settings.error.message} />
	{:else if baseCurrency === null}
		<TableSkeleton />
	{:else}
		<Table
			{ctx}
			landmark="book"
			of="holding"
			order_by={{ value_base: 'desc' }}
			columns={[
				'instrument',
				'symbol',
				'asset_class',
				'quantity',
				{ field: 'value_base', kind: { kind: 'money', currency: baseCurrency }, align: 'end' },
				{
					field: 'live_value_base',
					kind: { kind: 'money', currency: baseCurrency, optional: true },
					align: 'end'
				},
				'price_updated_at',
				'live_change_pct',
				'change_1m_pct',
				'trend',
				'pressure',
				'movement',
				'research_at'
			]}
			toolbar={{
				title: false,
				...(mayManage
					? {
							actions: [
								{
									icon: 'lucide:sparkles',
									name: ctx.t('component.run_report'),
									description: ctx.t('component.run_report_description'),
									run: () => ctx.run('portfolio_agent', {})
								}
							]
						}
					: {})
			}}
		/>
	{/if}
</AppShell>
