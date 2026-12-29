<script lang="ts">
	// How sales earn commission, as a timeline for each currency: every active rule's explicit non-overlapping date range
	// plus any uncovered chronological gaps, newest first.
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { InsertOf } from '@norbital-ai/ui';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Alert, Button, EmptyState, Icon, Timeline, format, open_record } from '@norbital-ai/ui';
	import { AppShell, Cluster, Stack } from '@norbital-ai/ui/layout';
	import { DEFAULT_COMMISSION_EXPRESSION } from '../../service/commission/+service.js';
	import { commissionTimeline } from '../../service/commission/+service.js';
	import ListState from '../../lib/ui/list-state.svelte';
	import { displayUnit } from '../../service/quantities/+service.js';

	let { ctx }: { ctx: PageContext } = $props();
	const day = ctx.clock('day');
	const read = ctx.query.commission_rules({ name: 'default', omit: ['code'], limit: 200 });
	const rules = $derived(read.current?.rows ?? []);
	type Rule = (typeof rules)[number];
	const editable = $derived(Boolean(ctx.catalog?.commission_rules?.create));
	const dated = (on: string) => format({ kind: 'date' }, on, { locale: ctx.locale });

	/** What a version pays, in a few words. */
	const pays = (rule: Rule) => {
		const unit = displayUnit(rule.basis_unit, ctx.locale);
		const amount = format({ kind: 'money', currency: rule.currency }, rule.fixed_rate, {
			locale: ctx.locale,
			currency: rule.currency
		});
		return [
			...(rule.amount_expression === DEFAULT_COMMISSION_EXPRESSION
				? [
						...(Number(rule.fixed_rate) === 0
							? []
							: [ctx.t('commission.per_unit', { amount, unit })]),
						...(Number(rule.spread_pct) === 0
							? []
							: [ctx.t('commission.of_spread', { percent: Number(rule.spread_pct) })])
					]
				: [ctx.t('commission.own_formula')]),
			...(rule.eligibility_expression.trim() === 'true' ? [] : [ctx.t('commission.conditions')]),
			ctx.t(`commission.money.${rule.paid_by}`)
		];
	};

	const change = (
		from?: Rule,
		range?: { readonly effective_on: PlainDate; readonly effective_until: PlainDate | null }
	) => {
		const nextStart =
			range?.effective_on ??
			(from?.effective_until
				? PlainDate.addDays(from.effective_until, 1) > day.today
					? PlainDate.addDays(from.effective_until, 1)
					: day.today
				: day.today);
		const values: Partial<InsertOf<'commission_rules'>> = {
			effective_on: nextStart,
			...(range?.effective_until ? { effective_until: range.effective_until } : {}),
			...(from === undefined
				? {}
				: {
						currency: from.currency,
						basis_unit: from.basis_unit,
						fixed_rate: from.fixed_rate,
						spread_pct: from.spread_pct,
						eligibility_expression: from.eligibility_expression,
						amount_expression: from.amount_expression,
						parameters: from.parameters
					})
		};
		open_record('commission_rules', 'new', { values });
	};

	const currencies = $derived(
		[...Map.groupBy(rules, ({ currency }) => currency)]
			.toSorted(([a], [b]) => a.localeCompare(b))
			.map(([currency, own]) => {
				const timeline = commissionTimeline(own, day.today);
				const latest =
					timeline.find(
						(e): e is Extract<typeof e, { kind: 'rule' }> => e.kind === 'rule' && e.rule.active
					)?.rule ?? own[0];
				const gapCount = timeline.filter((e) => e.kind === 'gap').length;
				return {
					currency,
					latest,
					gapCount,
					entries: timeline.map((item) => {
						if (item.kind === 'gap') {
							return {
								key: item.key,
								icon: 'lucide:calendar-x',
								tone: 'warning' as const,
								current: item.current,
								title:
									item.until === null
										? ctx.t('commission.gap_from', { from: dated(item.from) })
										: ctx.t('commission.gap_between', {
												from: dated(item.from),
												to: dated(item.until)
											}),
								line: [
									...(item.days !== null
										? [ctx.t('commission.gap_days', { days: item.days })]
										: []),
									ctx.t('commission.gap_hint')
								],
								mark: {
									text: ctx.t('commission.gap_badge'),
									variant: 'warning' as const
								},
								...(editable
									? {
											interaction: {
												kind: 'pick' as const,
												onpick: () =>
													change(latest, {
														effective_on: item.from,
														effective_until: item.until
													})
											}
										}
									: {})
							};
						}
						const { rule, until, state } = item;
						return {
							key: rule.id,
							icon: 'lucide:percent',
							...(state === 'in_force' ? { tone: 'brand' as const } : {}),
							...(state === 'upcoming' ? { status: 'future' as const } : {}),
							current: state === 'in_force',
							title:
								until === null || state === 'off'
									? ctx.t('commission.from', { from: dated(rule.effective_on) })
									: ctx.t('commission.between', {
											from: dated(rule.effective_on),
											to: dated(until)
										}),
							line: pays(rule),
							mark: {
								text: ctx.t(`commission.${state}`),
								variant: state === 'in_force' ? ('brand' as const) : ('outline' as const)
							},
							interaction: {
								kind: 'pick' as const,
								onpick: () => open_record('commission_rules', rule.id)
							}
						};
					})
				};
			})
	);
</script>

<AppShell
	description={ctx.t('settings.commission.description')}
	icon="lucide:percent"
	title={ctx.t('section.commission')}
	variant="page"
>
	<Stack gap="lg">
		{#each currencies as { currency, latest, gapCount, entries } (currency)}
			<Stack gap="sm">
				<Cluster justify="between" align="center">
					<h2 class="text-sm font-medium text-foreground">{currency}</h2>
					{#if editable}
						<Button variant="outline" onclick={() => change(latest)}>
							<Icon name="lucide:calendar-plus" class="size-3.5" />
							{ctx.t('commission.change')}
						</Button>
					{/if}
				</Cluster>
				{#if gapCount > 0}
					<Alert.Root variant="warning" size="sm">
						<Alert.Description>
							{ctx.t('commission.gaps_banner', { count: gapCount })}
						</Alert.Description>
					</Alert.Root>
				{/if}
				<Timeline {entries} label={`${currency} · ${ctx.t('commission.timeline')}`} />
			</Stack>
		{:else}
			{#if read.current === undefined}
				<ListState
					{ctx}
					failure={read.error?.message ?? null}
					loading
					title={ctx.t('commission.none')}
				/>
			{:else}
				<EmptyState title={ctx.t('commission.none')} hint={ctx.t('commission.none_hint')}>
					{#if editable}
						<Button onclick={() => change()}>{ctx.t('commission.first')}</Button>
					{/if}
				</EmptyState>
			{/if}
		{/each}
		{#if editable && currencies.length > 0}
			<Cluster>
				<Button variant="ghost" onclick={() => change()}>
					<Icon name="lucide:plus" class="size-3.5" />
					{ctx.t('commission.other_currency')}
				</Button>
			</Cluster>
		{/if}
	</Stack>
</AppShell>
