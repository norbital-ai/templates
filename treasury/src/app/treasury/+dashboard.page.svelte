<script lang="ts">
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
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
		use_act,
		value_object,
		type Value
	} from '@norbital-ai/ui';
	import {
		AppShell,
		Bound,
		Cluster,
		Grid,
		Inline,
		Scroll,
		Stack,
		Surface
	} from '@norbital-ai/ui/layout';
	import { addDays, addMonths, monthEnd, monthStart } from '../../service/calculations/+service.ts';
	import { readAgain, type ReadDocument } from '../../lib/reading.js';
	import {
		CHANGES,
		cachedReport,
		together,
		viewerCacheKey
	} from '../../lib/report-cache.svelte.js';

	let { ctx }: { ctx: AppPageContext<'treasury', 'dashboard'> } = $props();
	const t = ctx.t;
	const act = use_act(ctx);
	let lastBusyId = $state<string | null>(null);
	const busyId = $derived(act.pending ? lastBusyId : null);
	const treasuryCtx = $derived(ctx.for('treasury'));
	const earmarkCtx = $derived(ctx.for('treasury', 'finance'));

	const monthsFmt = $derived(
		new Intl.DateTimeFormat(ctx.locale, { month: 'short', year: '2-digit', timeZone: 'UTC' })
	);
	const shortMonthFmt = $derived(
		new Intl.DateTimeFormat(ctx.locale, { month: 'short', timeZone: 'UTC' })
	);
	const monthLabel = (month: string) => monthsFmt.format(new Date(`${month}-01T00:00:00Z`));
	const axisMonth = (month: string, first: boolean) =>
		first || month.endsWith('-01')
			? monthLabel(month)
			: shortMonthFmt.format(new Date(`${month}-01T00:00:00Z`));

	const day = ctx.clock('day');
	let tab = $state(
		new URL(location.href).searchParams.get('tab') === 'attention' ? 'attention' : 'position'
	);
	let picked = $state<string | null>(null);
	const as_of = $derived(picked ?? day.today);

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
		month: { label: t('app.dashboard.this_month'), from: monthStart(as_of), to: as_of },
		last_month: {
			label: t('app.dashboard.last_month'),
			from: monthStart(addMonths(as_of, -1)),
			to: monthEnd(addMonths(as_of, -1))
		},
		quarter: { label: t('app.dashboard.last_quarter'), from: addMonths(as_of, -3), to: as_of },
		fy: { label: t('app.dashboard.financial_year'), from: fy, to: as_of },
		year: { label: t('app.dashboard.last_12_months'), from: addDays(as_of, -364), to: as_of }
	});
	let period = $state<PeriodSelection>({ kind: 'preset', preset: 'month' });
	const window = $derived(
		period.kind === 'custom'
			? { from: period.from, to: period.to }
			: { from: presets[period.preset].from, to: presets[period.preset].to }
	);

	const watch = $derived(
		together([
			ctx.query.facility({ name: 'default', aggregate: CHANGES }),
			ctx.query.drawdown({ name: 'default', aggregate: CHANGES, as_of: 'approved' }),
			ctx.query.month_end({ name: 'default', aggregate: CHANGES }),
			...(tab === 'attention'
				? [
						ctx.query.purchase_order({ name: 'default', aggregate: CHANGES }),
						ctx.query.facility_form({ name: 'default', aggregate: CHANGES }),
						ctx.query.bank_document({ name: 'default', aggregate: CHANGES }),
						ctx.query.fx_deal({ name: 'default', aggregate: CHANGES }),
						ctx.query.fx_document({ name: 'default', aggregate: CHANGES }),
						ctx.query.fx_proposal({ name: 'default', aggregate: CHANGES })
					]
				: [])
		])
	);

	const includeAttention = $derived(tab === 'attention');
	const report = cachedReport({
		key: () =>
			`${viewerCacheKey(ctx)}:${as_of}:${window.from}:${window.to}:${includeAttention ? 'att' : 'pos'}`,
		first: () => watch.current,
		load: () =>
			ctx.run('treasury_overview', {
				as_of: PlainDate.unsafe(as_of),
				from: PlainDate.unsafe(window.from),
				to: PlainDate.unsafe(window.to),
				include_attention: includeAttention
			})
	});

	const data = $derived(report.current);
	const failed = $derived(watch.error ?? report.error);

	const toReadDoc = (
		action: NonNullable<typeof data>['attention_items'][number]['action']
	): ReadDocument | null => {
		switch (action.kind) {
			case 'read_form':
				return { model: 'facility_form', id: action.id };
			case 'read_po':
				return { model: 'purchase_order', id: action.id };
			case 'read_advice':
				return {
					model: 'bank_document',
					id: action.id,
					revision: action.revision,
					read_status: action.read_status
				};
			case 'read_fx_doc':
				return {
					model: 'fx_document',
					id: action.id,
					revision: action.revision,
					read_status: action.read_status
				};
			case 'read_fx_proposal':
				return {
					model: 'fx_proposal',
					id: action.id,
					revision: action.revision,
					read_status: action.read_status
				};
			default:
				return null;
		}
	};

	const attentionRows = $derived(
		(data?.attention_items ?? []).map((item) => ({
			id: item.id,
			model: item.model,
			reference: item.reference,
			date: item.date ?? null,
			amount: item.amount ?? null,
			currency: item.currency ?? null,
			reasons: item.reasons.map((key) => t(key)).join(' · '),
			readDoc: treasuryCtx !== null ? toReadDoc(item.action) : null,
			earmarkPo: earmarkCtx !== null && item.action.kind === 'earmark' ? item.action.po : null
		}))
	);

	const ladder = $derived(
		(data?.ladder ?? []).map((r) => ({
			...r,
			month:
				r.month === 'earlier' || r.month === 'later'
					? t(r.month === 'earlier' ? 'app.dashboard.earlier' : 'app.dashboard.later')
					: axisMonth(r.month, r.month === as_of.slice(0, 7))
		}))
	);
	const trend = $derived(
		(data?.trend ?? []).map((point, index) => ({
			...point,
			month: axisMonth(point.month, index === 0)
		}))
	);
	const costAll = $derived(data?.cost.find((c) => c.bank === 'all'));
	const usd = (value: string | null | undefined) =>
		value == null ? '—' : format({ kind: 'money' }, value, { locale: ctx.locale, currency: 'USD' });
	const rate = (value: string | null | undefined) =>
		value == null ? '—' : `${Number(value).toFixed(2)}%`;
	const tiles = $derived(
		data === undefined
			? []
			: [
					{ title: t('app.dashboard.used'), value: usd(data.usage.total.used) },
					{ title: t('app.dashboard.available'), value: usd(data.usage.total.available) },
					{ title: t('app.dashboard.earmarked'), value: usd(data.usage.total.earmarked) },
					{
						title: t('app.dashboard.free_after_earmarks'),
						value: usd(data.usage.total.free_after_earmarks)
					}
				]
	);
	const barPart = (amount: string, limit: string) =>
		Number(limit) > 0 ? Math.max(0, Math.min(100, (Number(amount) / Number(limit)) * 100)) : 0;
	const BUCKETS = {
		past: 'app.dashboard.bucket_past',
		d30: 'app.dashboard.bucket_d30',
		d60: 'app.dashboard.bucket_d60',
		d90: 'app.dashboard.bucket_d90'
	} as const;

	const runRowRead = (rowId: string, doc: ReadDocument) => {
		if (treasuryCtx === null) return;
		lastBusyId = rowId;
		readAgain(treasuryCtx, act, doc);
	};
