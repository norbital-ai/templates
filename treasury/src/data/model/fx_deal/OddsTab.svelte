<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Button,
		Combobox,
		FieldControl,
		Icon,
		Input,
		TimeInput,
		format
	} from '@norbital-ai/ui';
	import { Grid, Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import type { FxRateRow } from '../../../service/calculations/+service.ts';
	import {
		odds,
		pairHistory,
		pointsToWeigh,
		type DealView,
		type FxDealRow,
		type Odds
	} from '../../../service/fx/+service.ts';

	let {
		ctx,
		deal,
		view,
		rates,
		today
	}: {
		ctx: PageContext;
		deal: FxDealRow;
		view: DealView | null;
		rates: readonly FxRateRow[];
		today: string;
	} = $props();

	const uid = $props.id();
	const t = ctx.t;

	let direction = $state<'' | 'up' | 'down' | 'flat'>('');
	let rateText = $state('');
	let byDate = $state<string | null>(null);

	const num = (n: number | null, scale = 0) =>
		n === null ? '—' : format({ kind: 'decimal', scale }, n.toFixed(scale), { locale: ctx.locale });
	const pct = (n: number | null) => (n === null ? '—' : `${(n * 100).toFixed(0)}%`);

	const history = $derived(pairHistory(deal.pair, rates));
	const plain = $derived.by(() => {
		if (view === null || view.spot === null) return null;
		return odds(
			deal,
			view.open,
			history,
			view.spot,
			today,
			view.worked.target_used,
			view.usdPerQuote,
			deal.id
		);
	});

	const tilted = $derived.by(() => {
		if (view === null || view.spot === null || plain === null || !plain.ok) return null;
		const parsed = Number(rateText);
		const targetRate =
			rateText.trim() !== '' && Number.isFinite(parsed) && parsed > 0
				? parsed
				: direction === 'flat'
					? view.spot
					: null;
		if (targetRate === null) return null;
		const res = odds(
			deal,
			view.open,
			history,
			view.spot,
			today,
			view.worked.target_used,
			view.usdPerQuote,
			deal.id,
			{
				paths: 1500,
				windows: ['long'],
				towards: { rate: targetRate, by: byDate }
			}
		);
		return res.ok ? res.odds : null;
	});

	const range = (pick: (o: Odds) => number | null, money = false) => {
		const all =
			plain === null || !plain.ok
				? []
				: plain.odds.map(pick).filter((x): x is number => x !== null);
		if (all.length === 0) return '—';
		const [lo, hi] = [Math.min(...all), Math.max(...all)];
		const fmt = (x: number) => (money ? `USD ${num(x)}` : pct(x));
		return lo === hi ? fmt(lo) : `${fmt(lo)} – ${fmt(hi)}`;
	};

	const directionOptions = $derived([
		{ value: 'up' as const, label: t('fx.view.direction.up') },
		{ value: 'down' as const, label: t('fx.view.direction.down') },
		{ value: 'flat' as const, label: t('fx.view.direction.flat') }
	]);

	const hasView = $derived(direction !== '' || rateText.trim() !== '' || byDate !== null);
	const clearView = () => {
		direction = '';
		rateText = '';
		byDate = null;
	};
</script>

<Stack gap="md">
	{#if plain === null}
		<p class="text-meta">{t('fx.no_rate')}</p>
	{:else if !plain.ok}
		<p class="text-meta">{t(`fx.odds.${plain.reason}`)}</p>
	{:else if view !== null && view.spot !== null}
		<Grid as="dl" minimum="compact" data-metrics>
			{#each [[t('fx.p_knock_out'), range((o) => o.p_knock_out)], [t('fx.p_target'), range((o) => o.p_target)], [t('fx.p_pays'), range((o) => o.p_pays)], [t('fx.typical'), range((o) => o.typical, true)], [t('fx.bad_case'), range((o) => o.bad, true)], [t('fx.p_convert'), range((o) => o.p_convert)]] as const as [title, value] (title)}
				{#if value !== '—'}
					<Surface tone="card" padding="md" radius="control">
						<Stack gap="xs">
							<dt class="text-meta">{title}</dt>
							<dd class="text-metric tabular-nums">{value}</dd>
						</Stack>
					</Surface>
				{/if}
			{/each}
		</Grid>
		<p class="text-meta">{t('fx.odds_basis')}</p>
		{#each pointsToWeigh(deal, view.open, view.spot, plain.odds, view.remaining_usd, today) as p (p.key)}
			<Alert.Root variant={p.warn ? 'warning' : 'default'}>
				<Alert.Description>
					<Inline gap="xs" align="start">
						<Icon
							name={p.warn ? 'lucide:triangle-alert' : 'lucide:check'}
							class="relative top-0.5 size-4 shrink-0"
						/>
						<span class="min-w-0 flex-1">{t(p.key, p.values)}</span>
					</Inline>
				</Alert.Description>
			</Alert.Root>
		{/each}

		<Surface tone="card" padding="md" radius="control">
			<Stack gap="sm">
				<Inline justify="between" align="center">
					<h3 class="text-label">{t('fx.sections.view')}</h3>
					{#if hasView}
						<Button variant="ghost" onclick={clearView}>{t('fx.view.clear')}</Button>
					{/if}
				</Inline>
				<p class="text-meta">{t('fx.view.hint')}</p>
				<Grid minimum="compact" gap="sm">
					<FieldControl id={`${uid}-direction`} label={t('fx.view.direction')}>
						<Combobox
							id={`${uid}-direction`}
							options={directionOptions}
							value={direction === '' ? null : direction}
							on_change={(v) => {
								direction = v ?? '';
							}}
						/>
					</FieldControl>
					<FieldControl id={`${uid}-rate`} label={t('fx.view.rate')}>
						<Input
							id={`${uid}-rate`}
							bind:value={rateText}
							inputmode="decimal"
							enterkeyhint="done"
							autocomplete="off"
							placeholder={view.spot.toFixed(4)}
						/>
					</FieldControl>
					<FieldControl id={`${uid}-date`} label={t('fx.view.date')}>
						<TimeInput
							{ctx}
							id={`${uid}-date`}
							of="date"
							value={byDate}
							on_change={(value: string | null) => (byDate = value)}
						/>
					</FieldControl>
				</Grid>
				{#if tilted !== null && tilted[0] !== undefined}
					{@const o = tilted[0]}
					{#if o.typical !== null && o.p_pays !== null}
						<Alert.Root variant={o.typical < 0 ? 'warning' : 'default'}>
							<Alert.Description>
								{t(
									o.typical > 0 && o.p_pays < 0.5
										? 'fx.view.fits'
										: o.typical < 0
											? 'fx.view.against'
											: 'fx.view.mixed',
									{ typical: num(o.typical), pays: pct(o.p_pays) }
								)}
							</Alert.Description>
						</Alert.Root>
					{/if}
				{/if}
			</Stack>
		</Surface>
	{/if}
</Stack>
