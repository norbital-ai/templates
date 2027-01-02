<script lang="ts">
	import { Effect } from 'effect';
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Button,
		FieldControl,
		Icon,
		Input,
		RecordShell,
		Table,
		format,
		type RecordAction,
		type RecordSection
	} from '@norbital-ai/ui';
	import { Cluster, Grid, Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import {
		dealView,
		gainUsd,
		scenarios,
		toFxDealRow,
		watch
	} from '../../../service/fx/+service.ts';
	import { decodeNotes } from '../../../service/notes/+service.ts';
	import {
		CHANGES,
		cachedReport,
		together,
		viewerCacheKey
	} from '../../../lib/report-cache.svelte.js';
	import OddsTab from './OddsTab.svelte';

	let { view, ctx }: { view: ModelRecordView<'fx_deal'>; ctx: ModelPageContext<'fx_deal'> } =
		$props();
	const uid = $props.id();
	const t = ctx.t;
	const day = ctx.clock('day');
	const editCtx = $derived(ctx.for('treasury'));
	const reportCtx = $derived(ctx.for('treasury', 'finance', 'viewer'));
	const record = $derived(view.mode === 'create' ? null : view.record);

	const showBarriers = $derived(
		record === null ||
			(record.structure !== 'fwd' && record.structure !== 'dci') ||
			record.knock_out !== null ||
			record.knock_in !== null ||
			record.target !== null ||
			record.ended_on !== null
	);
	const showDci = $derived(
		record === null ||
			record.structure === 'dci' ||
			record.dci_deposit_amount !== null ||
			record.dci_yield_pct !== null
	);
	const sections = $derived<readonly RecordSection[]>([
		{
			name: 'deal',
			icon: 'lucide:arrow-left-right',
			title: t('fx.sections.deal'),
			fields: [
				'bank',
				'bank_reference',
				'structure',
				'structure_as_written',
				'pair',
				'side',
				'trade_date',
				'status'
			]
		},
		{
			name: 'amounts',
			icon: 'lucide:coins',
			title: t('fx.sections.amounts'),
			fields: ['notional_currency', 'notional', 'leveraged_notional', 'strike']
		},
		...(showBarriers
			? [
					{
						name: 'barriers',
						icon: 'lucide:shield-alert',
						title: t('fx.sections.barriers'),
						fields: ['knock_out', 'knock_out_type', 'knock_in', 'target', 'target_rule', 'ended_on']
					}
				]
			: []),
		{
			name: 'quotes',
			icon: 'lucide:quote',
			title: t('fx.sections.quotes'),
			fields: ['spot_reference', 'forward_reference', 'forward_reference_date'],
			default_open: false
		},
		...(showDci
			? [
					{
						name: 'dci',
						icon: 'lucide:piggy-bank',
						title: t('fx.sections.dci'),
						fields: ['dci_deposit_currency', 'dci_deposit_amount', 'dci_yield_pct'],
						default_open: record?.structure === 'dci'
					}
				]
			: []),
		{
			name: 'fixings',
			icon: 'lucide:calendar-clock',
			title: t('fx.sections.fixings'),
			fields: ['fixings']
		},
		{
			name: 'evidence',
			icon: 'lucide:paperclip',
			title: t('app.sections.evidence'),
			fields: ['documents', 'proposal', 'terms', 'notes'],
			default_open: false
		}
	]);

	const watchData = $derived.by(() => {
		const row = record;
		if (row === null) return null;
		return together([
			ctx.query.fx_deal({ name: 'default', where: { id: { eq: row.id } }, aggregate: CHANGES }),
			ctx.query.fx_fixing({ name: 'default', where: { deal: { eq: row.id } }, aggregate: CHANGES }),
			ctx.query.fx_rate({ name: 'default', aggregate: CHANGES })
		]);
	});
	const snapshot = cachedReport({
		key: () =>
			record === null || reportCtx === null
				? null
				: `${viewerCacheKey(ctx)}:${record.id}:${record.revision}:${day.today}`,
		first: () =>
			record === null || reportCtx === null || watchData?.current === undefined
				? undefined
				: { id: record.id, stamp: watchData.current, reader: reportCtx },
		load: ({ id, reader }) =>
			reader
				.run('hedging_snapshot', { scope: 'deal', deal: id })
				.pipe(
					Effect.flatMap((res) =>
						res.scope === 'deal' ? Effect.succeed(res) : Effect.fail(new Error('unexpected scope'))
					)
				)
	});
	const rows = $derived(snapshot.current?.rates ?? []);
	const deal = $derived(snapshot.current?.deal == null ? null : toFxDealRow(snapshot.current.deal));
	const v = $derived(deal === null ? null : dealView(deal, rows, day.today));
	const num = (n: number | null, scale = 0) =>
		n === null ? '—' : format({ kind: 'decimal', scale }, n.toFixed(scale), { locale: ctx.locale });

	const results = $derived(
		deal === null || v === null
			? []
			: [...deal.fixings]
					.sort((a, b) => a.fixing_date.localeCompare(b.fixing_date))
					.map((f) => {
						const r = v.result.get(f.id);
						return {
							fixing_date: f.fixing_date,
							fixing_rate: f.fixing_rate,
							outcome: r?.outcome == null ? t('fx.outcome.open') : t(`fx.outcome.${r.outcome}`),
							auto: r?.auto === false ? t('fx.chosen') : '',
							amount: r?.amount ?? null,
							gain: r?.gain ?? null,
							gain_usd:
								r?.gain == null
									? null
									: gainUsd(deal.pair, r.gain, f.settlement_date ?? f.fixing_date, rows),
							note: decodeNotes(f.note, t).join(' · ')
						};
					})
	);
	const hasFixingNotes = $derived(results.some((r) => r.note !== ''));

	let extraRates = $state<readonly number[]>([]);
	let rateDraft = $state('');
	const parseRateTokens = (raw: string): readonly number[] =>
		raw
			.split(/[\s,]+/)
			.map((token) => Number(token.trim()))
			.filter((n) => Number.isFinite(n) && n > 0);
	const draftRates = $derived(parseRateTokens(rateDraft));
	const allExtraRates = $derived.by(() => {
		const merged = [...extraRates];
		for (const candidate of draftRates) {
			if (!merged.includes(candidate)) merged.push(candidate);
		}
		return merged;
	});
	function addRate() {
		if (draftRates.length === 0) return;
		const next = [...extraRates];
		for (const candidate of draftRates) {
			if (!next.includes(candidate)) next.push(candidate);
		}
		extraRates = next;
		rateDraft = '';
	}
	function removeRate(rate: number) {
		extraRates = extraRates.filter((item) => item !== rate);
	}
	const table = $derived(
		deal === null || v === null || v.spot === null
			? []
			: scenarios(deal, v.open, v.spot, v.worked.target_used, v.usdPerQuote, allExtraRates).map(
					(s) => ({
						rate: s.rate.toString(),
						vs_today: `${s.vs_today_pct >= 0 ? '+' : ''}${s.vs_today_pct.toFixed(1)}%`,
						usd: s.usd === null ? null : s.usd.toFixed(0),
						settle: `${s.settled} / ${s.of}`,
						what: [
							s.knocked_out ? t('fx.scenario.knocked_out') : '',
							s.target_reached ? t('fx.scenario.target') : '',
							s.unknown ? t('fx.scenario.unclear') : ''
						]
							.filter(Boolean)
							.join(' · ')
					})
				)
	);

	const recordActions = $derived.by<readonly RecordAction[]>(() => {
		if (editCtx === null || record === null) return [];
		const row = record;
		const writer = editCtx;
		if (row.status === 'proposal') {
			return [
				{
					key: 'traded',
					icon: 'lucide:handshake',
					label: t('fx.traded'),
					run: () => writer.update.fx_deal([{ target: row, set: { status: 'draft' } }])
				}
			];
		}
		if (row.status === 'draft') {
			return [
				{
					key: 'confirm',
					icon: 'lucide:check',
					label: t('fx.confirm'),
					run: () => writer.update.fx_deal([{ target: row, set: { status: 'live' } }])
				}
			];
		}
		return [];
	});
</script>

{#snippet today()}
	<Stack gap="md">
		{#if v === null || v.spot === null}
			<p class="text-meta">{t('fx.no_rate')}</p>
		{:else if deal !== null}
			<Grid as="dl" minimum="compact" data-metrics>
				{#each [[t('fx.spot'), v.spot.toFixed(4)], [t('fx.state'), t(`fx.state.${v.state}`)], [t('fx.value_today'), v.position?.total_usd == null ? '—' : `USD ${num(v.position.total_usd)}`], [t('fx.ko_distance'), v.position?.ko_distance_pct == null ? '—' : `${v.position.ko_distance_pct.toFixed(2)}%`], [t('fx.target_used'), v.target_used_pct === null ? '—' : `${v.target_used_pct.toFixed(0)}%`], [t('fx.open_fixings'), String(v.open.length)]] as const as [title, value] (title)}
					<Surface tone="card" padding="md" radius="control">
						<Stack gap="xs">
							<dt class="text-meta">{title}</dt>
							<dd class="text-metric tabular-nums">{value}</dd>
						</Stack>
					</Surface>
				{/each}
			</Grid>
			<Table
				{ctx}
				of={(v.position?.fixings ?? []).map((p) => ({
					date: deal.fixings.find((f) => f.id === p.id)?.fixing_date ?? null,
					firm: p.firm ? t('fx.firm') : t('fx.conditional'),
					leveraged: p.leveraged ? t('fx.leveraged_amount') : '',
					usd: p.usd === null ? null : p.usd.toFixed(0)
				}))}
				controlled
				embedded
				columns={[
					{ field: 'date', label: t('fx.fixing'), kind: { kind: 'date' } },
					{ field: 'firm', label: t('fx.kind') },
					{ field: 'leveraged', label: t('fx.amount_used') },
					{
						field: 'usd',
						label: t('fx.usd_today'),
						kind: { kind: 'money', currency: 'USD' },
						align: 'end'
					}
				]}
			/>
			{#each watch(deal, v, day.today) as w (w.key)}
				<Alert.Root variant={w.warn ? 'warning' : 'default'}>
					<Alert.Description>
						<Inline gap="xs" align="start">
							<Icon
								name={w.warn ? 'lucide:triangle-alert' : 'lucide:info'}
								class="relative top-0.5 size-4 shrink-0"
							/>
							<span class="min-w-0 flex-1">{t(w.key, w.values)}</span>
						</Inline>
					</Alert.Description>
				</Alert.Root>
			{/each}
		{/if}
	</Stack>
{/snippet}

{#snippet outcomes()}
	<Table
		{ctx}
		of={results}
		controlled
		embedded
		columns={[
			{ field: 'fixing_date', label: t('fx.fixing'), kind: { kind: 'date' } },
			{
				field: 'fixing_rate',
				label: t('fx.fixed_at'),
				kind: { kind: 'decimal', scale: 4 },
				align: 'end'
			},
			{ field: 'outcome', label: t('fx.result') },
			{ field: 'auto', label: t('fx.worked_out') },
			{
				field: 'amount',
				label: t('fx.exchanged'),
				kind: { kind: 'decimal', scale: 2 },
				align: 'end'
			},
			{
				field: 'gain',
				label: t('fx.gain_quote'),
				kind: { kind: 'decimal', scale: 0 },
				align: 'end'
			},
			{
				field: 'gain_usd',
				label: t('fx.gain_usd'),
				kind: { kind: 'money', currency: 'USD' },
				align: 'end'
			},
			...(hasFixingNotes ? [{ field: 'note' as const, label: t('app.sections.notes') }] : [])
		]}
	/>
{/snippet}

{#snippet played()}
	<Stack gap="sm">
		<FieldControl id={`${uid}-extra-rates`} label={t('fx.rates_to_try')}>
			<Inline gap="sm" align="center">
				<div class="min-w-0 flex-1">
					<Input
						id={`${uid}-extra-rates`}
						type="text"
						inputmode="decimal"
						enterkeyhint="done"
						autocomplete="off"
						bind:value={rateDraft}
						placeholder={v?.spot == null ? '1.3500' : v.spot.toFixed(4)}
						onkeydown={(event) => {
							if (event.key === 'Enter') {
								event.preventDefault();
								addRate();
							}
						}}
					/>
				</div>
				<Button
					variant="outline"
					class="shrink-0"
					disabled={draftRates.length === 0}
					onclick={addRate}
				>
					<Icon name="lucide:plus" class="size-3.5" />
					{t('fx.add_rate')}
				</Button>
			</Inline>
		</FieldControl>
		{#if extraRates.length > 0}
			<Cluster gap="xs" align="center">
				{#each extraRates as rate (rate)}
					<button
						type="button"
						class="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-border bg-muted/50 px-2.5 py-1 text-xs font-medium tabular-nums transition-colors hover:bg-accent active:scale-[0.98] pointer-coarse:min-h-10"
						aria-label={t('fx.remove_rate', { rate: String(rate) })}
						onclick={() => removeRate(rate)}
					>
						<span>{rate}</span>
						<Icon name="lucide:x" class="size-3 text-muted-foreground" />
					</button>
				{/each}
			</Cluster>
		{/if}
		<Table
			{ctx}
			of={table}
			controlled
			embedded
			columns={[
				{ field: 'rate', label: t('fx.rate'), align: 'end' },
				{ field: 'vs_today', label: t('fx.vs_today'), align: 'end' },
				{
					field: 'usd',
					label: t('fx.usd_result'),
					kind: { kind: 'money', currency: 'USD' },
					align: 'end'
				},
				{ field: 'settle', label: t('fx.settle'), align: 'end' },
				{ field: 'what', label: t('fx.what_happens') }
			]}
		/>
	</Stack>
{/snippet}

{#snippet chances()}
	{#if deal !== null}
		<OddsTab {ctx} {deal} view={v} rates={rows} today={day.today} />
	{/if}
{/snippet}

{#if record === null}
	<RecordShell
		{ctx}
		of="fx_deal"
		{sections}
		mode="create"
		values={view.mode === 'create' ? view.values : {}}
	/>
{:else}
	<RecordShell
		{ctx}
		of="fx_deal"
		{sections}
		id={record.id}
		subtitle={['pair', 'structure']}
		record_actions={recordActions}
		tabs={[
			{ name: 'today', title: t('fx.tab.today'), icon: 'lucide:gauge', body: today },
			{ name: 'results', title: t('fx.tab.results'), icon: 'lucide:list-checks', body: outcomes },
			{
				name: 'scenarios',
				title: t('fx.tab.scenarios'),
				icon: 'lucide:sliders-horizontal',
				body: played
			},
			{ name: 'odds', title: t('fx.tab.odds'), icon: 'lucide:dice-5', body: chances }
		]}
	/>
{/if}
