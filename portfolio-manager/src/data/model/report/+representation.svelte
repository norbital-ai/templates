<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Badge,
		Button,
		Chart,
		Icon,
		Popover,
		ReadonlyMarkdown,
		RecordShell,
		RunStatus,
		Section,
		Surface,
		Table,
		Tabs,
		format,
		use_act,
		type ShowProps
	} from '@norbital-ai/ui';
	import { Bound, Center, Cluster, Stack } from '@norbital-ai/ui/layout';
	import {
		assetClassLabel,
		callLabel,
		callVariant,
		formatSignedPct,
		pressureLabel,
		trendLabel
	} from '../../../lib/portfolio/labels.ts';
	import { isSafeHttpUrl } from '../../../service/market/+service.ts';

	let { ctx, view }: { ctx: ModelPageContext<'report'>; view: ModelRecordView<'report'> } =
		$props();
	type ReportRecord = Extract<ModelRecordView<'report'>, { mode: 'view' | 'edit' }>['record'];
	const t = ctx.t;
	const act = use_act(ctx);
	const manageCtx = $derived(ctx.for('portfolio_manage'));
	const pdfCtx = $derived(ctx.for('portfolio_manage', 'portfolio_read'));

	const past = $derived(
		view.mode === 'create'
			? null
			: ctx.query.report({
					name: 'trend',
					where: { for_date: { lte: view.record.for_date } },
					order_by: { for_date: 'desc' },
					limit: 30
				})
	);
	const day = $derived(
		new Intl.DateTimeFormat(ctx.locale, {
			month: 'short',
			day: 'numeric',
			timeZone: 'UTC'
		})
	);
	const trend = $derived(
		(past?.current?.rows ?? [])
			.map((one) => ({
				date: day.format(new Date(`${one.for_date}T00:00:00Z`)),
				net_assets: Number(one.net_assets)
			}))
			.reverse()
	);
	const decimal = (value: string) =>
		format({ kind: 'decimal', scale: 2 }, value, { locale: ctx.locale });

	const positionLabel = (
		one: NonNullable<ReportRecord['positions']>[number],
		counts: ReadonlyMap<string, number>
	) => {
		const baseName = one.symbol ?? one.instrument;
		return (counts.get(baseName) ?? 0) > 1 ? `${baseName} (${one.currency})` : baseName;
	};

	const currencyRowsOf = (
		base: string,
		exposure: NonNullable<ReportRecord['exposure']>,
		rates: NonNullable<ReportRecord['fx_used']>
	) =>
		exposure.map((one) => ({
			id: one.currency,
			currency: one.currency,
			rate:
				one.currency === base
					? '1'
					: (rates.find((r) => r.pair === `${one.currency}/${base}`)?.rate ?? '—'),
			value: decimal(one.value),
			share: `${one.weight}%`
		}));

	const positionRowsOf = (
		rows: NonNullable<ReportRecord['positions']>,
		counts: ReadonlyMap<string, number>
	) =>
		rows.map((one) => ({
			id: one.holding_id,
			holding_id: one.holding_id,
			position: positionLabel(one, counts),
			value: decimal(one.value),
			share: `${one.weight}%`,
			change_pct: formatSignedPct(one.change_pct),
			pnl: one.pnl == null ? '—' : decimal(one.pnl),
			pnl_pct: formatSignedPct(one.pnl_pct),
			call: one.call ?? null
		}));

	const marketRowsOf = (rows: NonNullable<ReportRecord['markets']>) =>
		rows.map((one, idx) => ({
			id: `${one.instrument}-${idx}`,
			instrument: one.instrument,
			level: decimal(one.level),
			change_pct: formatSignedPct(one.change_pct),
			change_1w_pct: formatSignedPct(one.change_1w_pct),
			change_1m_pct: formatSignedPct(one.change_1m_pct),
			change_1y_pct: formatSignedPct(one.change_1y_pct),
			trend: trendLabel(t, one.trend),
			pressure: pressureLabel(t, one.pressure)
		}));

	const sourcesList = (sources: NonNullable<ReportRecord['sources']>) =>
		sources
			.map((one) => {
				const safe = isSafeHttpUrl(one.url);
				const label = one.title.replaceAll('[', '\\[').replaceAll(']', '\\]');
				return safe
					? `- [${label}](${one.url.replaceAll(')', '%29')}) — ${one.publisher}`
					: `- ${label} — ${one.publisher}`;
			})
			.join('\n');

	const analysisPartsOf = (report: ReportRecord, counts: ReadonlyMap<string, number>) => [
		...(report.positions ?? []).flatMap((item) =>
			item.analysis && item.call && item.headline
				? [
						{
							title: item.headline,
							over: `${positionLabel(item, counts)} · ${callLabel(t, item.call)}`,
							body: item.analysis
						}
					]
				: []
		),
		...((report.sources ?? []).length > 0
			? [{ title: t('component.report_sources'), body: sourcesList(report.sources ?? []) }]
			: [])
	];

	let pdf = $state<string | null>(null);
	let showPdf = $state(false);
	const download = (id: ReportRecord['id']) => {
		if (pdfCtx === null) return;
		const handle = pdfCtx.run('report_pdf', { report: [id] });
		pdf = handle.id;
		showPdf = true;
		act.run(handle);
	};
