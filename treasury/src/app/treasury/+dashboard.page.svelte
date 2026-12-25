<script lang="ts">
	/**
	 * Where the group stands: limit, used, available and earmarked across the banks, usage per bank, what falls due,
	 * the cost of funds now, over a chosen period and month by month, and the latest month-end status; every figure is
	 * USD and comes from the shared helpers. Beside it, everything needing attention: a row opens its record, and its
	 * button reads a document again or earmarks an order.
	 */
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		Chart,
		Combobox,
		EmptyState,
		FieldControl,
		Icon,
		Table,
		TableSkeleton,
		Tabs,
		TimeInput,
		TimeRangeInput,
		format,
		open_record,
		use_act,
		value_object,
		type Value
	} from '@norbital-ai/ui';
	import { AppShell, Bound, Cluster, Grid, Inline, Scroll, Stack } from '@norbital-ai/ui/layout';
	import { attention, needsAttention, type AttentionItem } from '../../lib/attention.js';
	import { addDays, addMonths, monthEnd, monthStart } from '../../lib/calculations.js';
	import { readAgain } from '../../lib/reading.js';
	import {
		costOfFundsTrend,
		maturities,
		maturityLadder,
		periodCost,
		simpleRate,
		utilisation,
		weightedRate
	} from '../../lib/treasury.js';
	let { ctx }: { ctx: PageContext } = $props();
	const t = ctx.t;
	const act = use_act(ctx);
	const admin = $derived(ctx.actor?.kind === 'member' && ctx.actor.admin);
	const mayRead = $derived(admin || ctx.policies.includes('treasury'));
	const mayEarmark = $derived(mayRead || ctx.policies.includes('finance'));

	const months = new Intl.DateTimeFormat(ctx.locale, {
		month: 'short',
		year: '2-digit',
		timeZone: 'UTC'
	});
	/** A `YYYY-MM` month as the locale names it. */
	const monthLabel = (month: string) => months.format(new Date(`${month}-01T00:00:00Z`));
	const shortMonth = new Intl.DateTimeFormat(ctx.locale, { month: 'short', timeZone: 'UTC' });
	/** Show the year only on the first tick and January so chart axes stay uncluttered. */
	const axisMonth = (month: string, first: boolean) =>
		first || month.endsWith('-01')
			? monthLabel(month)
			: shortMonth.format(new Date(`${month}-01T00:00:00Z`));
	const day = ctx.clock('day');
	/** The morning notice opens the attention list. */
	let tab = $state(
		new URL(location.href).searchParams.get('tab') === 'attention' ? 'attention' : 'position'
	);
	let picked = $state<string | null>(null);
	const as_of = $derived(picked ?? day.today);

	// the cost-of-funds period: quick picks counted from the as-of day; the financial year starts 1 April
	type PeriodPreset = 'month' | 'last_month' | 'quarter' | 'fy' | 'year';
	type PeriodSelection =
		| { readonly kind: 'preset'; readonly preset: PeriodPreset }
		| { readonly kind: 'custom'; readonly from: string; readonly to: string };
	const PRESET_ORDER: readonly PeriodPreset[] = ['month', 'last_month', 'quarter', 'fy', 'year'];
	const decodeRange = (value: Value): { readonly from: string; readonly to: string } | null =>
		value_object(value) && typeof value.from === 'string' && typeof value.to === 'string'
			? { from: value.from, to: value.to }
			: null;
	const fy = $derived(
		`${Number(as_of.slice(0, 4)) - (Number(as_of.slice(5, 7)) < 4 ? 1 : 0)}-04-01`
	);
	const presets = $derived<
		Record<PeriodPreset, { readonly label: string; readonly from: string; readonly to: string }>
	>({
		month: {
			label: t('app.dashboard.this_month'),
			from: monthStart(as_of),
			to: as_of
		},
		last_month: {
			label: t('app.dashboard.last_month'),
			from: monthStart(addMonths(as_of, -1)),
			to: monthEnd(addMonths(as_of, -1))
		},
		quarter: {
			label: t('app.dashboard.last_quarter'),
			from: addMonths(as_of, -3),
			to: as_of
		},
		fy: { label: t('app.dashboard.financial_year'), from: fy, to: as_of },
		year: {
			label: t('app.dashboard.last_12_months'),
			from: addDays(as_of, -364),
			to: as_of
		}
	});
	let period = $state<PeriodSelection>({ kind: 'preset', preset: 'month' });
	const window = $derived(
		period.kind === 'custom'
			? { from: period.from, to: period.to }
			: { from: presets[period.preset].from, to: presets[period.preset].to }
	);
	// settled lines only as far back as the cost-of-funds trend (24 month-ends) or the chosen period reach
	const settledFrom = $derived.by(() => {
		const trend = monthStart(addMonths(as_of, -23));
		return window.from < trend ? PlainDate.unsafe(window.from) : trend;
	});
	const facility = $derived(ctx.query.facility({ name: 'terms', limit: 1000 }));
	const drawdown = $derived(
		ctx.query.drawdown({
			name: 'figures',
			where: {
				or: [
					{ status: { in: ['earmarked', 'applied', 'active'] } },
					{
						status: { eq: 'settled' },
						or: [
							{ settlement_date: { gte: settledFrom } },
							{ settlement_date: { is_null: true }, due_date: { gte: settledFrom } }
						]
					}
				]
			},
			limit: 10000,
			omit: ['charges']
		})
	);
	const month_end = $derived(
		ctx.query.month_end({ name: 'row', order_by: { month: 'desc' }, limit: 1 })
	);
	const reads = $derived([facility, drawdown, month_end]);
	const failed = $derived(reads.find((read) => read.error)?.error);
	const loading = $derived(reads.some((read) => read.current === undefined));

	/** What the Attention tab lists, beside the facilities. */
	const waiting = $derived.by(() => {
		const needs = needsAttention(day.today);
		return {
			drawdown: ctx.query.drawdown({ name: 'attention', ...needs.drawdown }),
			purchase_order: ctx.query.purchase_order({ name: 'attention', ...needs.purchase_order }),
			facility_form: ctx.query.facility_form({ name: 'attention', ...needs.facility_form }),
			bank_document: ctx.query.bank_document({ name: 'attention', ...needs.bank_document }),
			fx_deal: ctx.query.fx_deal({ name: 'position', ...needs.fx_deal }),
			fx_document: ctx.query.fx_document({ name: 'attention', ...needs.fx_document }),
			fx_proposal: ctx.query.fx_proposal({ name: 'attention', ...needs.fx_proposal })
		};
	});
	const attentionFailed = $derived(
		[facility, ...Object.values(waiting)].find((read) => read.error)?.error
	);
	/** The list, once every read behind it has answered. */
	const attentionItems = $derived(
		facility.current &&
			waiting.drawdown.current &&
			waiting.purchase_order.current &&
			waiting.facility_form.current &&
			waiting.bank_document.current &&
			waiting.fx_deal.current &&
			waiting.fx_document.current &&
			waiting.fx_proposal.current &&
			attention(
				{
					facility: facility.current,
					drawdown: waiting.drawdown.current,
					purchase_order: waiting.purchase_order.current,
					facility_form: waiting.facility_form.current,
					bank_document: waiting.bank_document.current,
					fx_deal: waiting.fx_deal.current,
					fx_document: waiting.fx_document.current,
					fx_proposal: waiting.fx_proposal.current
				},
				day.today
			)
	);
	const attentionRows = $derived(
		(attentionItems ?? []).map((item) => ({
			id: item.id,
			model: item.model,
			reference: item.reference,
			date: item.date,
			amount: item.money?.amount ?? null,
			currency: item.money?.currency ?? null,
			reasons: item.reasons.map((key) => t(key)).join(' · '),
			action: item.action
		}))
	);

	/** The row's button, for a viewer who may press it. */
	const offered = (item: Pick<AttentionItem, 'action'>) =>
		(item.action?.kind === 'read' && mayRead) || (item.action?.kind === 'earmark' && mayEarmark)
			? item.action
			: null;

	const facilities = $derived(facility.current?.rows ?? []);
	const incomplete = $derived([facility, drawdown].some((read) => read.current?.next != null));
	const lines = $derived(drawdown.current?.rows ?? []);
	const open = $derived(lines.filter((l) => l.status === 'applied' || l.status === 'active'));
	const usage = $derived(utilisation(facilities, lines));
	const banks = $derived(new Map(facilities.map((f) => [f.id, f.bank?.code ?? '—'])));
	const due = $derived(maturities(lines, as_of));
	const ladder = $derived(
		maturityLadder(lines, as_of).map((r) => ({
			...r,
			month:
				r.month === 'earlier' || r.month === 'later'
					? t(r.month === 'earlier' ? 'app.dashboard.earlier' : 'app.dashboard.later')
					: axisMonth(r.month, r.month === as_of.slice(0, 7))
		}))
	);
	const trend = $derived(
		costOfFundsTrend(lines, as_of).map((point, index) => ({
			...point,
			month: axisMonth(point.month, index === 0)
		}))
	);
	const latest = $derived(month_end.current?.rows[0]);

	const cost = $derived(periodCost(lines, banks, window.from, window.to));
	const costAll = $derived(cost.find((c) => c.bank === 'all'));

	const usd = (value: string | null | undefined) =>
		value == null ? '—' : format({ kind: 'money' }, value, { locale: ctx.locale, currency: 'USD' });
	const rate = (value: string | null) => (value === null ? '—' : `${Number(value).toFixed(2)}%`);
	const tiles = $derived([
		{ title: t('app.dashboard.used'), value: usd(usage.total.used) },
		{ title: t('app.dashboard.available'), value: usd(usage.total.available) },
		{ title: t('app.dashboard.earmarked'), value: usd(usage.total.earmarked) },
		{ title: t('app.dashboard.free_after_earmarks'), value: usd(usage.total.free_after_earmarks) }
	]);
	// Bar widths alone are capped; the financial values remain the exact shared helper results.
	const barPart = (amount: string, limit: string) =>
		Number(limit) > 0 ? Math.max(0, Math.min(100, (Number(amount) / Number(limit)) * 100)) : 0;
	const BUCKETS = {
		past: 'app.dashboard.bucket_past',
		d30: 'app.dashboard.bucket_d30',
		d60: 'app.dashboard.bucket_d60',
		d90: 'app.dashboard.bucket_d90'
	} as const;
