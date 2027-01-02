<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		EmptyState,
		Icon,
		Table,
		TableSkeleton,
		TimeInput,
		format,
		use_act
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
	import { addMonths, monthEnd, monthStart } from '../../service/calculations/+service.ts';
	import type { Product } from '../../service/products/+service.ts';
	import {
		CHANGES,
		cachedReport,
		together,
		viewerCacheKey
	} from '../../lib/report-cache.svelte.js';

	let { ctx }: { ctx: AppPageContext<'treasury', 'month_end'> } = $props();
	const t = ctx.t;
	const day = ctx.clock('day');
	const act = use_act(ctx);
	const closeCtx = $derived(ctx.for('treasury'));

	let picked = $state<string | null>(null);
	const month = $derived(monthStart(picked ?? addMonths(day.today, -1)));

	const watch = $derived(
		together([
			ctx.query.month_end({ name: 'row', where: { month: { eq: month } }, limit: 1 }),
			ctx.query.drawdown({ name: 'default', aggregate: CHANGES, as_of: 'approved' }),
			ctx.query.facility({ name: 'default', aggregate: CHANGES }),
			ctx.query.fx_rate({ name: 'default', aggregate: CHANGES })
		])
	);

	const preview = cachedReport({
		key: () => `${viewerCacheKey(ctx)}:${month}`,
		first: () => watch.current,
		load: () => ctx.run('month_end_preview', { month })
	});

	const failed = $derived(watch.error ?? preview.error);
	const data = $derived(preview.current);
	const figures = $derived(data?.figures);
	const usd = (value: string | null | undefined) =>
		value == null ? '—' : format({ kind: 'money' }, value, { locale: ctx.locale, currency: 'USD' });
	const pct = (value: string | null | undefined) =>
		value == null ? '—' : `${Number(value).toFixed(3)}%`;

	const actions = $derived.by(() => {
		if (data === undefined || data.kind === 'locked_imported') return [];
		const reportId = data.report_id ?? null;
		const details =
			reportId === null
				? []
				: [
						{
							icon: 'lucide:history',
							name: t('app.month_end.details'),
							run: () => ctx.open('month_end', reportId)
						}
					];
		if (data.kind === 'locked') return details;
		return [
			...details,
			{
				icon: 'lucide:download',
				name: t('app.month_end.export_xlsx'),
				run: () =>
					ctx.sync_control('month_end_line', 'sheet', {
						mode: 'export',
						to: 'xlsx',
						context: { month }
					})
			},
			{
				icon: 'lucide:download',
				name: t('app.month_end.export_csv'),
				run: () =>
					ctx.sync_control('month_end_line', 'sheet', {
						mode: 'export',
						to: 'csv',
						context: { month }
					})
			}
		];
	});

	const kpis = $derived(
		figures === undefined
			? []
			: [
					{
						title: t('app.month_end.utilised'),
						value: usd(figures.total_utilised),
						hint: t('app.month_end.utilised_hint', {
							limit: usd(figures.credit_line),
							available: usd(figures.available)
						})
					},
					{
						title: t('app.month_end.accrued'),
						value: usd(figures.accrued_interest),
						hint: t('app.month_end.accrued_hint', {
							borrowings: usd(figures.bank_borrowings),
							lc: usd(figures.letters_of_credit)
						})
					},
					{
						title: t('app.month_end.weighted'),
						value: pct(figures.weighted_average_rate_pct),
						hint: t('app.month_end.rate_hint', {
							low: pct(figures.lowest_rate_pct),
							high: pct(figures.highest_rate_pct),
							simple: pct(figures.simple_average_rate_pct)
						})
					},
					{
						title: t('app.month_end.tenor'),
						value:
							figures.average_tenor_days == null
								? '—'
								: t('app.line.days', { days: figures.average_tenor_days }),
						hint: t('app.month_end.tenor_hint')
					}
				]
	);
</script>

