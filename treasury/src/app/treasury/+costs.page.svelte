<script lang="ts">
	/**
	 * Where should an invoice go? The calculator ranks every bank by all-in cost (interest at the bank's recent rate
	 * plus its charges from the fee rules) and flags the banks that cannot take it: no room, supplier not accepted, tenor
	 * too long, no rate history. Choosing a bank, here or in the comparison, opens its allocation: an earmark waiting for
	 * a bank, or a new one for the invoice. The comparison and the monthly rates are for negotiations. USD trade
	 * financing only. Rates come from the lines started over the last twelve months and those still open.
	 */
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		Combobox,
		EmptyState,
		FieldControl,
		Form,
		Input,
		Picker,
		SegmentedControl,
		Sheet,
		Table,
		TableSkeleton,
		Tabs,
		format
	} from '@norbital-ai/ui';
	import { AppShell, Cluster, Cover, Grid, Stack } from '@norbital-ai/ui/layout';
	import { addMonths } from '../../lib/calculations.js';
	import { PRODUCTS, PRODUCT_CODES, type Product } from '../../lib/products.js';
	import {
		FACILITY_FIELDS,
		LINE_FIELDS,
		QUOTE_NOTES,
		bankSummary,
		chargesSummary,
		compareInvoice,
		decodeFeeRow,
		rateByMonth,
		rateDates,
		ratesRead
	} from '../../lib/treasury.js';
	let { ctx }: { ctx: PageContext } = $props();
	const t = ctx.t;
	const day = ctx.clock('day');
	/** Treasury puts an earmark on a bank's line; Finance plans one and leaves the bank to Treasury. */
	const mayAllocate = $derived(
		(ctx.actor?.kind === 'member' && ctx.actor.admin) || ctx.policies.includes('treasury')
	);
	const mayEarmark = $derived(mayAllocate || ctx.policies.includes('finance'));

	// the twelve months the charges and monthly rates cover
	const since = $derived(addMonths(day.today, -11));
	const read = $derived(
		ctx.query({
			facility: { fields: [...FACILITY_FIELDS], bank: { fields: ['code'] }, limit: 1000 },
			drawdown: {
				where: {
					or: [
						{ status: { in: ['earmarked', 'applied', 'active', 'unclear'] } },
						{
							status: { eq: 'settled' },
							or: [
								{ start_date: { gte: since } },
								{ start_date: { is_null: true }, application_date: { gte: since } }
							]
						}
					]
				},
				fields: [...LINE_FIELDS, 'charge_rate_pct', 'supplier'],
				charges: { fields: ['amount', 'fx_rate_to_usd', 'charge_type', 'stage'] },
				limit: 10000
			},
			facility_fee: {
				fields: [
					'facility',
					'fee_type',
					'product',
					'stage',
					'method',
					'currency',
					'rate_pct',
					'amount',
					'minimum_amount',
					'minimum_currency',
					'include_in_estimates'
				],
				limit: 1000
			},
			fx_rate: rateDates(since),
			sub_limit: { fields: ['facility', 'name', 'product', 'supplier', 'limit'], limit: 1000 }
		})
	);
	// the fee currencies over the window: each one's latest rate on or before it, then every later one
	const rateRead = $derived(
		read.current === undefined
			? null
			: ratesRead(read.current.fx_rate.rows, {
					day: since,
					currencies: [
						...new Set(
							read.current.facility_fee.rows.flatMap((f) =>
								[f.currency, f.minimum_currency].flatMap((c) =>
									c === null || c === 'USD' ? [] : [c]
								)
							)
						)
					]
				})
	);
	const rated = $derived(rateRead === null ? null : ctx.query({ fx_rate: rateRead }));
	const fxRows = $derived(rated?.current?.fx_rate.rows ?? []);
	const failed = $derived(read.error ?? rated?.error);
	const loading = $derived(
		read.current === undefined || (rated !== null && rated.current === undefined)
	);
	const facilities = $derived(read.current?.facility.rows ?? []);
	const facilityNames = $derived(new Map<string, string>(facilities.map((f) => [f.id, f.name])));
	const incomplete = $derived(
		[...Object.values(read.current ?? {}), rated?.current?.fx_rate].some(
			(page) => page?.next != null
		)
	);
	const lines = $derived(read.current?.drawdown.rows ?? []);
	const banks = $derived(new Map(facilities.map((f) => [f.id, f.bank?.code ?? '—'])));
	const fees = $derived(
		(read.current?.facility_fee.rows ?? []).flatMap((row) => {
			const decoded = decodeFeeRow(row);
			return decoded === null ? [] : [decoded];
		})
	);

	let amount = $state('500000');
	let tenor = $state('150');
	let product = $state<Product>('if');
	let supplier = $state<Id<'business_partner'> | null>(null);
	const chosen = $derived(
		supplier === null
			? null
			: ctx.query({
					business_partner: {
						where: { id: { eq: supplier } },
						fields: [],
						eligible_banks: { fields: ['bank'], bank: { fields: ['code'] } },
						limit: 1
					}
				})
	);
	const eligible = $derived.by(() => {
		const partner = chosen?.current?.business_partner.rows[0];
		return partner === undefined
			? null
			: new Set(
					partner.eligible_banks.map((e) => e.bank?.code).filter((c): c is string => c != null)
				);
	});
	const quotes = $derived(
		Number(amount) > 0 && Number(tenor) > 0
			? compareInvoice(
					{
						amount: String(Number(amount)),
						tenor: Number(tenor),
						product,
						eligible,
						supplier,
						as_of: day.today
					},
					facilities,
					lines,
					fees,
					fxRows,
					read.current?.sub_limit.rows ?? []
				).map((q) => ({
					...q,
					facility_name: facilityNames.get(q.facility) ?? '—',
					notes: q.notes.map((n) => t(QUOTE_NOTES[n])).join(' · ')
				}))
			: []
	);
	const best = $derived(quotes.find((q) => q.ok));
	const summary = $derived(
		bankSummary(
			facilities,
			lines,
			day.today,
			chargesSummary(lines, banks, fees, fxRows, day.today)
		).map((row) => ({
			...row,
			facility_name: facilityNames.get(row.facility) ?? '—'
		}))
	);
	const heat = $derived<Record<string, string | null>[]>(
		rateByMonth(lines, banks, day.today).map((row) => ({
			...row,
			bank: row.bank === 'all' ? t('app.dashboard.all_banks') : row.bank
		}))
	);
	const months = $derived(Object.keys(heat[0] ?? {}).filter((k) => k !== 'bank'));
	const usd = (value: string | null) =>
		value === null
			? '—'
			: format({ kind: 'money' }, value, { locale: ctx.locale, currency: 'USD' });

	/** The bank chosen for the invoice, and what its allocation sheet shows. */
	let chosenBank = $state<{
		readonly facility: (typeof facilities)[number];
		readonly all_in_pct: string | null;
	} | null>(null);
	let sheet = $state<'allocate' | 'earmark'>('allocate');
	let earmark = $state<Id<'drawdown'> | null>(null);
	const choose = (row: { readonly facility: string; readonly all_in_pct: string | null }) => {
		const facility = facilities.find((f) => f.id === row.facility);
		if (facility === undefined) return;
		chosenBank = { facility, all_in_pct: row.all_in_pct };
		earmark = null;
		sheet = mayAllocate ? 'allocate' : 'earmark';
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
	<Stack gap="sm">
		<div
			class="rounded-md border border-border bg-card p-4"
			{@attach ctx.ui.landmarks?.anchor('invoice')}
		>
			<Grid minimum="compact" gap="sm">
				<FieldControl id="costs-amount" label={t('app.costs.amount')}>
					<Input id="costs-amount" type="number" bind:value={amount} />
				</FieldControl>
				<FieldControl id="costs-tenor" label={t('app.costs.tenor')}>
					<Input id="costs-tenor" type="number" bind:value={tenor} />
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
		{#if quotes.length > 0}
			<Cluster
				gap="sm"
				align="center"
				justify="between"
				class="rounded-md border border-border bg-card px-4 py-2.5 text-sm"
			>
				{#if best}
					<p>
						<Badge variant="success">{t('app.costs.eligible')}</Badge>
						<span class="tabular-nums">
							{t('app.costs.best_option', {
								bank: best.bank,
								facility: best.facility_name,
								rate: best.all_in_pct === null ? '—' : Number(best.all_in_pct).toFixed(2),
								total: usd(best.total)
							})}
						</span>
					</p>
					{#if mayEarmark}
						<Button
							variant="brand"
							onclick={() => choose(best)}
							{@attach ctx.ui.landmarks?.anchor('allocate')}
						>
							{t('app.costs.allocate_earmark')}
						</Button>
					{/if}
				{:else}
					<p>
						<Badge variant="warning">{t('app.costs.ineligible')}</Badge>
						<span class="text-muted-foreground">{t('app.costs.no_eligible')}</span>
					</p>
				{/if}
			</Cluster>
		{/if}
	</Stack>
{/snippet}

{#snippet calculator()}
	{#if failed !== undefined}
		<EmptyState title={t('app.dashboard.error')} hint={failed.message} />
	{:else if loading}
		<div aria-busy="true"><TableSkeleton /></div>
	{:else if incomplete}
		<EmptyState title={t('app.dashboard.error')} hint={t('reports.incomplete')} />
	{:else}
		<Cover size="fill" gap="md" top={calculatorTop}>
			<Table
				{ctx}
				of={quotes}
				controlled
				toolbar={{ title: false }}
				columns={[
					{ field: 'bank', label: t('app.line.bank') },
					{ field: 'facility_name', label: t('app.line.facility') },
					{ field: 'ok', label: t('app.costs.eligibility'), cell: eligibilityCell },
					{
						field: 'rate',
						label: t('app.costs.rate'),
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
						field: 'charges',
						label: t('app.costs.charges'),
						kind: { kind: 'money', currency: 'USD' },
						align: 'end'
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
				{...mayEarmark ? { on_open: choose } : {}}
			/>
		</Cover>
	{/if}
{/snippet}

{#snippet comparison()}
	{#if failed !== undefined}
		<EmptyState title={t('app.dashboard.error')} hint={failed.message} />
	{:else if loading}
		<div aria-busy="true"><TableSkeleton /></div>
	{:else if incomplete}
		<EmptyState title={t('app.dashboard.error')} hint={t('reports.incomplete')} />
	{:else}
		<Table
			{ctx}
			of={summary}
			controlled
			toolbar={{ title: false }}
			columns={[
				{ field: 'rank', label: t('app.costs.rank'), kind: { kind: 'int' }, align: 'end' },
				{ field: 'bank', label: t('app.line.bank') },
				{ field: 'facility_name', label: t('app.line.facility') },
				{
					field: 'latest_rate',
					label: t('app.costs.latest_rate'),
					kind: { kind: 'decimal', scale: 2 },
					align: 'end'
				},
				{
					field: 'recent_rate',
					label: t('app.costs.recent_rate'),
					kind: { kind: 'decimal', scale: 2 },
					align: 'end'
				},
				{ field: 'spread_bps', label: t('app.costs.spread'), kind: { kind: 'int' }, align: 'end' },
				{
					field: 'book_rate',
					label: t('app.costs.book_rate'),
					kind: { kind: 'decimal', scale: 2 },
					align: 'end'
				},
				{
					field: 'charges_pct',
					label: t('app.charges.pct_of_amount'),
					kind: { kind: 'decimal', scale: 2 },
					align: 'end'
				},
				{
					field: 'charges_pa',
					label: t('app.charges.pct_per_annum'),
					kind: { kind: 'decimal', scale: 2 },
					align: 'end'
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
					align: 'end'
				},
				{
					field: 'available',
					label: t('app.line.available'),
					kind: { kind: 'money', currency: 'USD' },
					align: 'end'
				}
			]}
			{...mayEarmark ? { on_open: choose } : {}}
		/>
	{/if}
{/snippet}

{#snippet rates()}
	{#if failed !== undefined}
		<EmptyState title={t('app.dashboard.error')} hint={failed.message} />
	{:else if loading}
		<div aria-busy="true"><TableSkeleton /></div>
	{:else if incomplete}
		<EmptyState title={t('app.dashboard.error')} hint={t('reports.incomplete')} />
	{:else}
		<Table
			{ctx}
			of={heat}
			controlled
			layout="grid"
			toolbar={{ title: false }}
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
			{ name: 'calculator', title: t('app.costs.calculator'), body: calculator },
			{ name: 'comparison', title: t('app.costs.comparison'), body: comparison },
			{ name: 'rates', title: t('app.costs.by_month'), body: rates }
		]}
	/>
	<Sheet
		open={chosenBank !== null}
		on_open_change={(open) => !open && (chosenBank = null)}
		title={chosenBank === null
			? ''
			: `${chosenBank.facility.bank?.code ?? '—'} · ${chosenBank.facility.name}`}
	>
		{#if chosenBank !== null}
			{@const facility = chosenBank.facility}
			<Stack gap="md">
				{#if chosenBank.all_in_pct !== null}
					<p class="text-meta tabular-nums">
						{t('app.costs.all_in')}: {Number(chosenBank.all_in_pct).toFixed(2)}%
					</p>
				{/if}
				{#if mayAllocate}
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
				{#if sheet === 'allocate'}
					<FieldControl id="costs-earmark" label={t('app.costs.earmark')}>
						<Picker
							{ctx}
							id="costs-earmark"
							of="drawdown"
							where={{ status: { eq: 'earmarked' } }}
							value={earmark}
							on_change={(id) => (earmark = id)}
						/>
					</FieldControl>
					{#if earmark !== null}
						<Form
							{ctx}
							of={{ automation: 'drawdown_allocate' }}
							values={{ earmark: [earmark], facility: facility.id, product }}
							fields={['interest_rate_pct', 'charge_rate_pct']}
							submit={t('app.line.allocate')}
							on_outcome={done}
						/>
					{/if}
				{:else}
					<Form
						{ctx}
						of="drawdown"
						mode="create"
						values={{
							status: 'earmarked',
							product,
							...(Number(amount) > 0 ? { amount: String(Number(amount)) } : {}),
							...(supplier === null ? {} : { supplier }),
							...(mayAllocate
								? { facility: facility.id }
								: { notes: `${facility.bank?.code ?? '—'} · ${facility.name}` })
						}}
						fields={[
							...(mayAllocate ? (['facility'] as const) : []),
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
