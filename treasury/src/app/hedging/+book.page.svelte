<script lang="ts">
	import { Effect } from 'effect';
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		EmptyState,
		Icon,
		Popover,
		SegmentedControl,
		Table,
		TableSkeleton,
		Tabs,
		type BadgeVariant
	} from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { addDays } from '../../service/calculations/+service.ts';
	import { RATE_ANCHOR, type FxOutcome, type FxSide } from '../../service/fx/+service.ts';
	import {
		CHANGES,
		cachedReport,
		together,
		viewerCacheKey
	} from '../../lib/report-cache.svelte.js';

	let { ctx }: { ctx: AppPageContext<'hedging', 'book'> } = $props();
	const t = ctx.t;
	const day = ctx.clock('day');
	let activeTab = $state('deals');
	let fixings = $state<'todo' | 'next' | 'all'>('todo');

	const watch = $derived(
		activeTab === 'fixings'
			? together([
					ctx.query.fx_deal({ name: 'default', aggregate: CHANGES }),
					ctx.query.fx_fixing({ name: 'default', aggregate: CHANGES }),
					ctx.query.fx_rate({ name: 'default', aggregate: CHANGES })
				])
			: null
	);

	const report = cachedReport({
		key: () => (activeTab === 'fixings' ? `${viewerCacheKey(ctx)}:${day.today}:fixings` : null),
		first: () => watch?.current,
		load: () =>
			ctx
				.run('hedging_snapshot', { scope: 'fixings' })
				.pipe(
					Effect.flatMap((res) =>
						res.scope === 'fixings'
							? Effect.succeed(res)
							: Effect.fail(new Error('unexpected scope'))
					)
				)
	});

	const failed = $derived(watch?.error ?? report.error);
	const allFixings = $derived(
		(report.current?.rows ?? []).map((r) => ({
			...r,
			contract: `${r.bank} ${r.pair} ${t(`models.fx_deal.fields.structure.${r.structure}`)} · ${r.reference}`
		}))
	);
	const todoFixings = $derived(allFixings.filter((r) => r.todo));
	const nextFixings = $derived(
		allFixings.filter((r) => r.fixing_date >= day.today && r.fixing_date <= addDays(day.today, 30))
	);
	const visibleFixings = $derived(
		{ todo: todoFixings, next: nextFixings, all: allFixings }[fixings]
	);
	const missingRate = $derived(visibleFixings.some((row) => row.missing_rate));

	const outcomeVariant = (outcome: FxOutcome | null | undefined): BadgeVariant => {
		if (outcome === null || outcome === undefined) return 'info';
		if (outcome === 'exercised' || outcome === 'not_converted') return 'success';
		if (outcome === 'leveraged' || outcome === 'knocked_out' || outcome === 'converted')
			return 'warning';
		return 'outline';
	};
</script>

