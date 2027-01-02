<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { Chart, Field, ReadonlyMarkdown, RecordForm, Section, format } from '@norbital-ai/ui';
	import { Bound, Grid, Stack } from '@norbital-ai/ui/layout';
	import { isSafeHttpUrl, providerName } from '../../../service/market/+service.ts';

	let { ctx, view }: { ctx: ModelPageContext<'holding'>; view: ModelRecordView<'holding'> } =
		$props();
	const t = ctx.t;
	const record = $derived(view.mode === 'create' ? null : view.record);

	const settingsCtx = $derived(ctx.for('portfolio_manage', 'portfolio_read'));
	const settings = $derived(settingsCtx?.query.portfolio_settings({ name: 'currency', limit: 1 }));
	const base = $derived(settings?.current?.rows[0]?.base_currency ?? 'USD');
	const money = (value: string | null, currency: string) =>
		value === null ? '—' : format({ kind: 'money' }, value, { locale: ctx.locale, currency });

	const PRIMARY_SIGNALS = [
		'live_price',
		'live_value_base',
		'live_change_pct',
		'change_1w_pct',
		'change_1m_pct',
		'change_1y_pct',
		'trend',
		'pressure',
		'movement',
		'price_updated_at'
	] as const;

	const TECHNICAL_SIGNALS = [
		'volume_ratio',
		'rsi',
		'money_flow',
		'from_high_pct',
		'volatility_pct'
	] as const;

	const day = $derived(
		new Intl.DateTimeFormat(ctx.locale, {
			month: 'short',
			day: 'numeric',
			timeZone: 'UTC'
		})
	);
	const pnl = $derived(
		(record?.pnl_history ?? []).map((one) => ({
			date: day.format(new Date(`${one.date}T00:00:00Z`)),
			pnl: Number(one.pnl)
		}))
	);
</script>

<RecordForm {ctx} {view} subtitle={['symbol', 'asset_class', 'currency']}>
	{#snippet children(form)}
		{@const asset_class = form.get('asset_class') ?? 'equity'}
		{@const priced = asset_class !== 'cash' && asset_class !== 'loan'}
		{@const currency = form.get('currency')}
		{@const foreign = typeof currency === 'string' && currency !== base}
		{@const statementBase = record?.statement_base_currency ?? base}

		<Section
			first
			name="position"
			icon="lucide:briefcase"
			title={t('component.holding.section_position')}
		>
			<Grid minimum="compact">
				<Field {ctx} name="instrument" />
				<Field {ctx} name="symbol" />
				<Field {ctx} name="isin" />
				<Field {ctx} name="asset_class" />
				<Field {ctx} name="currency" />
				<Field {ctx} name="risk_rating" />
				<Field {ctx} name="detail" wide />
			</Grid>
		</Section>

		<Section
			name="valuation"
			icon="lucide:calculator"
			title={t('component.holding.section_valuation')}
			hint={t('component.holding.section_valuation_hint')}
			{...record === null
				? {}
				: {
						summary: `${money(record.value_base, statementBase)}${record.unrealised_pl === null ? '' : ` · ${t('component.dashboard.pnl')} ${money(record.unrealised_pl, record.currency)}`}`
					}}
		>
			<Grid minimum="compact">
				<Field {ctx} name="price_date" />
				{#if priced}
					<Field {ctx} name="quantity" />
					<Field {ctx} name="avg_cost" />
					<Field {ctx} name="unit_price" />
				{/if}
				{#if foreign}<Field {ctx} name="fx_rate" />{/if}
				{#if priced}<Field {ctx} name="cost_value" />{/if}
				<Field {ctx} name="market_value" />
				<Field {ctx} name="value_base" />
				{#if priced}<Field {ctx} name="unrealised_pl" />{/if}
				{#if asset_class !== 'loan'}<Field {ctx} name="accrued_interest" />{/if}
			</Grid>
		</Section>

		<Section
			name="research_brief"
			icon="lucide:compass"
			title={t('component.holding.section_research_brief')}
			default_open={false}
			summary={record?.research_direction ?? t('component.holding.research_brief_empty')}
		>
			<Grid minimum="compact">
				<Field {ctx} name="research_direction" wide />
				<Field {ctx} name="sources" wide />
				<Field {ctx} name="documents" wide />
			</Grid>
		</Section>

		{#if record !== null && record.price_updated_at !== null}
			<Section
				name="market_signals"
				icon="lucide:activity"
				title={t('component.holding.section_signals')}
				hint={t('component.holding.section_signals_hint')}
				summary={money(record.live_value_base, record.quote_basis?.base_currency ?? base)}
			>
				<Stack gap="md">
					{#if record.quote_basis}
						{@const basis = record.quote_basis}
						<p class="text-meta">
							{providerName(basis.source)} · {basis.currency} · {basis.observed_at == null
								? t('component.holding.unknown_market_time')
								: format({ kind: 'instant' }, basis.observed_at, { locale: ctx.locale })}
						</p>
					{:else}
						<p class="text-meta">{t('component.holding.no_basis')}</p>
					{/if}
					<Grid minimum="compact">
						{#each PRIMARY_SIGNALS as name (name)}<Field {ctx} {name} readonly />{/each}
					</Grid>
					{#if pnl.length > 1}
						<Bound height="16rem">
							<Chart
								{ctx}
								of={pnl}
								x="date"
								y="pnl"
								kind="line"
								title={t('models.holding.fields.pnl_history')}
								series_styles={{ pnl: { label: t('component.dashboard.pnl') } }}
							/>
						</Bound>
					{/if}
				</Stack>
			</Section>

			<Section
				name="technicals"
				icon="lucide:gauge"
				title={t('component.holding.section_technicals')}
				default_open={false}
				summary={t('component.holding.technicals_summary')}
			>
				<Grid minimum="compact">
					{#each TECHNICAL_SIGNALS as name (name)}<Field {ctx} {name} readonly />{/each}
				</Grid>
			</Section>
		{/if}

		{#if record !== null && (record.research_at !== null || (record.insights ?? []).length > 0)}
			<Section
				name="ai_research"
				icon="lucide:sparkles"
				title={t('component.holding.section_ai_research')}
				{...record.research_at === null
					? {}
					: { summary: format({ kind: 'instant' }, record.research_at, { locale: ctx.locale }) }}
			>
				<Stack gap="md">
					{#if record.research_summary !== null}
						<ReadonlyMarkdown value={record.research_summary} />
					{/if}
					{#if (record.insights ?? []).length > 0}
						<Stack as="ul" gap="sm" class="text-sm">
							{#each record.insights ?? [] as insight (insight.url)}
								<li>
									{#if isSafeHttpUrl(insight.url)}
										<a
											href={insight.url}
											target="_blank"
											rel="noopener noreferrer"
											class="flex min-h-11 items-center rounded-control px-2 py-1.5 text-brand-text underline-offset-4 transition-colors hover:bg-surface-hover hover:underline active:bg-accent"
										>
											<span class="min-w-0 break-words">
												{insight.headline}{#if insight.source_name}
													<span class="text-meta"> · {insight.source_name}</span>
												{/if}
											</span>
										</a>
									{:else}
										<div class="flex min-h-11 items-center px-2 py-1.5">
											<span class="min-w-0 break-words">
												{insight.headline}{#if insight.source_name}
													<span class="text-meta"> · {insight.source_name}</span>
												{/if}
											</span>
										</div>
									{/if}
								</li>
							{/each}
						</Stack>
					{/if}
				</Stack>
			</Section>
		{/if}
	{/snippet}
</RecordForm>
