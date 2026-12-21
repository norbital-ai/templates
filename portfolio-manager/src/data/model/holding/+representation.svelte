<script lang="ts">
	/**
	 * One line of the book: what it is, the figures a person or a statement enters (the totals are worked out on save)
	 * and what to research; then, once the agent has run, what it calculated and what it read, for reading only.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Chart,
		Field,
		ReadonlyMarkdown,
		RecordForm,
		Section,
		format,
		type RecordView
	} from '@norbital-ai/ui';
	import { Bound, Grid, Stack } from '@norbital-ai/ui/layout';

	let { ctx, view }: { ctx: PageContext; view: RecordView<'holding'> } = $props();
	const t = ctx.t;
	const record = $derived(view.mode === 'create' ? null : view.record);

	const settings = ctx.query({
		portfolio_settings: { output: 'currency', fields: ['base_currency'], limit: 1 }
	});
	const base = $derived(settings.current?.portfolio_settings.rows[0]?.base_currency ?? 'USD');
	const money = (value: string | null, currency: string) =>
		value === null ? '—' : format({ kind: 'money' }, value, { locale: ctx.locale, currency });

	/** What the agent calculates from the quotes; the line's own fields, never edited here. */
	const CALCULATED = [
		'live_price',
		'live_value_base',
		'live_change_pct',
		'change_1w_pct',
		'change_1m_pct',
		'change_1y_pct',
		'trend',
		'pressure',
		'movement',
		'volume_ratio',
		'rsi',
		'money_flow',
		'from_high_pct',
		'volatility_pct',
		'price_updated_at'
	] as const;
	const day = new Intl.DateTimeFormat(ctx.locale, {
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC'
	});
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
						summary: `${money(record.value_base, base)}${record.unrealised_pl === null ? '' : ` · ${t('component.dashboard.pnl')} ${money(record.unrealised_pl, record.currency)}`}`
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
						<p class="text-meta break-words">
							{basis.currency} · {basis.observed_at == null
								? t('component.holding.unknown_market_time')
								: format({ kind: 'instant' }, basis.observed_at, { locale: ctx.locale })}
							<br /><span class="break-words">{basis.source}</span>
						</p>
					{:else}
						<p class="text-meta">{t('component.holding.no_basis')}</p>
					{/if}
					<Grid minimum="compact">
						{#each CALCULATED as name (name)}<Field {ctx} {name} readonly />{/each}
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
		{/if}

		{#if record !== null && record.research_at !== null}
			<Section
				name="ai_research"
				icon="lucide:sparkles"
				title={t('component.holding.section_ai_research')}
				summary={format({ kind: 'instant' }, record.research_at, { locale: ctx.locale })}
			>
				<Stack gap="md">
					{#if record.research_summary !== null}
						<ReadonlyMarkdown value={record.research_summary} />
					{/if}
					<ul class="flex flex-col gap-1.5 text-sm">
						{#each record.insights ?? [] as insight (insight.url)}
							<li>
								<a
									href={insight.url}
									target="_blank"
									rel="noopener noreferrer"
									class="text-brand-text underline-offset-4 hover:underline"
								>
									{insight.headline}
								</a>
								{#if insight.source_name}
									<span class="text-meta">· {insight.source_name}</span>
								{/if}
							</li>
						{/each}
					</ul>
				</Stack>
			</Section>
		{/if}
	{/snippet}
</RecordForm>
