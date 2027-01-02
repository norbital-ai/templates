<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		Combobox,
		EmptyState,
		FieldControl,
		Form,
		Input,
		MoneyInput,
		Picker,
		SegmentedControl,
		Sheet,
		Table,
		TableSkeleton,
		Tabs,
		format
	} from '@norbital-ai/ui';
	import { AppShell, Bound, Cluster, Grid, Scroll, Stack, Surface } from '@norbital-ai/ui/layout';
	import { PRODUCTS, PRODUCT_CODES, type Product } from '../../service/products/+service.ts';
	import {
		CHANGES,
		cachedReport,
		together,
		viewerCacheKey
	} from '../../lib/report-cache.svelte.js';

	let { ctx }: { ctx: AppPageContext<'treasury', 'costs'> } = $props();
	const t = ctx.t;
	const day = ctx.clock('day');
	const allocateCtx = $derived(ctx.for('treasury'));
	const earmarkCtx = $derived(ctx.for('treasury', 'finance'));

	let amount = $state('500000');
	let tenor = $state('150');
	let product = $state<Product>('if');
	let supplier = $state<Id<'business_partner'> | null>(null);

	const watch = together([
		ctx.query.facility({ name: 'default', aggregate: CHANGES }),
		ctx.query.drawdown({ name: 'default', aggregate: CHANGES, as_of: 'approved' }),
		ctx.query.facility_fee({ name: 'default', aggregate: CHANGES }),
		ctx.query.sub_limit({ name: 'default', aggregate: CHANGES }),
		ctx.query.fx_rate({ name: 'default', aggregate: CHANGES }),
		ctx.query.supplier_bank({ name: 'default', aggregate: CHANGES })
	]);

	const parsedAmount = $derived(Number(amount) > 0 ? String(Number(amount)) : null);
	const parsedTenor = $derived(
		Number.isInteger(Number(tenor)) && Number(tenor) > 0 ? Number(tenor) : null
	);

	const report = cachedReport({
		key: () =>
			`${viewerCacheKey(ctx)}:${day.today}:${parsedAmount ?? ''}:${parsedTenor ?? ''}:${product}:${supplier ?? ''}`,
		first: () => watch.current,
		load: () =>
			ctx.run('treasury_costs', {
				as_of: day.today,
				...(parsedAmount === null ? {} : { amount: parsedAmount }),
				...(parsedTenor === null ? {} : { tenor: parsedTenor }),
				product,
				...(supplier === null ? {} : { supplier })
			})
	});

	const data = $derived(report.current);
	const failed = $derived(watch.error ?? report.error);
	const facilities = $derived(data?.facilities ?? []);
	const quotes = $derived(
		(data?.quotes ?? []).map((q) => ({
			...q,
			notes: q.note_keys.map((key) => t(key)).join(' · ')
		}))
	);
	const best = $derived(quotes.find((q) => q.ok));
	const summary = $derived(data?.summary ?? []);
	const months = $derived(data?.months ?? []);
	const heat = $derived<Record<string, string | null>[]>(
		(data?.heat ?? []).map((row) => ({
			...Object.fromEntries(Object.entries(row.values).map(([k, v]) => [k, v ?? null])),
			bank: row.bank === 'all' ? t('app.dashboard.all_banks') : row.bank
		}))
	);
	const usd = (value: string | null | undefined) =>
		value == null ? '—' : format({ kind: 'money' }, value, { locale: ctx.locale, currency: 'USD' });

	let chosenBank = $state<{
		readonly facility: {
			readonly id: Id<'facility'>;
			readonly name: string;
			readonly bank_code: string;
		};
		readonly all_in_pct: string | null;
	} | null>(null);
	let sheet = $state<'allocate' | 'earmark'>('allocate');
	let earmark = $state<Id<'drawdown'> | null>(null);
	const choose = (row: { readonly facility: string; readonly all_in_pct?: string | null }) => {
		const facility = facilities.find((f) => f.id === row.facility);
		if (facility === undefined) return;
		chosenBank = { facility, all_in_pct: row.all_in_pct ?? null };
		earmark = null;
		sheet = allocateCtx !== null ? 'allocate' : 'earmark';
	};
	const done = (outcome: { kind: string }) => {
		if (outcome.kind === 'committed') chosenBank = null;
	};