</script>

{#snippet callBadge({ value }: { value: ShowProps['value'] })}
	{#if typeof value === 'string'}
		<Badge variant={callVariant(value)}>{callLabel(t, value)}</Badge>
	{:else}
		<span class="text-muted-foreground">—</span>
	{/if}
{/snippet}

{#snippet part(one: { readonly title: string; readonly body: string; readonly over?: string })}
	<Stack as="section" gap="xs">
		{#if one.over}<p class="text-overline">{one.over}</p>{/if}
		<h2 class="text-heading">{one.title}</h2>
		<ReadonlyMarkdown value={one.body} />
	</Stack>
{/snippet}

{#if view.mode === 'create'}
	<RecordShell {ctx} of="report" mode="create" values={view.values} />
{:else}
	{@const report = view.record}
	{@const nameCounts = (report.positions ?? []).reduce((map, one) => {
		const key = one.symbol ?? one.instrument;
		map.set(key, (map.get(key) ?? 0) + 1);
		return map;
	}, new Map<string, number>())}
	{@const currencyRows = currencyRowsOf(
		report.base_currency,
		report.exposure ?? [],
		report.fx_used ?? []
	)}
	{@const marketRows = marketRowsOf(report.markets ?? [])}
	{@const positionRows = positionRowsOf(report.positions ?? [], nameCounts)}
	{@const analysisParts = analysisPartsOf(report, nameCounts)}
	{@const pnlSeries = (report.positions ?? [])
		.filter((one) => one.pnl !== null)
		.map((one) => ({
			instrument: positionLabel(one, nameCounts),
			profit_and_loss: Number(one.pnl)
		}))}
	{@const allocationSummary = (report.allocation ?? [])
		.slice(0, 2)
		.map((one) => `${assetClassLabel(t, one.label)} ${one.weight}%`)
		.join(' · ')}

	{#snippet reportActions()}
		{#if pdfCtx !== null}
			<Popover.Root bind:open={showPdf}>
				<Popover.Trigger>
					{#snippet child({ props })}
						<Button
							{...props}
							variant="outline"
							disabled={act.pending}
							onclick={() => download(report.id)}
						>
							<Icon name="lucide:file-down" class="size-4" />
							<span>{t('component.report_download_pdf')}</span>
						</Button>
					{/snippet}
				</Popover.Trigger>
				{#if pdf !== null}
					<Popover.Content align="end" max_width={384} class="wrap-anywhere text-sm">
						<RunStatus ctx={pdfCtx} automation="report_pdf" run={pdf} download />
					</Popover.Content>
				{/if}
			</Popover.Root>
		{/if}
	{/snippet}

	{#snippet reportWarnings()}
		{#if manageCtx !== null && (report.warnings ?? []).length > 0}
			<Popover.Root>
				<Popover.Trigger>
					{#snippet child({ props })}
						<Button
							{...props}
							variant="ghost"
							size="icon"
							class="text-tone-warning-text"
							aria-label={t('component.warnings.title', { count: report.warnings?.length ?? 0 })}
							hint={t('component.warnings.title', { count: report.warnings?.length ?? 0 })}
						>
							<Icon name="lucide:triangle-alert" class="size-4" />
						</Button>
					{/snippet}
				</Popover.Trigger>
				<Popover.Content align="end" max_width={384} class="wrap-anywhere text-sm">
					<Alert.Root variant="warning">
						<Alert.Description>
							<Stack gap="sm">
								<Cluster justify="between" align="center" gap="sm">
									<span>
										{t('component.warnings.title', { count: (report.warnings ?? []).length })}
									</span>
									<Button
										variant="outline"
										disabled={act.pending}
										onclick={() => act.run(manageCtx.run('portfolio_agent', {}))}
									>
										{t('component.run_report')}
									</Button>
								</Cluster>
								<Stack as="ul" gap="xs">
									{#each report.warnings ?? [] as warning, index (index)}
										<li>
											<Badge variant="outline">
												{t(`component.warnings.${warning.category}`)}
											</Badge>
											{warning.subject}: {warning.message}
										</li>
									{/each}
								</Stack>
							</Stack>
						</Alert.Description>
					</Alert.Root>
				</Popover.Content>
			</Popover.Root>
		{/if}
	{/snippet}

	{#snippet positionsTab()}
		<Table
			{ctx}
			embedded
			of={positionRows}
			on_open={(row) => ctx.open('holding', row.holding_id)}
			columns={[
				{ field: 'position', label: t('component.report_position') },
				{
					field: 'value',
					label: t('component.report_value', { base: report.base_currency }),
					align: 'end'
				},
				{
					field: 'share',
					label: t('component.report_share'),
					align: 'end',
					hide: 'narrow'
				},
				{
					field: 'change_pct',
					label: t('component.report_change'),
					align: 'end',
					hide: 'narrow'
				},
				{
					field: 'pnl',
					label: t('component.report_pnl_column', { base: report.base_currency }),
					align: 'end'
				},
				{
					field: 'pnl_pct',
					label: t('component.report_pnl_pct'),
					align: 'end',
					hide: 'narrow'
				},
				{ field: 'call', label: t('component.report_call'), cell: callBadge }
			]}
		/>
	{/snippet}

	{#snippet marketsTab()}
		<Stack gap="sm">
			{#if marketRows.length > 0}
				<Table
					{ctx}
					embedded
					of={marketRows}
					columns={[
						{ field: 'instrument', label: t('component.report_instrument') },
						{ field: 'level', label: t('component.report_level'), align: 'end' },
						{ field: 'change_pct', label: t('component.report_change'), align: 'end' },
						{
							field: 'change_1w_pct',
							label: t('component.report_week'),
							align: 'end',
							hide: 'narrow'
						},
						{
							field: 'change_1m_pct',
							label: t('component.report_month'),
							align: 'end',
							hide: 'narrow'
						},
						{
							field: 'change_1y_pct',
							label: t('component.report_year'),
							align: 'end',
							hide: 'narrow'
						},
						{ field: 'trend', label: t('component.report_trend_column') },
						{ field: 'pressure', label: t('component.report_pressure'), hide: 'narrow' }
					]}
				/>
			{/if}
			{#if report.market_view}
				<ReadonlyMarkdown value={report.market_view} />
			{/if}
		</Stack>
	{/snippet}

	{#snippet currenciesTab()}
		<Table
			{ctx}
			embedded
			of={currencyRows}
			columns={[
				{ field: 'currency', label: t('component.report_currency') },
				{
					field: 'rate',
					label: t('component.report_rate', { base: report.base_currency }),
					align: 'end',
					hide: 'narrow'
				},
				{
					field: 'value',
					label: t('component.report_value', { base: report.base_currency }),
					align: 'end'
				},
				{ field: 'share', label: t('component.report_share'), align: 'end' }
			]}
		/>
	{/snippet}

	{@const tableTabs = [
		...(positionRows.length > 0
			? [
					{
						name: 'positions',
						title: t('component.report_positions'),
						icon: 'lucide:briefcase',
						count: positionRows.length,
						body: positionsTab
					}
				]
			: []),
		...(marketRows.length > 0 || report.market_view
			? [
					{
						name: 'markets',
						title: t('component.report_markets'),
						icon: 'lucide:globe',
						...(marketRows.length > 0 ? { count: marketRows.length } : {}),
						body: marketsTab
					}
				]
			: []),
		...(currencyRows.length > 0
			? [
					{
						name: 'currencies',
						title: t('component.report_currencies'),
						icon: 'lucide:coins',
						count: currencyRows.length,
						body: currenciesTab
					}
				]
			: [])
	]}

	<RecordShell
		{ctx}
		of="report"
		mode={view.mode}
		id={report.id}
		lock={t('component.report_locked')}
		actions={reportActions}
		{...manageCtx !== null && (report.warnings ?? []).length > 0
			? { trailing: reportWarnings }
			: {}}
	>
		<Center as="article" measure="wide" layout="stack" gap="lg">
			<ReadonlyMarkdown value={`**${report.headline}**`} />
			{@render part({ title: t('component.report_contents'), body: report.summary })}
			<Stack as="section" gap="md">
				<h2 class="text-heading">{t('component.report_book')}</h2>
				{#if past?.error}
					<p role="alert" class="text-sm text-destructive">{past.error.message}</p>
				{:else if past?.current === undefined}
					<Bound height="18rem">
						<Surface tone="subtle" padding="md" class="h-full w-full" aria-busy="true" />
					</Bound>
				{:else if trend.length > 1}
					<Bound height="18rem">
						<Chart
							{ctx}
							of={trend}
							x="date"
							y="net_assets"
							kind="line"
							title={t('component.report_trend')}
							series_styles={{ net_assets: { label: t('component.dashboard.net_assets') } }}
						/>
					</Bound>
				{/if}
				{#if (report.allocation ?? []).length > 0}
					<Section
						name="allocation"
						icon="lucide:pie-chart"
						title={t('component.report_allocation')}
						default_open={false}
						summary={allocationSummary}
					>
						<Bound height="18rem">
							<Chart
								{ctx}
								of={(report.allocation ?? []).map((one) => ({
									label: assetClassLabel(t, one.label),
									weight: Number(one.weight)
								}))}
								x="label"
								y="weight"
								kind="bar"
								orientation="horizontal"
								title={t('component.report_allocation')}
								series_styles={{ weight: { label: t('component.report_share') } }}
							/>
						</Bound>
					</Section>
				{/if}
				{#if pnlSeries.length > 0}
					<Section
						name="pnl"
						icon="lucide:bar-chart-3"
						title={t('component.report_pnl', { currency: report.base_currency })}
						default_open={false}
						summary={t('component.report_pnl_summary', { count: pnlSeries.length })}
					>
						<Bound height="18rem">
							<Chart
								{ctx}
								of={pnlSeries}
								x="instrument"
								y="profit_and_loss"
								kind="bar"
								orientation="horizontal"
								title={t('component.report_pnl', { currency: report.base_currency })}
								series_styles={{ profit_and_loss: { label: t('component.dashboard.pnl') } }}
							/>
						</Bound>
					</Section>
				{/if}
			</Stack>

			{#if tableTabs.length > 0}
				<Tabs tabs={tableTabs} />
			{/if}

			{#each analysisParts as one, index (index)}
				{@render part(one)}
			{/each}
		</Center>
	</RecordShell>
{/if}
