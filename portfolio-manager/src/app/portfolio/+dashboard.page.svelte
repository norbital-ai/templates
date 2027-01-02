<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		CellOverflow,
		Chart,
		EmptyState,
		Icon,
		Popover,
		RunStatus,
		Surface,
		Table,
		TableSkeleton,
		format,
		sum_money,
		use_act,
		type Kind,
		type ShowProps
	} from '@norbital-ai/ui';
	import { AppShell, Bound, Cluster, Grid, Inline, Scroll, Stack } from '@norbital-ai/ui/layout';
	import { assetClassLabel, callLabel, callVariant } from '../../lib/portfolio/labels.ts';
	import { unlinked } from '../../service/market/+service.ts';

	let { ctx }: { ctx: AppPageContext<'portfolio', 'dashboard'> } = $props();

	const manageCtx = $derived(ctx.for('portfolio_manage'));
	const act = use_act(ctx);
	let run = $state<string | null>(null);
	let showRun = $state(false);
	const runReport = () => {
		if (manageCtx === null) return;
		const handle = manageCtx.run('portfolio_agent', {});
		run = handle.id;
		showRun = true;
		act.run(handle);
	};

	const read = ctx.query.report({ name: 'default', order_by: { for_date: 'desc' }, limit: 1 });
	const trendRead = ctx.query.report({
		name: 'trend',
		order_by: { for_date: 'desc' },
		limit: 90
	});
	const failed = $derived(read.error ?? trendRead.error);
	const latest = $derived(read.current?.rows[0]);

	const day = $derived(
		new Intl.DateTimeFormat(ctx.locale, {
			month: 'short',
			day: 'numeric',
			timeZone: 'UTC'
		})
	);
	const warningCount = $derived(manageCtx !== null ? (latest?.warnings?.length ?? 0) : 0);

	const trend = $derived(
		(trendRead.current?.rows ?? [])
			.map((one) => ({
				date: day.format(new Date(`${one.for_date}T00:00:00Z`)),
				net_assets: Number(one.net_assets),
				invested: Number(one.invested),
				cash: Number(one.cash)
			}))
			.reverse()
	);

	const positionRows = $derived.by(() => {
		if (!latest) return [];
		const raw = latest.positions ?? [];
		const counts = new Map<string, number>();
		for (const one of raw) {
			const label = one.symbol ?? one.instrument;
			counts.set(label, (counts.get(label) ?? 0) + 1);
		}
		return raw.map((one) => {
			const shortName = one.symbol ?? one.instrument;
			const dup = (counts.get(shortName) ?? 0) > 1;
			const displayInstrument = dup ? `${one.instrument} (${one.currency})` : one.instrument;
			const chartLabel = dup ? `${shortName} (${one.currency})` : shortName;
			const summaryText =
				one.headline ?? (one.analysis ? unlinked(one.analysis).replace(/\*\*/g, '') : null);
			return {
				...one,
				base_currency: latest.base_currency,
				display_instrument: displayInstrument,
				chart_label: chartLabel,
				summary_text: summaryText
			};
		});
	});

	const pnl = $derived(
		positionRows
			.filter((one) => one.pnl !== null)
			.map((one) => ({ line: one.chart_label, profit_and_loss: Number(one.pnl) }))
			.sort((a, b) => b.profit_and_loss - a.profit_and_loss)
	);

	const baseMoneyKind = $derived<Kind>({
		kind: 'money',
		...(latest ? { currency: latest.base_currency } : {}),
		optional: true
	});
	const money = (value: string | null | undefined) =>
		value == null || latest === undefined
			? '—'
			: format({ kind: 'money' }, value, { locale: ctx.locale, currency: latest.base_currency });
	const signedMoney = (value: string) => {
		const num = Number(value);
		if (!Number.isFinite(num) || num === 0) return money(value);
		return `${num < 0 ? '' : '+'}${money(value)}`;
	};
	const deltaTone = (value: string) => {
		const num = Number(value);
		if (!Number.isFinite(num) || num === 0) return 'text-muted-foreground';
		return num < 0 ? 'text-destructive' : 'text-success';
	};

	const COLORS = [
		'var(--chart-1)',
		'var(--chart-2)',
		'var(--chart-3)',
		'var(--chart-4)',
		'var(--chart-5)'
	];
	const color = (index: number) => COLORS[index % COLORS.length];
