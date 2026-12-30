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
		Surface,
		format,
		use_act
	} from '@norbital-ai/ui';
	import { Bound, Center, Inline, Stack } from '@norbital-ai/ui/layout';
	import {
		assetClassLabel,
		callLabel,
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

	const currencyTable = (
		base: string,
		exposure: NonNullable<ReportRecord['exposure']>,
		rates: NonNullable<ReportRecord['fx_used']>
	) =>
		[
			`| ${t('component.report_currency')} | ${t('component.report_rate', { base })} | ${t('component.report_value', { base })} | ${t('component.report_share')} |`,
			'| --- | ---: | ---: | ---: |',
			...exposure.map((one) => {
				const rate =
					one.currency === base
						? '1'
						: rates.find((r) => r.pair === `${one.currency}/${base}`)?.rate;
				return `| ${one.currency} | ${rate ?? '—'} | ${decimal(one.value)} | ${one.weight}% |`;
			})
		].join('\n');

	const positionTable = (
		base: string,
		rows: NonNullable<ReportRecord['positions']>,
		counts: ReadonlyMap<string, number>
	) =>
		[
			`| ${[
				t('component.report_position'),
				t('component.report_value', { base }),
				t('component.report_share'),
				t('component.report_change'),
				t('component.report_pnl_column', { base }),
				t('component.report_pnl_pct'),
				t('component.report_call')
			].join(' | ')} |`,
			'| --- | ---: | ---: | ---: | ---: | ---: | --- |',
			...rows.map(
				(one) =>
					`| ${[
						positionLabel(one, counts).replaceAll('|', '\\|'),
						decimal(one.value),
						`${one.weight}%`,
						formatSignedPct(one.change_pct),
						one.pnl == null ? '—' : decimal(one.pnl),
						formatSignedPct(one.pnl_pct),
						callLabel(t, one.call)
					].join(' | ')} |`
			)
		].join('\n');

	const marketTable = (rows: NonNullable<ReportRecord['markets']>) =>
		[
			`| ${[
				t('component.report_instrument'),
				t('component.report_level'),
				t('component.report_change'),
				t('component.report_week'),
				t('component.report_month'),
				t('component.report_year'),
				t('component.report_trend_column'),
				t('component.report_pressure')
			].join(' | ')} |`,
			'| --- | ---: | ---: | ---: | ---: | ---: | --- | --- |',
			...rows.map(
				(one) =>
					`| ${[
						one.instrument.replaceAll('|', '\\|'),
						decimal(one.level),
						formatSignedPct(one.change_pct),
						formatSignedPct(one.change_1w_pct),
						formatSignedPct(one.change_1m_pct),
						formatSignedPct(one.change_1y_pct),
						trendLabel(t, one.trend),
						pressureLabel(t, one.pressure)
					].join(' | ')} |`
			)
		].join('\n');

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

	const partsOf = (report: ReportRecord, counts: ReadonlyMap<string, number>) => [
		{ title: t('component.report_contents'), body: report.summary },
		...((report.exposure ?? []).length > 0
			? [
					{
						title: t('component.report_currencies'),
						body: currencyTable(report.base_currency, report.exposure ?? [], report.fx_used ?? [])
					}
				]
			: []),
		{
			title: t('component.report_markets'),
			body: [
				...((report.markets ?? []).length > 0 ? [marketTable(report.markets ?? [])] : []),
				report.market_view ?? ''
			].join('\n\n')
		},
		...((report.positions ?? []).length > 0
			? [
					{
						title: t('component.report_positions'),
						body: positionTable(report.base_currency, report.positions ?? [], counts)
					}
				]
			: []),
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

{#snippet part(one: ReturnType<typeof partsOf>[number] | undefined)}
	{#if one !== undefined}
		<Stack as="section" gap="xs">
			{#if 'over' in one}<p class="text-overline">{one.over}</p>{/if}
			<h2 class="text-heading">{one.title}</h2>
			<ReadonlyMarkdown value={one.body} />
		</Stack>
	{/if}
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
	{@const [contents, ...rest] = partsOf(report, nameCounts)}
	{@const pnlSeries = (report.positions ?? [])
		.filter((one) => one.pnl !== null)
		.map((one) => ({
			instrument: positionLabel(one, nameCounts),
			profit_and_loss: Number(one.pnl)
		}))}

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
							title={t('component.warnings.title', { count: report.warnings?.length ?? 0 })}
						>
							<Icon name="lucide:triangle-alert" class="size-4" />
						</Button>
					{/snippet}
				</Popover.Trigger>
				<Popover.Content align="end" max_width={384} class="wrap-anywhere text-sm">
					<Alert.Root variant="warning">
						<Alert.Description>
							<Stack gap="sm">
								<Inline justify="between" align="center" gap="sm">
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
								</Inline>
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
			{@render part(contents)}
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
				{/if}
				{#if pnlSeries.length > 0}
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
				{/if}
			</Stack>
			{#each rest as one, index (index)}
				{@render part(one)}
			{/each}
		</Center>
	</RecordShell>
{/if}