</script>

{#snippet asOf()}
	<Surface tone="card" padding="xs" radius="control">
		<Inline as="label" for="treasury-analysis-date" gap="xs" align="center" class="text-meta">
			<span>{t('app.dashboard.as_of')}</span>
			<TimeInput
				{ctx}
				id="treasury-analysis-date"
				of="date"
				value={as_of}
				on_change={(value: string | null) => (picked = value)}
			/>
		</Inline>
	</Surface>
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
	{#if item.readDoc !== null}
		{@const doc = item.readDoc}
		<Button
			variant="outline"
			disabled={busyId === item.id && act.pending}
			onclick={() => runRowRead(item.id, doc)}
		>
			{t('app.reading.again')}
		</Button>
	{:else if item.earmarkPo !== null && earmarkCtx !== null}
		{@const po = item.earmarkPo}
		{@const writer = earmarkCtx}
		<Button
			variant="outline"
			disabled={busyId === item.id && act.pending}
			onclick={() => {
				lastBusyId = item.id;
				act.run(writer.run('drawdown_earmark_po', { po }));
			}}
		>
			{t('app.orders.earmark')}
		</Button>
	{/if}
{/snippet}

{#snippet clear()}
	<EmptyState title={t('app.attention.clear')} />
{/snippet}

{#snippet attentionTab()}
	{#if failed !== undefined}
		<EmptyState title={t('app.dashboard.error')} hint={String(failed)} />
	{:else if data === undefined}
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
			on_open={(item) => ctx.open(item.model, item.id)}
			row_trailing={recover}
			empty={clear}
		/>
	{/if}
{/snippet}

{#snippet positionTab()}
	<Scroll name="dashboard" size="fill" min_height="24rem" inset>
		{#if failed !== undefined}
			<EmptyState title={t('app.dashboard.error')} hint={String(failed)} />
		{:else if data === undefined}
			<Stack gap="lg" aria-busy="true">
				<Grid minimum="panel" gap="md">
					{#each [0, 1] as i (i)}
						<Surface tone="card" padding="md" radius="control">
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
						</Surface>
					{/each}
				</Grid>
				<TableSkeleton />
			</Stack>
		{:else if data.facilities_count === 0}
			<EmptyState title={t('app.dashboard.empty')} hint={t('app.dashboard.empty_hint')} />
		{:else}
			<Stack gap="md">
				<Grid minimum="panel" gap="md">
					<Surface tone="card" padding="md" radius="control">
						<Stack gap="md">
							<Inline justify="between" align="center">
								<h2 class="text-heading">{t('app.dashboard.total_facilities')}</h2>
								<Badge variant={data.usage.total.high ? 'destructive' : 'outline'}>
									{data.usage.total.used_pct?.toFixed(0) ?? '—'}% {t('app.dashboard.used')}
								</Badge>
							</Inline>
							<p class="text-metric tabular-nums">{usd(data.usage.total.limit)}</p>
							<Stack gap="xs">
								{@render usageBar(data.usage.total)}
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
										<p class="text-metric tabular-nums">{tile.value}</p>
									</Stack>
								{/each}
							</Grid>
						</Stack>
					</Surface>

					<Surface tone="card" padding="md" radius="control">
						<Stack gap="md">
							<Inline justify="between" align="center">
								<h2 class="text-heading">{t('app.dashboard.usage_by_bank')}</h2>
								<Icon name="lucide:landmark" class="size-4 text-muted-foreground" />
							</Inline>
							<Stack gap="sm">
								{#each data.usage.banks as bank (bank.bank)}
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
					</Surface>
				</Grid>

				<Grid minimum="panel" gap="md">
					<Surface tone="card" padding="md" radius="control">
						<Stack gap="md">
							<Inline justify="between" align="center">
								<h2 class="text-heading">{t('app.dashboard.coming_due')}</h2>
								<Icon name="lucide:calendar-clock" class="size-4 text-muted-foreground" />
							</Inline>
							<Grid minimum="compact" data-metrics gap="sm">
								{#each data.due as bucket (bucket.key)}
									<Stack gap="xs">
										<p class="text-meta">{t(BUCKETS[bucket.key])}</p>
										<p class="text-metric tabular-nums">{usd(bucket.amount)}</p>
										<p class="text-meta">{t('app.dashboard.lines', { count: bucket.count })}</p>
									</Stack>
								{/each}
							</Grid>
							<Cluster justify="between" align="center" gap="sm">
								<Inline gap="xs" align="center">
									<span class="text-meta">{t('app.dashboard.month_end')}:</span>
									<span class="text-sm">
										{data.latest_month_end == null
											? '—'
											: monthLabel(data.latest_month_end.month.slice(0, 7))}
									</span>
									<Badge variant={data.latest_month_end?.is_locked ? 'success' : 'outline'}>
										{data.latest_month_end?.is_locked
											? t('app.dashboard.closed')
											: t('app.dashboard.unlocked')}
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
					</Surface>

					<Surface tone="card" padding="md" radius="control">
						<Stack gap="md">
							<Inline justify="between" align="center">
								<h2 class="text-heading">{t('app.dashboard.cost_of_funds')}</h2>
								<Icon name="lucide:percent" class="size-4 text-muted-foreground" />
							</Inline>
							<p class="text-metric tabular-nums">{rate(costAll?.rate)}</p>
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
									rate: rate(costAll?.rate),
									interest: usd(costAll?.interest),
									balance: usd(costAll?.average_balance)
								})}
							</p>
							<Cluster gap="md" align="center">
								<Inline gap="xs" align="baseline">
									<span class="text-meta">{t('app.dashboard.current_rate')}:</span>
									<span class="text-sm tabular-nums">{rate(data.open_weighted_rate)}</span>
								</Inline>
								<Inline gap="xs" align="baseline">
									<span class="text-meta">{t('app.dashboard.simple_average')}:</span>
									<span class="text-sm tabular-nums">{rate(data.open_simple_rate)}</span>
								</Inline>
							</Cluster>
						</Stack>
					</Surface>
				</Grid>

				<Grid minimum="panel" gap="md">
					<Surface tone="card" padding="md" radius="control">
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
					</Surface>

					<Surface tone="card" padding="md" radius="control">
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
					</Surface>
				</Grid>

				<Surface tone="card" padding="md" radius="control">
					<Stack gap="sm">
						<h2 class="text-heading">{t('app.dashboard.cost_by_bank')}</h2>
						<Table
							{ctx}
							of={data.cost.filter((bank) => bank.bank !== 'all')}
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
				</Surface>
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
				...(includeAttention && attentionRows.length > 0 ? { count: attentionRows.length } : {}),
				body: attentionTab
			}
		]}
	/>
</AppShell>
