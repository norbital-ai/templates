<script lang="ts">
	import { Effect } from 'effect';
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Badge,
		Chart,
		EmptyState,
		Icon,
		Table,
		TableSkeleton,
		format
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
	import type { FxSide } from '../../service/fx/+service.ts';
	import {
		CHANGES,
		cachedReport,
		together,
		viewerCacheKey
	} from '../../lib/report-cache.svelte.js';

	let { ctx }: { ctx: AppPageContext<'hedging', 'overview'> } = $props();
	const t = ctx.t;
	const day = ctx.clock('day');

	const watch = together([
		ctx.query.fx_deal({ name: 'default', aggregate: CHANGES }),
		ctx.query.fx_fixing({ name: 'default', aggregate: CHANGES }),
		ctx.query.fx_rate({ name: 'default', aggregate: CHANGES })
	]);

	const report = cachedReport({
		key: () => `${viewerCacheKey(ctx)}:${day.today}:overview`,
		first: () => watch.current,
		load: () =>
			ctx
				.run('hedging_snapshot', { scope: 'overview' })
				.pipe(
					Effect.flatMap((res) =>
						res.scope === 'overview'
							? Effect.succeed(res)
							: Effect.fail(new Error('unexpected scope'))
					)
				)
	});

	const data = $derived(report.current);
	const failed = $derived(watch.error ?? report.error);

	const usd = (n: number | null | undefined) =>
		n == null
			? '—'
			: format({ kind: 'money' }, String(Math.round(n)), { locale: ctx.locale, currency: 'USD' });

	const tiles = $derived.by(() => {
		if (data === undefined) return [];
		const soonFirmUsd = usd(data.soon_firm_usd);
		const soonHint =
			data.soon_unvalued > 0
				? `${soonFirmUsd} · ${t('fx.tile.unvalued', { count: data.soon_unvalued })}`
				: soonFirmUsd;
		return [
			{
				title: t('fx.tile.value'),
				value: usd(data.total_value_usd),
				hint: t('fx.tile.value_hint', { live: data.live_count, valued: data.valued_count }),
				warn: false
			},
			{
				title: t('fx.tile.needs_rate'),
				value: String(data.needs_rate_count),
				hint:
					data.oldest_needs_rate == null
						? ''
						: t('fx.tile.oldest', { date: data.oldest_needs_rate }),
				warn: false
			},
			{
				title: t('fx.tile.next_14'),
				value: String(data.soon_count),
				hint: soonHint,
				warn: false
			},
			{
				title: t('fx.tile.closest_ko'),
				value: data.closest_ko_pct == null ? '—' : `${data.closest_ko_pct.toFixed(1)}%`,
				hint: '',
				warn: data.closest_ko_pct != null && data.closest_ko_pct < 3
			}
		];
	});

	const table = $derived(
		(data?.live_deals ?? []).map((row) => ({
			...row,
			structure: t(`models.fx_deal.fields.structure.${row.structure}`)
		}))
	);
	const watching = $derived(
		(data?.watching ?? []).map((w) => ({
			...w,
			name: `${w.bank} ${w.pair} ${t(`models.fx_deal.fields.structure.${w.structure}`)}`
		}))
	);
</script>

