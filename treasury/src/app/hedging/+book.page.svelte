<script lang="ts">
	/**
	 * Hedge book: the deals, live and to confirm first; the hedge documents still to check; bankers' proposals; and every
	 * fixing worked out from the bank's rate, the past ones still needing a rate first, then the next 30 days, then all.
	 * A new document is read and filed with its deal, or makes the deal to confirm.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Icon,
		Popover,
		Badge,
		EmptyState,
		SegmentedControl,
		Table,
		TableSkeleton,
		Tabs,
		open_record,
		type BadgeVariant
	} from '@norbital-ai/ui';
	import { AppShell, Cover } from '@norbital-ai/ui/layout';
	import { addDays } from '../../lib/calculations.js';
	import {
		OPEN_DEALS,
		dealView,
		fxRates,
		gainUsd,
		RATE_ANCHOR,
		type FxOutcome,
		type FxSide
	} from '../../lib/fx.js';
	let { ctx }: { ctx: PageContext } = $props();
	const t = ctx.t;
	const day = ctx.clock('day');
	let fixings = $state<'todo' | 'next' | 'all'>('todo');

	const read = ctx.query.fx_deal({ name: 'position', ...OPEN_DEALS });
	// the deals' currencies as one key: the rates are read again only when the set changes
	const currencies = $derived(
		[
			...new Set(
				(read.current?.rows ?? []).flatMap((d) => [d.pair.slice(0, 3), d.pair.slice(3, 6)])
			)
		]
			.sort()
			.join(' ')
	);
	const rated = $derived(
		currencies === ''
			? null
			: ctx.query.fx_rate({ name: 'rates', ...fxRates(currencies.split(' ')) })
	);
	const failed = $derived(read.error ?? rated?.error);
	const loading = $derived(
		read.current === undefined || (rated !== null && rated.current === undefined)
	);
	const allFixings = $derived.by(() => {
		const rates = rated?.current?.rows ?? [];
		return (read.current?.rows ?? [])
			.flatMap((d) => {
				const v = dealView(d, rates, day.today);
				const currency = d.notional_currency ?? d.pair.slice(0, 3);
				return d.fixings.map((f) => {
					const r = v.result.get(f.id);
					const converted =
						r?.gain == null
							? null
							: gainUsd(d.pair, r.gain, f.settlement_date ?? f.fixing_date, rates);
					return {
						deal: d.id,
						fixing_date: f.fixing_date,
						contract: `${d.bank?.code ?? ''} ${d.pair} ${t(`models.fx_deal.fields.structure.${d.structure}`)} · ${d.bank_reference ?? d.trade_date ?? ''}`,
						side: d.side,
						currency,
						amount: f.notional ?? d.notional,
						strike: f.strike ?? d.strike,
						fixing_rate: f.fixing_rate,
						outcome: r?.outcome ?? null,
						exchanged: r?.amount ?? null,
						gain_usd: converted,
						missing_rate: r?.gain != null && converted === null,
						todo: f.fixing_date < day.today && (r?.outcome ?? null) === null
					};
				});
			})
			.sort((a, b) => a.fixing_date.localeCompare(b.fixing_date));
	});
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

{#snippet fixingTable(rows: typeof allFixings)}
	<Table
		{ctx}
		of={rows}
		toolbar={{ title: false, new: false, trailing: rateWarning }}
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
		on_open={(row) => open_record('fx_deal', row.deal)}
	/>
{/snippet}

{#snippet rateWarning()}<span
		class="inline-flex size-8 shrink-0 pointer-coarse:size-9"
		aria-live="polite"
	>
		{#if missingRate}
			<Popover.Root>
				<Popover.Trigger
					class="inline-flex size-full items-center justify-center rounded-sm hover:bg-accent text-tone-warning-text"
					aria-label={t('fx.missing_rate')}
					title={t('fx.missing_rate')}
				>
					<Icon name="lucide:triangle-alert" class="size-4" />
				</Popover.Trigger>
				<Popover.Content align="end" max_width={384} class="wrap-anywhere text-sm">
					{t('fx.missing_rate')}
				</Popover.Content>
			</Popover.Root>
		{/if}
	</span>{/snippet}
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
	{:else if loading}
		<div aria-busy="true"><TableSkeleton /></div>
	{:else if read.current?.next != null}
		<EmptyState title={t('app.dashboard.error')} hint={t('reports.incomplete')} />
	{:else}
		<Cover size="fill" gap="sm" top={fixingFilter}>
			{@render fixingTable(visibleFixings)}
		</Cover>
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
				...(loading || todoFixings.length === 0 ? {} : { count: todoFixings.length }),
				body: fixingsTab
			}
		]}
	/>
</AppShell>
