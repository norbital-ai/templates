<script lang="ts">
	/**
	 * The book at its latest report: net assets and what they are made of, net assets over the reports, allocation by
	 * class and by currency (with the rate each was valued at), each position's P&L as the agent last filed it, and the calls.
	 * A position opens its holding. Its owner runs the report afresh and sees how much of the last run went wrong.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Popover,
		Badge,
		Button,
		Chart,
		EmptyState,
		Icon,
		ReadonlyMarkdown,
		RunStatus,
		Table,
		TableSkeleton,
		format,
		open_record,
		use_act,
		type BadgeVariant,
		type Kind,
		type ShowProps
	} from '@norbital-ai/ui';
	import { AppShell, Bound, Columns, Grid, Inline, Scroll, Stack } from '@norbital-ai/ui/layout';
	let { ctx }: { ctx: PageContext } = $props();

	const mayManage = $derived(
		(ctx.actor?.kind === 'member' && ctx.actor.admin) || ctx.policies.includes('portfolio_manage')
	);
	const act = use_act(ctx);
	/** The run started here, shown until the page closes. */
	let run = $state<string | null>(null);
	let showRun = $state(false);
	const runReport = () => {
		const handle = ctx.run('portfolio_agent', {});
		run = handle.id;
		showRun = true;
		act.run(handle);
	};

	const read = ctx.query({ report: { order_by: { for_date: 'desc' }, limit: 1 } });
	/** The trend plots three figures a report: only those cross for the last 90. */
	const trendRead = ctx.query({
		report: {
			fields: ['for_date', 'net_assets', 'invested', 'cash'],
			order_by: { for_date: 'desc' },
			limit: 90
		}
	});
	const failed = $derived(read.error ?? trendRead.error);
	const latest = $derived(read.current?.report.rows[0]);
	/** The holdings the report's positions name, read only to open them; one renamed since is found by its ticker. */
	const names = $derived((latest?.positions ?? []).map((one) => one.instrument));
	const tickers = $derived((latest?.positions ?? []).flatMap((one) => one.symbol ?? []));
	const held = $derived(
		names.length === 0
			? null
			: ctx.query({
					holding: {
						where: { or: [{ instrument: { in: names } }, { symbol: { in: tickers } }] },
						fields: ['instrument', 'symbol'],
						limit: 2 * names.length
					}
				})
	);
	const openPosition = (position: {
		readonly instrument: string;
		readonly symbol?: string | null;
	}) => {
		const rows = held?.current?.holding.rows ?? [];
		const holding =
			rows.find((row) => row.instrument === position.instrument) ??
			rows.find((row) => row.symbol !== null && row.symbol === position.symbol);
		if (holding !== undefined) open_record('holding', holding.id);
	};

	const day = new Intl.DateTimeFormat(ctx.locale, {
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC'
	});
	const warningCount = $derived(mayManage ? (latest?.warnings?.length ?? 0) : 0);
	const trend = $derived(
		(trendRead.current?.report.rows ?? [])
			.map((one) => ({
				date: day.format(new Date(`${one.for_date}T00:00:00Z`)),
				net_assets: Number(one.net_assets),
				invested: Number(one.invested),
				cash: Number(one.cash)
			}))
			.reverse()
	);
	/** Each position's P&L in the latest report. */
	const pnl = $derived(
		(latest?.positions ?? [])
			.map((one) => ({ line: one.symbol ?? one.instrument, profit_and_loss: Number(one.pnl) }))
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
	const signed = (value: string) => `${value.startsWith('-') ? '' : '+'}${money(value)}`;
	const label = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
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
	const isKeyOf = <T extends Record<string, string>>(
		obj: T,
		key: string
	): key is keyof T & string => Object.hasOwn(obj, key);
	const assetClassLabel = (value: string) =>
		isKeyOf(ASSET_CLASS_KEYS, value) ? ctx.t(ASSET_CLASS_KEYS[value]) : label(value);
	const callLabel = (value: string) =>
		isKeyOf(CALL_KEYS, value) ? ctx.t(CALL_KEYS[value]) : label(value);
	const callVariant = (value: string): BadgeVariant =>
		value === 'buy'
			? 'success'
			: value === 'sell'
				? 'destructive'
				: value === 'watch'
					? 'warning'
					: 'outline';
	const COLORS = [
		'var(--chart-1)',
		'var(--chart-2)',
		'var(--chart-3)',
		'var(--chart-4)',
		'var(--chart-5)'
	];
	const color = (index: number) => COLORS[index % COLORS.length];
</script>

{#snippet dashboardActions()}
	<Inline gap="xs" align="center">
		{#if latest}
			<Button
				variant="outline"
				onclick={() => open_record('report', latest.id)}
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
		{#if mayManage}
			<span class="inline-flex size-8 shrink-0 pointer-coarse:size-11" aria-live="polite">
				{#if run !== null}
					<Popover.Root bind:open={showRun}>
						<Popover.Trigger
							class="inline-flex size-full items-center justify-center rounded-sm hover:bg-accent text-muted-foreground"
							aria-label={ctx.t('component.run_report_description')}
							title={ctx.t('component.run_report_description')}
						>
							<Icon name="lucide:activity" class="size-4" />
						</Popover.Trigger>
						<Popover.Content align="end" max_width={384} class="wrap-anywhere text-sm">
							<RunStatus {ctx} automation="portfolio_agent" {run} />
						</Popover.Content>
					</Popover.Root>
				{/if}
			</span>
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
	</Inline>
{/snippet}

<!-- parts of total assets: a stacked bar of the positive ones, then each with its value and share (a negative one, an
accumulator's mark, keeps its row) -->
{#snippet shares(
	title: string,
	parts: readonly { readonly label: string; readonly value: string; readonly weight: string }[],
	name: (label: string) => string
)}
	<Stack gap="md">
		<h2 class="text-label">{title}</h2>
		<div class="flex h-2.5 overflow-hidden rounded-sm bg-muted" role="img" aria-label={title}>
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
				<Grid tracks="minmax(0,1fr) auto 3.5rem" gap="sm" align="center" class="text-sm">
					<Inline as="span" gap="sm" align="center">
						<span class="size-2 shrink-0 rounded-xs" style:background={color(index)}></span>
						<span class="truncate">{name(part.label)}</span>
					</Inline>
					<span class="text-meta text-right tabular-nums">{money(part.value)}</span>
					<span class="text-right font-medium tabular-nums">{part.weight}%</span>
				</Grid>
			{/each}
		</Stack>
	</Stack>
{/snippet}
{#snippet move({ value }: { value: ShowProps['value'] })}
	{#if typeof value === 'string'}
		{@const down = value.startsWith('-')}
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
{/snippet}
{#snippet callBadge({ value }: { value: ShowProps['value'] })}
	{#if typeof value === 'string'}
		<Badge variant={callVariant(value)}>{callLabel(value)}</Badge>
	{/if}
{/snippet}
{#snippet analysis({ value }: { value: ShowProps['value'] })}
	{#if typeof value === 'string'}<div class="line-clamp-3 max-w-md whitespace-normal">
			<ReadonlyMarkdown {value} />
		</div>{/if}
{/snippet}

<AppShell
	title={ctx.t('component.dashboard.title')}
	description={ctx.t('component.dashboard.description')}
	icon="lucide:layout-dashboard"
	variant="full"
	actions={dashboardActions}
>
	<Scroll name="dashboard" size="fill" min_height="24rem" inset>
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
					<div
						class="h-64 animate-pulse rounded-md border border-border bg-card p-5 motion-reduce:animate-none"
					></div>
					<div
						class="h-64 animate-pulse rounded-md border border-border bg-card p-5 motion-reduce:animate-none"
					></div>
				</Grid>
				<TableSkeleton />
			</Stack>
		{:else if !latest}
			<EmptyState
				title={ctx.t('component.dashboard.no_report')}
				hint={ctx.t(
					mayManage ? 'component.dashboard.no_report_hint' : 'component.dashboard.wait_for_report'
				)}
			/>
		{:else}
			<Stack gap="md">
				<Grid minimum="panel" gap="md">
					<Stack
						as="section"
						gap="md"
						class="rounded-md border border-border bg-card p-5 text-card-foreground"
					>
						<Inline justify="between" align="center" gap="sm">
							<h2 class="text-label">{ctx.t('component.dashboard.net_assets')}</h2>
							<span class="text-meta">
								{format({ kind: 'date' }, latest.for_date, { locale: ctx.locale })}
							</span>
						</Inline>
						<Stack gap="xs">
							<p class="text-metric wrap-anywhere">{money(latest.net_assets)}</p>
							{#if latest.day_change !== null}
								<p
									class={[
										'text-meta tabular-nums',
										latest.day_change.startsWith('-') ? 'text-destructive' : 'text-success'
									]}
								>
									{ctx.t('component.dashboard.since_last', { change: signed(latest.day_change) })}
								</p>
							{/if}
						</Stack>
						<Columns count={2} gap="md" collapse="none">
							{#each [[ctx.t('component.dashboard.invested'), latest.invested], [ctx.t('component.dashboard.cash'), latest.cash], [ctx.t('component.dashboard.owed'), latest.liabilities], [ctx.t('component.dashboard.unrealised'), latest.unrealised_pl]] as const as [title, value] (title)}
								<Stack gap="xs">
									<p class="text-meta">{title}</p>
									<p class="text-metric">{money(value)}</p>
								</Stack>
							{/each}
						</Columns>
					</Stack>
					<Stack
						as="section"
						gap="md"
						class="rounded-md border border-border bg-card p-5 text-card-foreground"
					>
						<h2 class="text-label">{ctx.t('component.dashboard.net_assets_over_time')}</h2>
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
				</Grid>
				<Grid minimum="panel" gap="md">
					<section class="rounded-md border border-border bg-card p-5 text-card-foreground">
						{@render shares(
							ctx.t('component.dashboard.allocation'),
							latest.allocation ?? [],
							assetClassLabel
						)}
					</section>
					<section class="rounded-md border border-border bg-card p-5 text-card-foreground">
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
					</section>
				</Grid>
				<Stack
					as="section"
					gap="md"
					class="rounded-md border border-border bg-card p-5 text-card-foreground"
				>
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
				<Stack
					as="section"
					gap="md"
					class="rounded-md border border-border bg-card p-5 text-card-foreground"
				>
					<Inline justify="between" align="center" gap="sm">
						<h2 class="text-label">{ctx.t('component.dashboard.positions_calls')}</h2>
						<span class="text-meta">{ctx.t('component.dashboard.positions_click_hint')}</span>
					</Inline>
					<Table
						{ctx}
						of={latest.positions ?? []}
						embedded
						controlled
						on_open={openPosition}
						columns={[
							{ field: 'instrument', label: ctx.t('component.report_instrument') },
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
							{ field: 'analysis', label: ctx.t('component.dashboard.analysis'), cell: analysis }
						]}
					/>
				</Stack>
			</Stack>
		{/if}
	</Scroll>
</AppShell>