</script>

{#snippet shares(
	title: string,
	parts: readonly { readonly label: string; readonly value: string; readonly weight: string }[],
	name: (label: string) => string
)}
	<Stack gap="md">
		<h2 class="text-label">{title}</h2>
		<div
			class="h-2.5 w-full rounded-sm bg-muted"
			style="display: flex; overflow: hidden;"
			role="img"
			aria-label={title}
		>
			{#each parts as part, index (part.label)}
				<span
					class="min-w-0 basis-0"
					style:flex-grow={Math.max(0, Number(part.weight))}
					style:background={color(index)}
				></span>
			{/each}
		</div>
		<Stack gap="sm">
			{#each parts as part, index (part.label)}
				{@const labelText = name(part.label)}
				<Cluster justify="between" align="center" gap="xs" class="text-sm">
					<Inline as="span" gap="sm" align="center" class="min-w-0">
						<span class="size-2 shrink-0 rounded-xs" style:background={color(index)}></span>
						<CellOverflow text={labelText}>
							<span>{labelText}</span>
						</CellOverflow>
					</Inline>
					<Inline as="span" gap="sm" align="center" class="shrink-0">
						<span class="text-meta whitespace-nowrap tabular-nums">{money(part.value)}</span>
						<span class="min-w-[4.5ch] text-right font-medium whitespace-nowrap tabular-nums">
							{part.weight}%
						</span>
					</Inline>
				</Cluster>
			{/each}
		</Stack>
	</Stack>
{/snippet}

{#snippet move({ value }: { value: ShowProps['value'] })}
	{#if typeof value === 'string'}
		{@const numeric = Number(value)}
		{#if !Number.isFinite(numeric) || numeric === 0}
			<span class="text-muted-foreground tabular-nums">0.00%</span>
		{:else}
			{@const down = numeric < 0}
			<Inline
				as="span"
				gap="xs"
				align="center"
				justify="end"
				class={['tabular-nums', down ? 'text-destructive' : 'text-success']}
			>
				<Icon name={down ? 'lucide:arrow-down' : 'lucide:arrow-up'} class="size-3.5 shrink-0" />
				<span>{value.replace(/^-/, '')}%</span>
			</Inline>
		{/if}
	{/if}
{/snippet}

{#snippet callBadge({ value }: { value: ShowProps['value'] })}
	{#if typeof value === 'string'}
		<Badge variant={callVariant(value)}>{callLabel(ctx.t, value)}</Badge>
	{/if}
{/snippet}

{#snippet summaryCell({ value }: { value: ShowProps['value'] })}
	{#if typeof value === 'string'}
		<CellOverflow text={value}>{value}</CellOverflow>
	{/if}
{/snippet}

<AppShell
	title={ctx.t('component.dashboard.title')}
	description={ctx.t('component.dashboard.description')}
	icon="lucide:layout-dashboard"
	variant="full"
>
	<Scroll name="dashboard" size="fill" min_height="24rem" inset>
		<Stack gap="md">
			{#if latest || manageCtx !== null}
				<Cluster justify="between" align="center" gap="sm">
					<span class="text-meta tabular-nums">
						{#if latest}
							{format({ kind: 'date' }, latest.for_date, { locale: ctx.locale })}
						{/if}
					</span>
					<Cluster gap="xs" align="center">
						{#if latest}
							<Button
								variant="outline"
								onclick={() => ctx.open('report', latest.id)}
								{...warningCount
									? { hint: ctx.t('component.warnings.title', { count: warningCount }) }
									: {}}
								{@attach ctx.ui.landmarks?.anchor('latest')}
							>
								<Icon
									name={warningCount ? 'lucide:triangle-alert' : 'lucide:newspaper'}
									class={warningCount ? 'size-4 text-tone-warning-text' : 'size-4'}
								/>
								<span>{ctx.t('component.dashboard.open_report')}</span>
							</Button>
						{/if}
						{#if manageCtx !== null && run !== null}
							<Popover.Root bind:open={showRun}>
								<Popover.Trigger>
									{#snippet child({ props })}
										<Button
											{...props}
											variant="ghost"
											size="icon"
											aria-label={ctx.t('component.run_report_description')}
											hint={ctx.t('component.run_report_description')}
										>
											<Icon name="lucide:activity" class="size-4" />
										</Button>
									{/snippet}
								</Popover.Trigger>
								<Popover.Content align="end" max_width={384} class="wrap-anywhere text-sm">
									<RunStatus ctx={manageCtx} automation="portfolio_agent" {run} />
								</Popover.Content>
							</Popover.Root>
						{/if}
						{#if manageCtx !== null}
							<Button
								variant="brand"
								disabled={act.pending}
								onclick={runReport}
								{@attach ctx.ui.landmarks?.anchor('run')}
							>
								<Icon name="lucide:sparkles" class="size-4" />
								<span>{ctx.t('component.run_report')}</span>
							</Button>
						{/if}
					</Cluster>
				</Cluster>
			{/if}

			{#if failed}
				<EmptyState title={ctx.t('component.dashboard.read_failed')} hint={String(failed)} />
			{:else if read.current === undefined || trendRead.current === undefined}
				<Stack
					gap="md"
					role="status"
					aria-busy="true"
					aria-label={ctx.t('component.dashboard.loading')}
				>
					<Grid minimum="panel" gap="md">
						<Surface tone="card" padding="md">
							<Stack gap="md">
								<div class="h-4 w-28 rounded-sm bg-muted/50"></div>
								<div class="h-8 w-44 rounded-sm bg-muted/50"></div>
								<Grid as="dl" minimum="compact" data-metrics gap="md">
									{#each [0, 1, 2, 3] as idx (idx)}
										<Stack gap="xs">
											<dt class="h-3.5 w-16 rounded-sm bg-muted/50"></dt>
											<dd class="h-6 w-24 rounded-sm bg-muted/50"></dd>
										</Stack>
									{/each}
								</Grid>
							</Stack>
						</Surface>
						<Surface tone="card" padding="md">
							<Bound height="16rem">
								<div class="h-full w-full rounded-sm bg-muted/50"></div>
							</Bound>
						</Surface>
					</Grid>
					<TableSkeleton />
				</Stack>
			{:else if !latest}
				<EmptyState
					title={ctx.t('component.dashboard.no_report')}
					hint={ctx.t(
						manageCtx !== null
							? 'component.dashboard.no_report_hint'
							: 'component.dashboard.wait_for_report'
					)}
				/>
			{:else}
				<Grid minimum="panel" gap="md">
					<Surface as="section" tone="card" padding="md">
						<Stack gap="md">
							<Cluster justify="between" align="center" gap="sm">
								<h2 class="text-label">{ctx.t('component.dashboard.net_assets')}</h2>
								<span class="text-meta tabular-nums">
									{format({ kind: 'date' }, latest.for_date, { locale: ctx.locale })}
								</span>
							</Cluster>
							<Stack gap="xs">
								<p class="text-metric whitespace-nowrap tabular-nums">{money(latest.net_assets)}</p>
								{#if latest.day_change !== null}
									<p class={['text-meta tabular-nums', deltaTone(latest.day_change)]}>
										{ctx.t('component.dashboard.since_last', {
											change: signedMoney(latest.day_change)
										})}
									</p>
								{/if}
							</Stack>
							<Grid as="dl" minimum="compact" data-metrics gap="md">
								{#each [[ctx.t('component.dashboard.invested'), latest.invested], [ctx.t('component.dashboard.cash'), latest.cash], [ctx.t('component.dashboard.owed'), latest.liabilities], [ctx.t('component.dashboard.unrealised'), latest.unrealised_pl]] as const as [title, value] (title)}
									<Stack gap="xs">
										<dt class="text-meta">{title}</dt>
										<dd class="text-metric whitespace-nowrap tabular-nums">{money(value)}</dd>
									</Stack>
								{/each}
							</Grid>
						</Stack>
					</Surface>

					<Surface as="section" tone="card" padding="md">
						<Stack gap="md">
							<Cluster justify="between" align="center" gap="sm">
								<h2 class="text-label">{ctx.t('component.dashboard.net_assets_over_time')}</h2>
								{#if trendRead.current.total > trend.length}
									<span class="text-meta">
										{ctx.t('component.dashboard.trend_window', {
											count: trend.length,
											total: trendRead.current.total
										})}
									</span>
								{/if}
							</Cluster>
							{#if trend.length > 1}
								<Bound height="18rem">
									<Chart
										{ctx}
										of={trend}
										x="date"
										y={['net_assets', 'invested', 'cash']}
										kind="line"
										series_styles={{
											net_assets: { label: ctx.t('component.dashboard.net_assets') },
											invested: { label: ctx.t('component.dashboard.invested') },
											cash: { label: ctx.t('component.dashboard.cash') }
										}}
									/>
								</Bound>
							{:else}
								<p class="text-meta">{ctx.t('component.dashboard.trend_start')}</p>
							{/if}
						</Stack>
					</Surface>
				</Grid>

				<Grid minimum="panel" gap="md">
					<Surface as="section" tone="card" padding="md">
						{@render shares(
							ctx.t('component.dashboard.allocation'),
							latest.allocation ?? [],
							(value) => assetClassLabel(ctx.t, value)
						)}
					</Surface>
					<Surface as="section" tone="card" padding="md">
						{@render shares(
							ctx.t('component.dashboard.currencies'),
							(latest.exposure ?? []).map((one) => ({ ...one, label: one.currency })),
							(code) => {
								const rate = latest.fx_used?.find(
									(one) => one.pair === `${code}/${latest.base_currency}`
								);
								return code === latest.base_currency || rate === undefined
									? code
									: `${code} · ${rate.rate}`;
							}
						)}
					</Surface>
				</Grid>

				<Surface as="section" tone="card" padding="md">
					<Stack gap="md">
						<h2 class="text-label">{ctx.t('component.dashboard.pnl_by_position')}</h2>
						{#if pnl.length > 0}
							<Bound height="18rem">
								<Chart
									{ctx}
									of={pnl}
									x="line"
									y="profit_and_loss"
									kind="bar"
									orientation="horizontal"
									series_styles={{
										profit_and_loss: { label: ctx.t('component.dashboard.pnl') }
									}}
								/>
							</Bound>
						{:else}
							<p class="text-meta">{ctx.t('component.dashboard.pnl_waiting')}</p>
						{/if}
					</Stack>
				</Surface>

				<Bound size="viewport">
					<Table
						{ctx}
						of={positionRows}
						on_open={(row) => ctx.open('holding', row.holding_id)}
						toolbar={{
							title: ctx.t('component.dashboard.positions_calls'),
							description: ctx.t('component.dashboard.positions_click_hint')
						}}
						selection_matrix_aggregation={{
							value: sum_money(ctx.t('component.dashboard.value'), {
								currency_field: 'base_currency',
								currency: latest.base_currency
							}),
							pnl: sum_money(ctx.t('component.dashboard.pnl'), {
								currency_field: 'base_currency',
								currency: latest.base_currency
							})
						}}
						columns={[
							{ field: 'display_instrument', label: ctx.t('component.report_instrument') },
							{ field: 'call', label: ctx.t('component.report_call'), cell: callBadge },
							{
								field: 'value',
								label: ctx.t('component.dashboard.value'),
								kind: baseMoneyKind,
								align: 'end'
							},
							{
								field: 'weight',
								label: ctx.t('component.dashboard.weight'),
								kind: { kind: 'decimal', scale: 2, optional: true },
								align: 'end'
							},
							{
								field: 'change_pct',
								label: ctx.t('component.dashboard.day'),
								cell: move,
								align: 'end'
							},
							{
								field: 'pnl',
								label: ctx.t('component.dashboard.pnl'),
								kind: baseMoneyKind,
								align: 'end'
							},
							{
								field: 'summary_text',
								label: ctx.t('component.dashboard.analysis'),
								cell: summaryCell
							}
						]}
					/>
				</Bound>
			{/if}
		</Stack>
	</Scroll>
</AppShell>