{#snippet sideCell({ value }: { value: FxSide | null | undefined })}
	{#if value === 'buy' || value === 'sell'}
		<Badge variant="outline">{t(`models.fx_deal.fields.side.${value}`)}</Badge>
	{:else}
		—
	{/if}
{/snippet}

{#snippet outcomeCell({ value }: { value: FxOutcome | null | undefined })}
	<Badge variant={outcomeVariant(value)}>
		{value == null ? t('fx.outcome.open') : t(`fx.outcome.${value}`)}
	</Badge>
{/snippet}

{#snippet dealsTab()}
	<Table
		{ctx}
		of="fx_deal"
		order_by={{ trade_date: 'desc' }}
		initial_filter={{ status: { in: ['draft', 'live'] } }}
		columns={[
			'bank',
			'bank_reference',
			'pair',
			'structure',
			'side',
			'strike',
			'knock_out',
			'trade_date',
			'status'
		]}
		toolbar={{ title: false }}
	/>
{/snippet}

{#snippet documentsTab()}
	<Table
		{ctx}
		of="fx_document"
		order_by={{ created_at: 'desc' }}
		initial_filter={{ read_status: { in: ['uploaded', 'checked', 'failed'] } }}
		columns={['kind', 'bank', 'bank_reference', 'trade_date', 'deal', 'read_status']}
		toolbar={{ title: false }}
	/>
{/snippet}

{#snippet proposalsTab()}
	<Table
		{ctx}
		of="fx_proposal"
		order_by={{ created_at: 'desc' }}
		columns={['title', 'bank', 'read_status', 'created_at']}
		toolbar={{ title: false }}
	/>
{/snippet}

{#snippet rateWarning()}
	{#if missingRate}
		<Popover.Root>
			<Popover.Trigger>
				{#snippet child({ props })}
					<Button
						{...props}
						variant="ghost"
						size="icon"
						aria-label={t('fx.missing_rate')}
						title={t('fx.missing_rate')}
					>
						<Icon name="lucide:triangle-alert" class="size-4 text-tone-warning-text" />
					</Button>
				{/snippet}
			</Popover.Trigger>
			<Popover.Content align="end" max_width={384} class="wrap-anywhere text-sm">
				{t('fx.missing_rate')}
			</Popover.Content>
		</Popover.Root>
	{/if}
{/snippet}

{#snippet fixingFilter()}
	<SegmentedControl
		label={t('fx.book.tab_fixings')}
		options={[
			{ value: 'todo', label: t('fx.fixings.todo'), count: todoFixings.length },
			{ value: 'next', label: t('fx.fixings.next'), count: nextFixings.length },
			{ value: 'all', label: t('fx.fixings.all'), count: allFixings.length }
		]}
		value={fixings}
		on_change={(value) => (fixings = value)}
	/>
{/snippet}

{#snippet fixingsTab()}
	{#if failed !== undefined}
		<EmptyState title={t('app.dashboard.error')} hint={String(failed)} />
	{:else if report.current === undefined}
		<div aria-busy="true"><TableSkeleton /></div>
	{:else}
		<Table
			{ctx}
			of={visibleFixings}
			toolbar={{ title: false, new: false, controls: fixingFilter, trailing: rateWarning }}
			columns={[
				{ field: 'fixing_date', label: t('fx.fixing'), kind: { kind: 'date' } },
				{ field: 'contract', label: t('fx.contract') },
				{ field: 'side', label: t('fx.side'), cell: sideCell },
				{
					field: 'amount',
					label: t('fx.amount'),
					kind: { kind: 'money', currency: 'currency' },
					align: 'end'
				},
				{
					field: 'strike',
					label: t('fx.strike'),
					kind: { kind: 'decimal', scale: 4 },
					align: 'end'
				},
				{
					field: 'fixing_rate',
					label: t('fx.fixed_at'),
					kind: { kind: 'decimal', scale: 4 },
					align: 'end'
				},
				{ field: 'outcome', label: t('fx.result'), cell: outcomeCell },
				{
					field: 'exchanged',
					label: t('fx.exchanged'),
					kind: { kind: 'money', currency: 'currency' },
					align: 'end'
				},
				{
					field: 'gain_usd',
					label: t('fx.gain_usd'),
					kind: { kind: 'money', currency: RATE_ANCHOR },
					align: 'end'
				}
			]}
			on_open={(row) => ctx.open('fx_deal', row.deal)}
		/>
	{/if}
{/snippet}

<AppShell
	icon="lucide:book-open"
	title={t('fx.book.title')}
	description={t('fx.book.description')}
	variant="full"
>
	<Tabs
		landmark="book"
		bind:value={activeTab}
		tabs={[
			{ name: 'deals', title: t('fx.book.tab_deals'), icon: 'lucide:layers', body: dealsTab },
			{
				name: 'documents',
				title: t('fx.book.tab_documents'),
				icon: 'lucide:file-scan',
				body: documentsTab
			},
			{
				name: 'proposals',
				title: t('fx.book.tab_proposals'),
				icon: 'lucide:lightbulb',
				body: proposalsTab
			},
			{
				name: 'fixings',
				title: t('fx.book.tab_fixings'),
				icon: 'lucide:calendar-clock',
				...(report.current && todoFixings.length > 0 ? { count: todoFixings.length } : {}),
				body: fixingsTab
			}
		]}
	/>
</AppShell>
