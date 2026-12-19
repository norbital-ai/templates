<script lang="ts">
	/**
	 * The day's report as a client reads it, top to bottom, in Markdown: the date and the lead, what is in it, the book at
	 * a glance (net assets over the recent reports, allocation, the P&L of each line in the report), the markets as a
	 * plain table with its data line and the move, then one section per line with cited news. Every claim links its
	 * source. The PDF, sent or downloaded, is this view printed: the charts carry axes and legends, so they read on paper.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Popover,
		Alert,
		Badge,
		Button,
		Chart,
		Icon,
		ReadonlyMarkdown,
		RecordShell,
		RunStatus,
		format,
		use_act,
		type RecordView
	} from '@norbital-ai/ui';
	import { Inline, Stack } from '@norbital-ai/ui/layout';
	let { ctx, view }: { ctx: PageContext; view: RecordView<'report'> } = $props();
	type ReportRecord = Extract<RecordView<'report'>, { mode: 'view' | 'edit' }>['record'];
	const t = ctx.t;
	const act = use_act(ctx);
	/** What the run could not do is its owner's to act on; a client's view, and the PDF, leave it out. */
	const mayManage = $derived(
		(ctx.actor?.kind === 'member' && ctx.actor.admin) || ctx.policies.includes('portfolio_manage')
	);

	const past = $derived(
		view.mode === 'create'
			? null
			: ctx.query({
					report: {
						where: { for_date: { lte: view.record.for_date } },
						order_by: { for_date: 'desc' },
						fields: ['for_date', 'net_assets'],
						limit: 30
					}
				})
	);
	const day = new Intl.DateTimeFormat(ctx.locale, {
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC'
	});
	const trend = $derived(
		(past?.current?.report.rows ?? [])
			.map((one) => ({
				date: day.format(new Date(`${one.for_date}T00:00:00Z`)),
				net_assets: Number(one.net_assets)
			}))
			.reverse()
	);
	const decimal = (value: string) =>
		format({ kind: 'decimal', scale: 2 }, value, { locale: ctx.locale });
	/**
	 * The book by currency as a plain Markdown table: the rate the run valued it at (base per unit, from `fx_used`), its
	 * value in base and its share of total assets.
	 */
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
	/**
	 * Every position as the run valued it, a plain Markdown table: value and P&L in base, its weight, the day's move and
	 * the call where the agent made one.
	 */
	const positionTable = (base: string, rows: NonNullable<ReportRecord['positions']>) =>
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
						(one.symbol ?? one.instrument).replaceAll('|', '\\|'),
						decimal(one.value),
						`${one.weight}%`,
						move(one.change_pct),
						decimal(one.pnl),
						move(one.pnl_pct),
						callLabel(one.call)
					].join(' | ')} |`
			)
		].join('\n');
	/** A change as the table shows it: ▲ or ▼ and the percentage. */
	const move = (value: string | null | undefined) =>
		value == null ? '—' : `${value.startsWith('-') ? '▼' : '▲'} ${value.replace(/^-/, '')}%`;
	const word = (value: string | null | undefined) =>
		value == null ? '—' : value.charAt(0).toUpperCase() + value.slice(1);
	const ASSET_CLASS_KEYS = {
		equity: 'models.holding.fields.asset_class.equity',
		structured: 'models.holding.fields.asset_class.structured',
		fund: 'models.holding.fields.asset_class.fund',
		bond: 'models.holding.fields.asset_class.bond',
		metal: 'models.holding.fields.asset_class.metal',
		cash: 'models.holding.fields.asset_class.cash',
		loan: 'models.holding.fields.asset_class.loan',
		other: 'models.holding.fields.asset_class.other'
	} as const;
	const CALL_KEYS = {
		buy: 'models.holding.fields.call.buy',
		sell: 'models.holding.fields.call.sell',
		hold: 'models.holding.fields.call.hold',
		watch: 'models.holding.fields.call.watch'
	} as const;
	const TREND_KEYS = {
		up: 'models.holding.fields.trend.up',
		sideways: 'models.holding.fields.trend.sideways',
		down: 'models.holding.fields.trend.down'
	} as const;
	const PRESSURE_KEYS = {
		buying: 'models.holding.fields.pressure.buying',
		balanced: 'models.holding.fields.pressure.balanced',
		selling: 'models.holding.fields.pressure.selling'
	} as const;
	const isKeyOf = <T extends Record<string, string>>(
		obj: T,
		key: string
	): key is keyof T & string => Object.hasOwn(obj, key);
	const callLabel = (value: string | null | undefined) =>
		value == null ? '—' : isKeyOf(CALL_KEYS, value) ? t(CALL_KEYS[value]) : word(value);
	const trendLabel = (value: string | null | undefined) =>
		value == null ? '—' : isKeyOf(TREND_KEYS, value) ? t(TREND_KEYS[value]) : word(value);
	const pressureLabel = (value: string | null | undefined) =>
		value == null ? '—' : isKeyOf(PRESSURE_KEYS, value) ? t(PRESSURE_KEYS[value]) : word(value);
	const assetClassLabel = (value: string) =>
		isKeyOf(ASSET_CLASS_KEYS, value) ? t(ASSET_CLASS_KEYS[value]) : word(value);
	/** The markets as a plain Markdown table: the level, the move over a day, week, month and year, trend and pressure. */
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
						move(one.change_pct),
						move(one.change_1w_pct),
						move(one.change_1m_pct),
						move(one.change_1y_pct),
						trendLabel(one.trend),
						pressureLabel(one.pressure)
					].join(' | ')} |`
			)
		].join('\n');

	/** The report below its lead, in order: each part a heading and its Markdown. */
	const partsOf = (report: ReportRecord) => [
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
						body: positionTable(report.base_currency, report.positions ?? [])
					}
				]
			: []),
		...(report.positions ?? []).flatMap((item) =>
			item.analysis && item.call && item.headline
				? [
						{
							title: item.headline,
							over: `${item.symbol ?? item.instrument} · ${callLabel(item.call)}`,
							body: item.analysis
						}
					]
				: []
		)
	];
	let pdf = $state<string | null>(null);
	/** The PDF its subscribers were sent: this view, printed by the host. */
	const download = (id: ReportRecord['id']) => {
		const handle = ctx.run('report_pdf', { report: [id] });
		pdf = handle.id;
		act.run(handle);
	};