{#snippet productCell({ value }: { value: Product | null | undefined })}
	{#if value}
		<Badge variant="outline">{t(`models.month_end_line.fields.product.${value}`)}</Badge>
	{:else}
		—
	{/if}
{/snippet}

{#snippet pick()}
	<Inline
		as="label"
		for="treasury-report-month"
		gap="xs"
		align="center"
		class="min-w-0 text-meta"
		{@attach ctx.ui.landmarks?.anchor('month')}
	>
		<span class="shrink-0">{t('app.month_end.month')}</span>
		<div class="min-w-0 flex-1">
			<TimeInput
				{ctx}
				id="treasury-report-month"
				of="month"
				value={month.slice(0, 7)}
				on_change={(value: string | null) => (picked = value)}
			/>
		</div>
	</Inline>
{/snippet}

{#snippet summary()}
	<Stack gap="sm">
		<Cluster justify="between" align="center" gap="sm">
			<Cluster gap="sm" align="center">
				{#if data !== undefined}
					{@const isLocked = data.kind === 'locked' || data.kind === 'locked_imported'}
					<Badge variant={isLocked ? 'success' : 'info'}>
						{isLocked ? t('app.month_end.status_locked') : t('app.month_end.status_live')}
					</Badge>
				{/if}
				<p class="text-meta">
					{data?.kind === 'locked' || data?.kind === 'locked_imported'
						? t('app.month_end.locked_note', { end: monthEnd(month) })
						: t('app.month_end.live_note', { end: monthEnd(month) })}
				</p>
			</Cluster>
			{#if closeCtx !== null && data?.kind === 'locked'}
				{@const reportId = data.report_id}
				{@const closer = closeCtx}
				<Button
					variant="outline"
					disabled={act.pending}
					onclick={() => act.run(closer.run('month_end_unlock', { report: [reportId] }))}
				>
					<Icon name="lucide:lock-open" class="size-4" />
					{t('app.month_end.unlock')}
				</Button>
			{:else if closeCtx !== null && data?.kind === 'live' && data.source !== 'excel'}
				{@const closer = closeCtx}
				<Button
					variant="brand"
					disabled={act.pending}
					onclick={() => act.run(closer.run('month_end_lock', { month }))}
					{@attach ctx.ui.landmarks?.anchor('lock')}
				>
					<Icon name="lucide:lock" class="size-4" />
					{t('app.month_end.lock')}
				</Button>
			{/if}
		</Cluster>
		{#if figures === undefined}
			<Grid minimum="compact" data-metrics gap="sm" aria-busy="true">
				{#each [0, 1, 2, 3] as i (i)}
					<Surface tone="card" padding="md" radius="control">
						<Stack gap="xs">
							<div
								class="h-3 animate-pulse rounded bg-muted motion-reduce:animate-none"
								style="width:50%"
							></div>
							<div
								class="h-6 animate-pulse rounded bg-muted motion-reduce:animate-none"
								style="width:70%"
							></div>
							<div
								class="h-3 animate-pulse rounded bg-muted motion-reduce:animate-none"
								style="width:80%"
							></div>
						</Stack>
					</Surface>
				{/each}
			</Grid>
		{:else}
			<Grid as="dl" minimum="compact" data-metrics gap="sm">
				{#each kpis as kpi (kpi.title)}
					<Surface tone="card" padding="md" radius="control">
						<Stack gap="xs">
							<dt class="text-meta">{kpi.title}</dt>
							<dd class="text-metric tabular-nums">{kpi.value}</dd>
							<p class="text-meta">{kpi.hint}</p>
						</Stack>
					</Surface>
				{/each}
			</Grid>
		{/if}
	</Stack>
{/snippet}

<AppShell
	icon="lucide:calendar-check"
	title={t('app.month_end.title')}
	description={t('app.month_end.description')}
	variant="full"
	actions={pick}
>
	{#if failed !== undefined}
		<Bound size="fill" inset>
			<EmptyState title={t('app.dashboard.error')} hint={String(failed)} />
		</Bound>
	{:else}
		<Scroll name={t('app.month_end.title')} size="fill" inset>
			<Stack gap="md">
				{@render summary()}
				{#if data === undefined}
					<div aria-busy="true"><TableSkeleton /></div>
				{:else if data.kind === 'locked_imported'}
					<EmptyState title={t('app.month_end.imported')} hint={t('app.month_end.imported_hint')} />
				{:else if data.kind === 'locked'}
					<Bound size="viewport">
						<Table
							{ctx}
							of="month_end_line"
							key="frozen"
							where={{ month_end: { eq: data.report_id } }}
							order_by={{ bank_code: 'asc' }}
							columns={[
								'bank_code',
								'product',
								'reference',
								'supplier',
								{ field: 'amount', hide: 'narrow' },
								'amount_usd',
								{
									field: 'interest_rate_pct',
									kind: { kind: 'decimal', scale: 2 },
									align: 'end',
									hide: 'narrow'
								},
								'due_date',
								{ field: 'accrued_days', align: 'end', hide: 'narrow' },
								'accrued_interest',
								{ field: 'interest_to_maturity', hide: 'narrow' },
								{ field: 'charges', hide: 'narrow' }
							]}
							toolbar={{
								title: t('app.month_end.lines'),
								actions,
								context: { month },
								new: false
							}}
						/>
					</Bound>
				{:else}
					<Bound size="viewport">
						<Table
							{ctx}
							of={data.lines}
							columns={[
								{ field: 'bank_code', label: t('app.month_end.col_bank_code') },
								{ field: 'product', label: t('app.month_end.col_product'), cell: productCell },
								{ field: 'reference', label: t('app.month_end.col_reference') },
								{ field: 'supplier', label: t('app.month_end.col_supplier') },
								{
									field: 'amount',
									label: t('app.month_end.col_amount'),
									kind: { kind: 'money', currency: 'currency' },
									align: 'end',
									hide: 'narrow'
								},
								{
									field: 'amount_usd',
									label: t('app.month_end.col_amount_usd'),
									kind: { kind: 'money', currency: 'USD' },
									align: 'end'
								},
								{
									field: 'interest_rate_pct',
									label: t('app.month_end.col_interest_rate_pct'),
									kind: { kind: 'decimal', scale: 2 },
									align: 'end',
									hide: 'narrow'
								},
								{
									field: 'due_date',
									label: t('app.month_end.col_due_date'),
									kind: { kind: 'date' }
								},
								{
									field: 'accrued_days',
									label: t('app.month_end.col_accrued_days'),
									kind: { kind: 'int' },
									align: 'end',
									hide: 'narrow'
								},
								{
									field: 'accrued_interest',
									label: t('app.month_end.col_accrued_interest'),
									kind: { kind: 'money', currency: 'currency' },
									align: 'end'
								},
								{
									field: 'interest_to_maturity',
									label: t('app.month_end.col_interest_to_maturity'),
									kind: { kind: 'money', currency: 'currency' },
									align: 'end',
									hide: 'narrow'
								},
								{
									field: 'charges',
									label: t('app.month_end.col_charges'),
									kind: { kind: 'money', currency: 'USD' },
									align: 'end',
									hide: 'narrow'
								}
							]}
							toolbar={{ title: t('app.month_end.lines'), actions, new: false }}
							on_open={(row) => ctx.open('drawdown', row.drawdown)}
						/>
					</Bound>
				{/if}
			</Stack>
		</Scroll>
	{/if}
</AppShell>