{#snippet sideCell({ value }: { value: FxSide | null | undefined })}
	{#if value === 'buy' || value === 'sell'}
		<Badge variant="outline">{t(`models.fx_deal.fields.side.${value}`)}</Badge>
	{:else}
		—
	{/if}
{/snippet}

<AppShell
	icon="lucide:layout-dashboard"
	title={t('fx.overview.title')}
	description={t('fx.overview.description')}
	variant="full"
>
	<Scroll name="fx-overview" size="fill" inset>
		{#if failed !== undefined}
			<EmptyState title={t('app.dashboard.error')} hint={String(failed)} />
		{:else if data === undefined}
			<Stack gap="lg" aria-busy="true">
				<Grid minimum="compact" data-metrics>
					{#each [0, 1, 2, 3] as i (i)}
						<Surface tone="card" padding="md" radius="control">
							<Stack gap="xs">
								<div
									class="h-3 animate-pulse rounded bg-muted motion-reduce:animate-none"
									style="width:55%"
								></div>
								<div
									class="h-6 animate-pulse rounded bg-muted motion-reduce:animate-none"
									style="width:70%"
								></div>
							</Stack>
						</Surface>
					{/each}
				</Grid>
				<TableSkeleton />
			</Stack>
		{:else if data.deals_count === 0}
			<EmptyState title={t('fx.overview.empty')} hint={t('fx.overview.empty_hint')} />
		{:else}
			<Stack gap="lg">
				<Grid minimum="compact" data-metrics {@attach ctx.ui.landmarks?.anchor('position')}>
					{#each tiles as tile (tile.title)}
						<Surface tone="card" padding="md" radius="control">
							<Stack gap="xs">
								<p class="text-meta">{tile.title}</p>
								<p class="text-metric tabular-nums">{tile.value}</p>
								{#if tile.warn}
									<div>
										<Badge variant="warning">
											<Inline gap="xs" align="center">
												<Icon name="lucide:triangle-alert" class="size-3" />
												<span>{t('fx.tile.ko_near')}</span>
											</Inline>
										</Badge>
									</div>
								{:else if tile.hint}
									<p class="text-meta">{tile.hint}</p>
								{/if}
							</Stack>
						</Surface>
					{/each}
				</Grid>
				<Surface tone="card" padding="md" radius="control">
					<Stack gap="xs">
						<Bound height="20rem">
							<Chart
								{ctx}
								of={data.ladder}
								x="month"
								y="usd"
								kind="bar"
								title={t('fx.overview.ladder')}
								series_styles={{ usd: { label: t('models.drawdown.fields.amount_usd') } }}
							/>
						</Bound>
						{#if data.ladder_unvalued > 0}
							<p class="text-meta">
								{t('fx.overview.unvalued_fixings', { count: data.ladder_unvalued })}
							</p>
						{/if}
					</Stack>
				</Surface>
				<Surface tone="card" padding="md" radius="control">
					<Stack gap="sm">
						<h2 class="text-heading">{t('fx.overview.live_deals')}</h2>
						<Table
							{ctx}
							of={table}
							embedded
							columns={[
								{ field: 'bank', label: t('fx.bank') },
								{ field: 'pair', label: t('fx.pair') },
								{ field: 'structure', label: t('fx.structure') },
								{ field: 'side', label: t('fx.side'), cell: sideCell },
								{
									field: 'strike',
									label: t('fx.strike'),
									kind: { kind: 'decimal', scale: 4 },
									align: 'end'
								},
								{
									field: 'spot',
									label: t('fx.spot'),
									kind: { kind: 'decimal', scale: 4 },
									align: 'end'
								},
								{
									field: 'left',
									label: t('fx.open_fixings'),
									kind: { kind: 'int' },
									align: 'end'
								},
								{
									field: 'value',
									label: t('fx.value_today'),
									kind: { kind: 'money', currency: 'USD' },
									align: 'end'
								}
							]}
							on_open={(row) => ctx.open('fx_deal', row.id)}
						/>
					</Stack>
				</Surface>
				{#if data.reference.length > 0}
					<Surface tone="card" padding="sm" radius="control">
						<Cluster gap="md" align="center" justify="between">
							<span class="text-meta">{t('fx.overview.reference_rates')}</span>
							<Cluster gap="md" align="center">
								{#each data.reference as r (r.currency)}
									<Inline gap="xs" align="baseline">
										<span class="text-meta">{r.currency}</span>
										<span class="text-sm tabular-nums">{r.per_usd}</span>
									</Inline>
								{/each}
							</Cluster>
						</Cluster>
					</Surface>
				{/if}
				{#if watching.length > 0}
					<Stack gap="sm">
						{#each watching as w, i (i)}
							<Alert.Root variant={w.warn ? 'warning' : 'default'}>
								<Alert.Description>
									<Inline
										as="button"
										type="button"
										gap="sm"
										align="start"
										justify="between"
										class="group w-full cursor-pointer rounded-sm text-left transition-colors hover:underline active:opacity-75 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
										onclick={() => ctx.open('fx_deal', w.deal)}
									>
										<Icon
											name={w.warn ? 'lucide:triangle-alert' : 'lucide:info'}
											class="relative top-0.5 size-4 shrink-0"
										/>
										<span class="min-w-0 flex-1">{w.name}: {t(w.key, w.values)}</span>
										<Icon
											name="lucide:chevron-right"
											class="relative top-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
										/>
									</Inline>
								</Alert.Description>
							</Alert.Root>
						{/each}
					</Stack>
				{/if}
			</Stack>
		{/if}
	</Scroll>
</AppShell>