</script>

{#snippet part(one: ReturnType<typeof partsOf>[number] | undefined)}
	{#if one !== undefined}
		<section class="flex flex-col gap-1">
			{#if 'over' in one}<p class="text-overline">{one.over}</p>{/if}
			<h2 class="text-heading">{one.title}</h2>
			<ReadonlyMarkdown value={one.body} />
		</section>
	{/if}
{/snippet}

{#if view.mode === 'create'}
	<RecordShell {ctx} of="report" mode="create" values={view.values} />
{:else}
	{@const report = view.record}
	{@const [contents, ...rest] = partsOf(report)}
	{#snippet reportActions()}
		<Button variant="outline" disabled={act.pending} onclick={() => download(report.id)}>
			<Icon name="lucide:file-down" class="size-4" />
			<span>{t('component.report_download_pdf')}</span>
		</Button>
	{/snippet}
	<!-- read-only for everyone, admins too: a report is what the agent saw that day -->
	<RecordShell
		{ctx}
		of="report"
		mode={view.mode}
		id={report.id}
		lock={t('component.report_locked')}
		actions={reportActions}
	>
		{#snippet trailing()}<span
				class="inline-flex size-8 shrink-0 pointer-coarse:size-11"
				aria-live="polite"
			>
				{#if mayManage && (report.warnings ?? []).length > 0}
					<Popover.Root>
						<Popover.Trigger
							class="inline-flex size-full items-center justify-center rounded-sm hover:bg-accent text-tone-warning-text"
							aria-label={t('component.warnings.title', { count: report.warnings?.length ?? 0 })}
							title={t('component.warnings.title', { count: report.warnings?.length ?? 0 })}
						>
							<Icon name="lucide:triangle-alert" class="size-4" />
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
												onclick={() => act.run(ctx.run('portfolio_agent', {}))}
											>
												{t('component.run_report')}
											</Button>
										</Inline>
										<ul class="flex flex-col gap-1">
											{#each report.warnings ?? [] as warning, index (index)}
												<li>
													<Badge variant="outline">
														{t(`component.warnings.${warning.category}`)}
													</Badge>
													{warning.subject}: {warning.message}
												</li>
											{/each}
										</ul>
									</Stack>
								</Alert.Description>
							</Alert.Root>
						</Popover.Content>
					</Popover.Root>
				{/if}
			</span>{/snippet}
		<article class="flex max-w-4xl flex-col gap-6">
			<ReadonlyMarkdown value={`**${report.headline}**`} />
			{@render part(contents)}
			<section class="flex flex-col gap-4">
				<h2 class="text-heading">{t('component.report_book')}</h2>
				{#if past?.error}
					<p role="alert" class="text-sm text-destructive">{past.error.message}</p>
				{:else if past?.current === undefined}
					<div aria-busy="true"></div>
				{:else if trend.length > 1}
					<Chart
						{ctx}
						of={trend}
						x="date"
						y="net_assets"
						kind="line"
						title={t('component.report_trend')}
						series_styles={{ net_assets: { label: t('component.dashboard.net_assets') } }}
					/>
				{/if}
				{#if (report.allocation ?? []).length > 0}
					<Chart
						{ctx}
						of={(report.allocation ?? []).map((one) => ({
							...one,
							label: assetClassLabel(one.label)
						}))}
						x="label"
						y="weight"
						kind="bar"
						orientation="horizontal"
						title={t('component.report_allocation')}
						series_styles={{ weight: { label: t('component.report_share') } }}
					/>
				{/if}
				{#if (report.positions ?? []).length > 0}
					<Chart
						{ctx}
						of={(report.positions ?? []).map((one) => ({
							instrument: one.instrument,
							profit_and_loss: one.pnl
						}))}
						x="instrument"
						y="profit_and_loss"
						kind="bar"
						orientation="horizontal"
						title={t('component.report_pnl', { currency: report.base_currency })}
						series_styles={{ profit_and_loss: { label: t('component.dashboard.pnl') } }}
					/>
				{/if}
			</section>
			{#each rest as one, index (index)}
				{@render part(one)}
			{/each}
			{#if pdf !== null}
				<RunStatus {ctx} automation="report_pdf" run={pdf} download />
			{/if}
		</article>
	</RecordShell>
{/if}
