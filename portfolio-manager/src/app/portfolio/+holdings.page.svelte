<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { EmptyState, Table, TableSkeleton, format, sum_money } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { BigDecimal, Option } from 'effect';

	let { ctx }: { ctx: AppPageContext<'portfolio', 'holdings'> } = $props();

	const manageCtx = $derived(ctx.for('portfolio_manage'));
	const settings = ctx.query.portfolio_settings({ name: 'currency', limit: 1 });
	const baseCurrency = $derived(
		settings.current === undefined ? null : (settings.current.rows[0]?.base_currency ?? 'USD')
	);

	const sumLiveByBase = (
		base: string,
		cells: readonly {
			readonly row: { readonly quote_basis?: { readonly base_currency: string } | null };
			readonly value: string | null | undefined;
		}[]
	) => {
		const totals = new Map<string, BigDecimal.BigDecimal>();
		for (const { row, value } of cells) {
			if (value == null) continue;
			const parsed = BigDecimal.fromString(value);
			if (Option.isNone(parsed)) continue;
			const currency = row.quote_basis?.base_currency ?? base;
			const prev = totals.get(currency);
			totals.set(currency, prev === undefined ? parsed.value : BigDecimal.sum(prev, parsed.value));
		}
		if (totals.size === 0) return null;
		const parts = [...totals].map(([currency, total]) =>
			format({ kind: 'money', currency }, BigDecimal.format(total), {
				locale: ctx.locale,
				currency
			})
		);
		return { label: ctx.t('models.holding.fields.live_value_base'), value: parts.join(' · ') };
	};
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
			selection_matrix_aggregation={{
				value_base: sum_money(ctx.t('models.holding.fields.value_base'), {
					currency_field: 'statement_base_currency',
					currency: baseCurrency
				}),
				live_value_base: (cells) => sumLiveByBase(baseCurrency, cells)
			}}
			columns={[
				'instrument',
				{ field: 'symbol', hide: 'narrow' },
				{ field: 'asset_class', hide: 'narrow' },
				{ field: 'quantity', hide: 'narrow' },
				{ field: 'value_base', kind: { kind: 'money', currency: baseCurrency }, align: 'end' },
				{
					field: 'live_value_base',
					kind: { kind: 'money', currency: baseCurrency, optional: true },
					align: 'end',
					hide: 'narrow'
				},
				'live_change_pct',
				{ field: 'trend', hide: 'narrow' },
				{ field: 'movement', hide: 'narrow' }
			]}
			toolbar={{
				title: false,
				...(manageCtx !== null
					? {
							actions: [
								{
									icon: 'lucide:sparkles',
									name: ctx.t('component.run_report'),
									description: ctx.t('component.run_report_description'),
									run: () => manageCtx.run('portfolio_agent', {})
								}
							]
						}
					: {})
			}}
		/>
	{/if}
</AppShell>