</script>

{#snippet eligibilityCell({ value }: { value: boolean | undefined })}
	<Badge variant={value ? 'success' : 'warning'}>
		{value ? t('app.costs.eligible') : t('app.costs.ineligible')}
	</Badge>
{/snippet}

{#snippet calculatorTop()}
	<Surface tone="card" padding="md" radius="control">
		<Stack gap="sm">
			<div {@attach ctx.ui.landmarks?.anchor('invoice')}>
				<Grid minimum="compact" gap="sm">
					<FieldControl id="costs-amount" label={t('app.costs.amount')}>
						<MoneyInput
							{ctx}
							id="costs-amount"
							currency="USD"
							min={0}
							value={amount === '' ? null : amount}
							on_change={(next) => (amount = next === null ? '' : String(next))}
						/>
					</FieldControl>
					<FieldControl id="costs-tenor" label={t('app.costs.tenor')}>
						<Input
							id="costs-tenor"
							type="text"
							inputmode="numeric"
							enterkeyhint="done"
							autocomplete="off"
							bind:value={tenor}
						/>
					</FieldControl>
					<FieldControl id="costs-product" label={t('app.costs.product')}>
						<Combobox
							id="costs-product"
							options={PRODUCT_CODES.filter((p) => PRODUCTS[p].trade).map((p) => ({
								value: p,
								label: t(`models.drawdown.fields.product.${p}`)
							}))}
							value={product}
							on_change={(v) => (product = v ?? 'if')}
						/>
					</FieldControl>
					<FieldControl id="costs-supplier" label={t('app.costs.supplier')}>
						<Picker
							{ctx}
							id="costs-supplier"
							of="business_partner"
							value={supplier}
							on_change={(v) => (supplier = v)}
						/>
					</FieldControl>
				</Grid>
			</div>
			<Cluster gap="sm" align="center" justify="between" class="min-h-9 text-sm">
				{#if best}
					<p>
						<Badge variant="success">{t('app.costs.eligible')}</Badge>
						<span class="tabular-nums">
							{t('app.costs.best_option', {
								bank: best.bank,
								facility: best.facility_name,
								rate: best.all_in_pct == null ? '—' : Number(best.all_in_pct).toFixed(2),
								total: usd(best.total)
							})}
						</span>
					</p>
					{#if earmarkCtx !== null}
						<Button
							variant="brand"
							onclick={() => choose(best)}
							{@attach ctx.ui.landmarks?.anchor('allocate')}
						>
							{t('app.costs.allocate_earmark')}
						</Button>
					{/if}
				{:else if quotes.length > 0}
					<p>
						<Badge variant="warning">{t('app.costs.ineligible')}</Badge>
						<span class="text-muted-foreground">{t('app.costs.no_eligible')}</span>
					</p>
				{/if}
			</Cluster>
		</Stack>
	</Surface>
{/snippet}

{#snippet calculator()}
	{#if failed !== undefined}
		<EmptyState title={t('app.dashboard.error')} hint={String(failed)} />
	{:else if data === undefined}
		<div aria-busy="true"><TableSkeleton /></div>
	{:else}
		<Scroll name={t('app.costs.calculator')} size="fill" inset>
			<Stack gap="md">
				{@render calculatorTop()}
				<Bound size="viewport">
					<Table
						{ctx}
						of={quotes}
						toolbar={{ title: false, new: false }}
						columns={[
							{ field: 'bank', label: t('app.line.bank') },
							{ field: 'facility_name', label: t('app.line.facility') },
							{ field: 'ok', label: t('app.costs.eligibility'), cell: eligibilityCell },
							{
								field: 'rate',
								label: t('app.costs.rate'),
								kind: { kind: 'decimal', scale: 2 },
								align: 'end',
								hide: 'narrow'
							},
							{
								field: 'interest',
								label: t('app.dashboard.interest'),
								kind: { kind: 'money', currency: 'USD' },
								align: 'end',
								hide: 'narrow'
							},
							{
								field: 'charges',
								label: t('app.costs.charges'),
								kind: { kind: 'money', currency: 'USD' },
								align: 'end',
								hide: 'narrow'
							},
							{
								field: 'total',
								label: t('app.costs.total'),
								kind: { kind: 'money', currency: 'USD' },
								align: 'end'
							},
							{
								field: 'all_in_pct',
								label: t('app.costs.all_in'),
								kind: { kind: 'decimal', scale: 2 },
								align: 'end'
							},
							{ field: 'notes', label: t('app.costs.notes') }
						]}
						{...earmarkCtx !== null ? { on_open: choose } : {}}
					/>
				</Bound>
			</Stack>
		</Scroll>
	{/if}
{/snippet}

{#snippet comparison()}
	{#if failed !== undefined}
		<EmptyState title={t('app.dashboard.error')} hint={String(failed)} />
	{:else if data === undefined}
		<div aria-busy="true"><TableSkeleton /></div>
	{:else}
		<Table
			{ctx}
			of={summary}
			toolbar={{ title: false, new: false }}
			columns={[
				{ field: 'rank', label: t('app.costs.rank'), kind: { kind: 'int' }, align: 'end' },
				{ field: 'bank', label: t('app.line.bank') },
				{ field: 'facility_name', label: t('app.line.facility') },
				{
					field: 'latest_rate',
					label: t('app.costs.latest_rate'),
					kind: { kind: 'decimal', scale: 2 },
					align: 'end',
					hide: 'narrow'
				},
				{
					field: 'recent_rate',
					label: t('app.costs.recent_rate'),
					kind: { kind: 'decimal', scale: 2 },
					align: 'end',
					hide: 'narrow'
				},
				{
					field: 'spread_bps',
					label: t('app.costs.spread'),
					kind: { kind: 'int' },
					align: 'end',
					hide: 'narrow'
				},
				{
					field: 'book_rate',
					label: t('app.costs.book_rate'),
					kind: { kind: 'decimal', scale: 2 },
					align: 'end',
					hide: 'narrow'
				},
				{
					field: 'charges_pct',
					label: t('app.charges.pct_of_amount'),
					kind: { kind: 'decimal', scale: 2 },
					align: 'end',
					hide: 'narrow'
				},
				{
					field: 'charges_pa',
					label: t('app.charges.pct_per_annum'),
					kind: { kind: 'decimal', scale: 2 },
					align: 'end',
					hide: 'narrow'
				},
				{
					field: 'all_in_pct',
					label: t('app.costs.all_in'),
					kind: { kind: 'decimal', scale: 2 },
					align: 'end'
				},
				{
					field: 'margin_pct',
					label: t('app.costs.margin'),
					kind: { kind: 'decimal', scale: 2 },
					align: 'end',
					hide: 'narrow'
				},
				{
					field: 'available',
					label: t('app.line.available'),
					kind: { kind: 'money', currency: 'USD' },
					align: 'end'
				}
			]}
			{...earmarkCtx !== null ? { on_open: choose } : {}}
		/>
	{/if}
{/snippet}

{#snippet rates()}
	{#if failed !== undefined}
		<EmptyState title={t('app.dashboard.error')} hint={String(failed)} />
	{:else if data === undefined}
		<div aria-busy="true"><TableSkeleton /></div>
	{:else}
		<Table
			{ctx}
			of={heat}
			layout="grid"
			toolbar={{ title: false, new: false }}
			columns={[
				{ field: 'bank', label: t('app.line.bank') },
				...months.map((m) => ({
					field: m,
					label: m,
					kind: { kind: 'decimal', scale: 2 } as const,
					align: 'end' as const
				}))
			]}
		/>
	{/if}
{/snippet}

<AppShell
	icon="lucide:percent"
	title={t('app.costs.title')}
	description={t('app.costs.description')}
	variant="full"
>
	<Tabs
		tabs={[
			{
				name: 'calculator',
				title: t('app.costs.calculator'),
				icon: 'lucide:calculator',
				body: calculator
			},
			{
				name: 'comparison',
				title: t('app.costs.comparison'),
				icon: 'lucide:scale',
				body: comparison
			},
			{ name: 'rates', title: t('app.costs.by_month'), icon: 'lucide:grid-3x3', body: rates }
		]}
	/>
	<Sheet
		open={chosenBank !== null}
		on_open_change={(open) => !open && (chosenBank = null)}
		title={chosenBank === null
			? ''
			: `${chosenBank.facility.bank_code} · ${chosenBank.facility.name}`}
	>
		{#if chosenBank !== null}
			{@const facility = chosenBank.facility}
			<Stack gap="md">
				{#if chosenBank.all_in_pct !== null}
					<p class="text-meta tabular-nums">
						{t('app.costs.all_in')}: {Number(chosenBank.all_in_pct).toFixed(2)}%
					</p>
				{/if}
				{#if allocateCtx !== null}
					<SegmentedControl
						label={t('app.costs.allocate_earmark')}
						options={[
							{ value: 'allocate', label: t('app.costs.allocate_existing') },
							{ value: 'earmark', label: t('app.costs.create_earmark') }
						]}
						value={sheet}
						on_change={(value) => (sheet = value)}
					/>
				{/if}
				{#if sheet === 'allocate' && allocateCtx !== null}
					<FieldControl id="costs-earmark" label={t('app.costs.earmark')}>
						<Picker
							ctx={allocateCtx}
							id="costs-earmark"
							of="drawdown"
							where={{ status: { eq: 'earmarked' } }}
							value={earmark}
							on_change={(id) => (earmark = id)}
						/>
					</FieldControl>
					{#if earmark !== null}
						<Form
							ctx={allocateCtx}
							of={{ automation: 'drawdown_allocate' }}
							values={{ earmark: [earmark], facility: facility.id, product }}
							fields={['interest_rate_pct', 'charge_rate_pct']}
							submit={t('app.line.allocate')}
							on_outcome={done}
						/>
					{/if}
				{:else if allocateCtx !== null}
					<Form
						ctx={allocateCtx}
						of="drawdown"
						mode="create"
						values={{
							status: 'earmarked',
							product,
							facility: facility.id,
							...(parsedAmount === null ? {} : { amount: parsedAmount }),
							...(supplier === null ? {} : { supplier })
						}}
						fields={[
							'facility',
							'supplier',
							'product',
							'currency',
							'amount',
							'expected_draw_date',
							'purpose',
							'notes'
						]}
						submit={t('app.costs.create_earmark')}
						on_outcome={done}
					/>
				{:else if earmarkCtx !== null}
					<Form
						ctx={earmarkCtx}
						of="drawdown"
						mode="create"
						values={{
							status: 'earmarked',
							product,
							notes: `${facility.bank_code} · ${facility.name}`,
							...(parsedAmount === null ? {} : { amount: parsedAmount }),
							...(supplier === null ? {} : { supplier })
						}}
						fields={[
							'supplier',
							'product',
							'currency',
							'amount',
							'expected_draw_date',
							'purpose',
							'notes'
						]}
						submit={t('app.costs.create_earmark')}
						on_outcome={done}
					/>
				{/if}
			</Stack>
		{/if}
	</Sheet>
</AppShell>