</script>

{#snippet asOf()}
	<Inline
		as="label"
		for="treasury-analysis-date"
		gap="xs"
		align="center"
		class="rounded-md border border-border bg-card px-2.5 py-1.5 text-meta"
	>
		<span>{t('app.dashboard.as_of')}</span>
		<TimeInput
			{ctx}
			id="treasury-analysis-date"
			of="date"
			value={as_of}
			on_change={(value: string | null) => (picked = value)}
		/>
	</Inline>
{/snippet}

{#snippet usageBar(bank: { bank: string; limit: string; used: string; earmarked: string })}
	<Bound clip class="rounded">
		<Inline
			gap="none"
			align="stretch"
			role="img"
			aria-label={`${bank.bank}: ${t('app.dashboard.used')} ${usd(bank.used)}, ${t('app.dashboard.earmarked')} ${usd(bank.earmarked)}, ${t('app.dashboard.limit')} ${usd(bank.limit)}`}
			style="height:0.625rem;background:var(--chart-3)"
		>
			<span
				class="min-w-0"
				style={`flex-basis:${barPart(bank.used, bank.limit)}%;background:var(--chart-1)`}
			></span>
			<span
				class="min-w-0"
				style={`flex-basis:${barPart(bank.earmarked, bank.limit)}%;background:var(--chart-2)`}
			></span>
		</Inline>
	</Bound>
{/snippet}

{#snippet recover(item: (typeof attentionRows)[number])}
	{@const action = offered(item)}
	{#if action?.kind === 'read'}
		<Button
			variant="outline"
			disabled={act.pending}
			onclick={() => readAgain(ctx, act, action.document)}
		>
			{t('app.reading.again')}
		</Button>
	{:else if action?.kind === 'earmark'}
		<Button
			variant="outline"
			disabled={act.pending}
			onclick={() => act.run(ctx.run('drawdown_earmark_po', { po: action.po }))}
		>
			{t('app.orders.earmark')}
		</Button>
	{/if}
{/snippet}

{#snippet clear()}
	<EmptyState title={t('app.attention.clear')} />
{/snippet}

{#snippet attentionTab()}
	{#if attentionFailed}
		<EmptyState title={t('app.dashboard.error')} hint={String(attentionFailed)} />
	{:else if attentionItems === undefined}
		<div aria-busy="true"><TableSkeleton /></div>
	{:else}
		<Table
			{ctx}
			of={attentionRows}
			toolbar={{ title: false, new: false }}
			columns={[
				{ field: 'reference', label: t('app.attention.reference') },
				{ field: 'reasons', label: t('app.attention.reasons') },
				{ field: 'date', label: t('app.orders.due'), kind: { kind: 'date' } },
				{
					field: 'amount',
					label: t('app.line.amount'),
					kind: { kind: 'money', currency: 'currency' },
					align: 'end'
				}
			]}
			on_open={(item) => open_record(item.model, item.id)}
			row_trailing={recover}
			empty={clear}
		/>
	{/if}
{/snippet}

{#snippet positionTab()}
	<Scroll name="dashboard" size="fill" min_height="24rem" inset>
		{#if failed}
			<EmptyState title={t('app.dashboard.error')} hint={String(failed)} />
		{:else if loading}
			<Stack gap="lg" aria-busy="true">
				<Grid minimum="panel" gap="md">
					{#each [0, 1] as i (i)}
						<div class="rounded-md border border-border bg-card p-5">
							<Stack gap="sm">
								<div
									class="h-4 animate-pulse rounded bg-muted motion-reduce:animate-none"
									style="width:40%"
								></div>
								<div
									class="h-8 animate-pulse rounded bg-muted motion-reduce:animate-none"
									style="width:55%"
								></div>
								<div
									class="h-3 animate-pulse rounded bg-muted motion-reduce:animate-none"
									style="width:85%"
								></div>
							</Stack>
						</div>
					{/each}
				</Grid>
				<TableSkeleton />
			</Stack>
		{:else if incomplete}
			<EmptyState title={t('app.dashboard.error')} hint={t('reports.incomplete')} />
		{:else if facilities.length === 0}
			<EmptyState title={t('app.dashboard.empty')} hint={t('app.dashboard.empty_hint')} />
		{:else}
			<Stack gap="md">
				<Grid minimum="panel" gap="md">
					<section class="rounded-md border border-border bg-card p-5">
						<Stack gap="md">
							<Inline justify="between" align="center">
								<h2 class="text-heading">{t('app.dashboard.total_facilities')}</h2>
								<Badge variant={usage.total.high ? 'destructive' : 'outline'}>
									{usage.total.used_pct?.toFixed(0) ?? '—'}% {t('app.dashboard.used')}
								</Badge>
							</Inline>
							<p class="text-metric">{usd(usage.total.limit)}</p>
							<Stack gap="xs">
								{@render usageBar(usage.total)}
								<Cluster gap="sm" align="center" class="text-meta">
									<Inline gap="xs" align="center">
										<span class="inline-block size-2 rounded-xs" style="background:var(--chart-1)"
										></span>
										<span>{t('app.dashboard.used')}</span>
									</Inline>
									<Inline gap="xs" align="center">
										<span class="inline-block size-2 rounded-xs" style="background:var(--chart-2)"
										></span>
										<span>{t('app.dashboard.earmarked')}</span>
									</Inline>
									<Inline gap="xs" align="center">
										<span class="inline-block size-2 rounded-xs" style="background:var(--chart-3)"
										></span>
										<span>{t('app.dashboard.free_after_earmarks')}</span>
									</Inline>
								</Cluster>
							</Stack>
							<Grid minimum="compact" data-metrics gap="sm">
								{#each tiles as tile (tile.title)}
									<Stack gap="xs">
										<p class="text-meta">{tile.title}</p>
										<p class="text-metric">{tile.value}</p>
									</Stack>
								{/each}
							</Grid>
						</Stack>
					</section>

					<section class="rounded-md border border-border bg-card p-5">
						<Stack gap="md">
							<Inline justify="between" align="center">
								<h2 class="text-heading">{t('app.dashboard.usage_by_bank')}</h2>
								<Icon name="lucide:landmark" class="size-4 text-muted-foreground" />
							</Inline>
							<Stack gap="sm">
								{#each usage.banks as bank (bank.bank)}
									<Grid tracks="4rem minmax(0,1fr) 3rem" align="center" gap="sm">
										<span class="text-sm">{bank.bank}</span>
										{@render usageBar(bank)}
										<span
											class={['text-right text-meta tabular-nums', bank.high && 'text-destructive']}
										>
											{bank.used_pct?.toFixed(0) ?? '—'}%
										</span>
									</Grid>
								{/each}
							</Stack>
						</Stack>
					</section>
				</Grid>

				<Grid minimum="panel" gap="md">
					<section class="rounded-md border border-border bg-card p-5">
						<Stack gap="md">
							<Inline justify="between" align="center">
								<h2 class="text-heading">{t('app.dashboard.coming_due')}</h2>
								<Icon name="lucide:calendar-clock" class="size-4 text-muted-foreground" />
							</Inline>
							<Grid minimum="compact" data-metrics gap="sm">
								{#each due as bucket (bucket.key)}
									<Stack gap="xs">
										<p class="text-meta">{t(BUCKETS[bucket.key])}</p>
										<p class="text-metric">{usd(bucket.amount)}</p>
										<p class="text-meta">{t('app.dashboard.lines', { count: bucket.count })}</p>
									</Stack>
								{/each}
							</Grid>
							<Cluster justify="between" align="center" gap="sm">
								<Inline gap="xs" align="center">
									<span class="text-meta">{t('app.dashboard.month_end')}:</span>
									<span class="text-sm">
										{latest === undefined ? '—' : monthLabel(latest.month.slice(0, 7))}
									</span>
									<Badge variant={latest?.is_locked ? 'success' : 'outline'}>
										{latest?.is_locked ? t('app.dashboard.closed') : t('app.dashboard.unlocked')}
									</Badge>
								</Inline>
								<Inline
									as="a"
									href={ctx.href('treasury', 'month_end')}
									gap="xs"
									align="center"
									class="text-meta"
								>
									<span>{t('app.month_end.title')}</span>
									<Icon name="lucide:arrow-up-right" class="size-3.5" />
								</Inline>
							</Cluster>
						</Stack>
					</section>

					<section class="rounded-md border border-border bg-card p-5">
						<Stack gap="md">
							<Inline justify="between" align="center">
								<h2 class="text-heading">{t('app.dashboard.cost_of_funds')}</h2>
								<Icon name="lucide:percent" class="size-4 text-muted-foreground" />
							</Inline>
							<p class="text-metric">{rate(costAll?.rate ?? null)}</p>
							<Grid minimum="compact" data-metrics gap="sm">
								<FieldControl id="treasury-period-preset" label={t('app.dashboard.period')}>
									<Combobox
										id="treasury-period-preset"
										options={PRESET_ORDER.map((value) => ({ value, label: presets[value].label }))}
										value={period.kind === 'preset' ? period.preset : null}
										on_change={(v) => {
											period = { kind: 'preset', preset: v ?? 'month' };
										}}
									/>
								</FieldControl>
								<FieldControl id="treasury-cost-period" label={t('app.dashboard.month_range')}>
									<TimeRangeInput
										{ctx}
										id="treasury-cost-period"
										of="date"
										precision="month"
										value={{ from: window.from, to: window.to }}
										on_change={(value) => {
											const decoded = decodeRange(value);
											if (decoded !== null) period = { kind: 'custom', ...decoded };
										}}
									/>
								</FieldControl>
							</Grid>
							<p class="text-meta">
								{t('app.dashboard.period_cost', {
									from: format({ kind: 'date' }, window.from, { locale: ctx.locale }),
									to: format({ kind: 'date' }, window.to, { locale: ctx.locale }),
									rate: rate(costAll?.rate ?? null),
									interest: usd(costAll?.interest),
									balance: usd(costAll?.average_balance)
								})}
							</p>
							<Cluster gap="md" align="center">
								<Inline gap="xs" align="baseline">
									<span class="text-meta">{t('app.dashboard.current_rate')}:</span>
									<span class="text-sm tabular-nums">{rate(weightedRate(open))}</span>
								</Inline>
								<Inline gap="xs" align="baseline">
									<span class="text-meta">{t('app.dashboard.simple_average')}:</span>
									<span class="text-sm tabular-nums">{rate(simpleRate(open))}</span>
								</Inline>
							</Cluster>
						</Stack>
					</section>
				</Grid>

				<Grid minimum="panel" gap="md">
					<section class="rounded-md border border-border bg-card p-5">
						<Stack gap="sm">
							<h2 class="text-heading">{t('app.dashboard.ladder')}</h2>
							<Bound height="18rem">
								<Chart
									{ctx}
									of={ladder}
									x="month"
									y="amount"
									kind="bar"
									series_styles={{ amount: { label: t('app.line.amount') } }}
								/>
							</Bound>
						</Stack>
					</section>

					<section class="rounded-md border border-border bg-card p-5">
						<Stack gap="sm">
							<h2 class="text-heading">{t('app.dashboard.trend')}</h2>
							<Bound height="18rem">
								<Chart
									{ctx}
									of={trend}
									x="month"
									y={['weighted', 'simple']}
									kind="line"
									series_styles={{
										weighted: { label: t('app.month_end.weighted') },
										simple: { label: t('app.dashboard.simple_average') }
									}}
								/>
							</Bound>
						</Stack>
					</section>
				</Grid>

				<section class="rounded-md border border-border bg-card p-5">
					<Stack gap="sm">
						<h2 class="text-heading">{t('app.dashboard.cost_by_bank')}</h2>
						<Table
							{ctx}
							of={cost.filter((bank) => bank.bank !== 'all')}
							controlled
							embedded
							columns={[
								{ field: 'bank', label: t('app.dashboard.bank') },
								{
									field: 'rate',
									label: t('app.dashboard.rate'),
									kind: { kind: 'decimal', scale: 2 },
									align: 'end'
								},
								{
									field: 'interest',
									label: t('app.dashboard.interest'),
									kind: { kind: 'money', currency: 'USD' },
									align: 'end'
								},
								{
									field: 'average_balance',
									label: t('app.dashboard.average_balance'),
									kind: { kind: 'money', currency: 'USD' },
									align: 'end'
								},
								{
									field: 'lines',
									label: t('app.dashboard.lines_column'),
									kind: { kind: 'int' },
									align: 'end'
								}
							]}
						/>
					</Stack>
				</section>
			</Stack>
		{/if}
	</Scroll>
{/snippet}

<AppShell
	icon="lucide:layout-dashboard"
	title={t('app.dashboard.title')}
	description={t('app.dashboard.description')}
	variant="full"
	actions={asOf}
>
	<Tabs
		landmark="attention"
		bind:value={tab}
		tabs={[
			{
				name: 'position',
				title: t('app.dashboard.position'),
				icon: 'lucide:landmark',
				body: positionTab
			},
			{
				name: 'attention',
				title: t('app.alerts.title'),
				icon: 'lucide:bell',
				...(attentionRows.length > 0 ? { count: attentionRows.length } : {}),
				body: attentionTab
			}
		]}
	/>
</AppShell>
