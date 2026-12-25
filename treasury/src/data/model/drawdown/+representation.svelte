<script lang="ts">
	/**
	 * One line: its fields (the generated form), then its figures (interest to maturity and accrued to today, charges
	 * actual and estimated, the warnings, and for an earmark the room on every bank line), bank advices, and the
	 * purchase orders it pays. Allocate ranks every facility by its estimated all-in cost above the form; choosing a row
	 * fills in its facility.
	 */
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Badge,
		Button,
		Form,
		RecordShell,
		RunStatus,
		Sheet,
		Table,
		format,
		open_record,
		value_object,
		type RecordSection,
		type RecordView,
		type Value
	} from '@norbital-ai/ui';
	import { Grid, Stack, Surface } from '@norbital-ai/ui/layout';
	import {
		accruedDays,
		addMonths,
		decimal,
		interest,
		sum,
		tenorDays,
		text
	} from '../../../lib/calculations.js';
	import { CONVERTIBLE, PRODUCTS } from '../../../lib/products.js';
	import {
		QUOTE_NOTES,
		compareInvoice,
		decodeFeeRow,
		estimateCharges,
		headroom,
		lineFigures,
		lineWarnings,
		rateDates,
		ratesRead,
		subLimitUsage,
		type Stage
	} from '../../../lib/treasury.js';
	let { view, ctx }: { view: RecordView<'drawdown'>; ctx: PageContext } = $props();
	const t = ctx.t;
	const sections: readonly RecordSection[] = [
		{
			name: 'financing',
			icon: 'lucide:hand-coins',
			title: t('app.sections.financing'),
			fields: ['facility', 'supplier', 'product', 'status', 'currency', 'amount', 'fx_rate_to_usd']
		},
		{
			name: 'references',
			icon: 'lucide:hash',
			title: t('app.sections.references'),
			fields: ['bank_reference', 'lc_number', 'bill_number', 'purpose']
		},
		{
			name: 'dates',
			icon: 'lucide:calendar-days',
			title: t('app.sections.dates'),
			fields: [
				'application_date',
				'released_date',
				'start_date',
				'due_date',
				'lc_expiry_date',
				'expected_draw_date',
				'earliest_invoice_date'
			]
		},
		{
			name: 'pricing',
			icon: 'lucide:percent',
			title: t('app.sections.pricing'),
			fields: [
				'interest_rate_pct',
				'rate_source',
				'charge_rate_pct',
				'day_count_basis',
				'terms_days'
			]
		},
		{
			name: 'settlement',
			icon: 'lucide:badge-check',
			title: t('app.sections.settlement'),
			fields: ['settlement_date', 'settled_interest', 'settled_by', 'converted_from']
		},
		{
			name: 'evidence',
			icon: 'lucide:paperclip',
			title: t('app.sections.evidence'),
			fields: ['charges'],
			default_open: false
		},
		{
			name: 'notes',
			icon: 'lucide:notebook-pen',
			title: t('app.sections.notes'),
			fields: ['notes', 'discrepancy_note', 'is_archived'],
			default_open: false
		}
	];

	const day = ctx.clock('day');
	const since = $derived(addMonths(day.today, -11));
	const record = $derived(view.mode === 'create' ? null : view.record);
	const open = $derived(
		record !== null &&
			(record.status === 'earmarked' || record.status === 'applied' || record.status === 'active')
	);
	const bill = $derived(
		record !== null &&
			(record.status === 'applied' || record.status === 'active') &&
			CONVERTIBLE[record.product] !== undefined
	);

	const rateAnchor = $derived(
		record !== null && record.start_date !== null && record.start_date < since
			? record.start_date
			: since
	);
	const facilities = $derived(record === null ? null : ctx.query.facility({ name: 'terms' }));
	const drawdowns = $derived(
		record === null
			? null
			: ctx.query.drawdown({
					name: 'figures',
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
					limit: 10000,
					omit: ['charges']
				})
	);
	const facilityFees = $derived(record === null ? null : ctx.query.facility_fee({ name: 'row' }));
	const rateDays = $derived(
		record === null ? null : ctx.query.fx_rate({ name: 'rates', ...rateDates(rateAnchor) })
	);
	const supplierBanks = $derived(
		record === null
			? null
			: ctx.query.supplier_bank({
					name: 'default',
					where: {
						supplier: record.supplier === null ? { is_null: true } : { eq: record.supplier }
					},
					omit: ['supplier']
				})
	);
	const subLimits = $derived(record === null ? null : ctx.query.sub_limit({ name: 'row' }));
	const lineCharges = $derived(
		record === null
			? null
			: ctx.query.drawdown_charge({ name: 'row', where: { drawdown: { eq: record.id } } })
	);
	const lineOrders = $derived(
		record === null
			? null
			: ctx.query.po_financing({
					name: 'default',
					where: { drawdown: { eq: record.id } },
					omit: ['drawdown']
				})
	);
	/** Everything the figures are worked out from, once all of it has answered. */
	const data = $derived(
		facilities?.current &&
			drawdowns?.current &&
			facilityFees?.current &&
			rateDays?.current &&
			supplierBanks?.current &&
			subLimits?.current &&
			lineCharges?.current &&
			lineOrders?.current && {
				facility: facilities.current,
				drawdown: drawdowns.current,
				facility_fee: facilityFees.current,
				fx_rate: rateDays.current,
				supplier_bank: supplierBanks.current,
				sub_limit: subLimits.current,
				drawdown_charge: lineCharges.current,
				po_financing: lineOrders.current
			}
	);
	const rateRead = $derived(
		data === undefined
			? null
			: ratesRead(data.fx_rate.rows, {
					day: since,
					currencies: [
						...new Set(
							data.facility_fee.rows.flatMap((f) =>
								[f.currency, f.minimum_currency].flatMap((c) =>
									c === null || c === 'USD' ? [] : [c]
								)
							)
						)
					]
				})
	);
	const rated = $derived(
		rateRead === null ? null : ctx.query.fx_rate({ name: 'rates', ...rateRead })
	);
	const fxRows = $derived(rated?.current?.rows ?? []);
	const facility = $derived(data?.facility.rows.find((f) => f.id === record?.facility) ?? null);
	const facilityNames = $derived(
		new Map<string, string>((data?.facility.rows ?? []).map((f) => [f.id, f.name]))
	);
	const fees = $derived(
		(data?.facility_fee.rows ?? []).flatMap((row) => {
			const decoded = decodeFeeRow(row);
			return decoded === null ? [] : [decoded];
		})
	);
	const rounding = $derived(facility?.interest_rounding ?? 'nearest_cent');
	const calculated = $derived(record === null ? null : lineFigures(record, facility));
	const accrued = $derived(
		record === null
			? null
			: interest(
					record.amount,
					record.interest_rate_pct,
					accruedDays(record.start_date, record.due_date, day.today),
					record.day_count_basis,
					rounding
				)
	);
	const actualStages = $derived<Stage[]>([
		...new Set((data?.drawdown_charge.rows ?? []).map((c) => c.stage))
	]);
	const estimates = $derived(
		record === null || data === undefined || (rated !== null && rated.current === undefined)
			? []
			: estimateCharges(record, fees, actualStages, fxRows, record.start_date ?? day.today)
	);
	const charges = $derived([
		...(data?.drawdown_charge.rows ?? []).map((c) => ({ ...c, basis: t('app.line.actual') })),
		...estimates.map((c) => ({
			...c,
			currency: 'USD',
			description: null,
			basis: t('app.line.estimate')
		}))
	]);
	const openLines = $derived(
		(data?.drawdown.rows ?? []).filter(
			(l) => l.status === 'earmarked' || l.status === 'applied' || l.status === 'active'
		)
	);
	const eligibleCodes = $derived(
		record?.supplier === null || data === undefined
			? null
			: data.supplier_bank.rows.flatMap((s) => (s.bank == null ? [] : [s.bank.code]))
	);
	const warnings = $derived(
		record === null || data === undefined
			? []
			: lineWarnings(record, {
					facility,
					offered:
						facility === null
							? []
							: (data.facility.rows.find((f) => f.id === facility.id)?.bank?.offered_products ??
								[]),
					lines: openLines,
					eligible_banks: eligibleCodes,
					sub_limits: subLimitUsage(record, data.sub_limit.rows, openLines),
					today: day.today
				})
	);
	const room = $derived(
		record?.status === 'earmarked' && data !== undefined
			? headroom(data.facility.rows, openLines, record.id)
			: []
	);
	const roomByFacility = $derived(new Map(room.map((r) => [r.facility, r.available])));
	const allocationQuotes = $derived.by(() => {
		if (record?.status !== 'earmarked' || data === undefined) return [];
		const amountUsd = Number(record.amount_usd) > 0 ? record.amount_usd : record.amount;
		const tenor =
			record.terms_days ??
			tenorDays(record.start_date ?? record.expected_draw_date, record.due_date) ??
			90;
		const product = PRODUCTS[record.product].trade ? record.product : 'if';
		return compareInvoice(
			{
				amount: amountUsd,
				tenor: Math.max(1, tenor),
				product,
				eligible:
					eligibleCodes === null || eligibleCodes.length === 0 ? null : new Set(eligibleCodes),
				supplier: record.supplier,
				as_of: day.today
			},
			data.facility.rows,
			data.drawdown.rows.filter((l) => l.id !== record.id),
			fees,
			fxRows,
			data.sub_limit.rows
		).map((q, index) => ({
			...q,
			rank: index + 1,
			facility_name: facilityNames.get(q.facility) ?? '—',
			available: roomByFacility.get(q.facility) ?? null,
			notes: q.notes.map((n) => t(QUOTE_NOTES[n])).join(' · ')
		}));
	});
	const money = (value: string | null) =>
		value === null
			? '—'
			: format({ kind: 'money' }, value, {
					locale: ctx.locale,
					currency: record?.currency ?? 'USD'
				});

	const adviceStart = $derived(record?.start_date ?? record?.expected_draw_date ?? null);
	const converts = $derived(record === null ? undefined : CONVERTIBLE[record.product]?.[0]);
	let sheet = $state<null | 'allocate' | 'advice' | 'settle' | 'close' | 'cancel'>(null);
	/** The run the advice or settlement sheet started: it takes the form's place, so its refusal is read there. */
	let run = $state<string | null>(null);
	let pickedFacility = $state<Id<'facility'> | null>(null);
	const pick = (id: string | undefined) => {
		pickedFacility = data?.facility.rows.find((f) => f.id === id)?.id ?? null;
	};
	const openAllocate = () => {
		pick(record?.facility ?? allocationQuotes.find((q) => q.ok)?.facility);
		sheet = 'allocate';
	};
	const openRun = (next: 'advice' | 'settle') => {
		run = null;
		sheet = next;
	};
	const done = (outcome: { kind: string }) => {
		if (outcome.kind === 'committed') sheet = null;
	};
	const follow = (outcome: { kind: string; output?: Value | undefined }) => {
		if (
			outcome.kind === 'committed' &&
			value_object(outcome.output) &&
			typeof outcome.output.id === 'string'
		)
			run = outcome.output.id;
	};
</script>

{#snippet eligibilityCell({ value }: { value: boolean | undefined })}
	<Badge variant={value ? 'success' : 'warning'}>
		{value ? t('app.costs.eligible') : t('app.costs.ineligible')}
	</Badge>
{/snippet}

{#snippet figures()}
	<Stack gap="md">
		<Grid minimum="compact">
			{#each [[t('app.line.tenor'), calculated?.tenor_days == null ? '—' : t( 'app.line.days', { days: calculated.tenor_days } )], [t('app.line.interest_to_maturity'), money(calculated?.interest_to_maturity ?? null)], [t('app.line.accrued_today'), money(accrued)], [t('app.line.latest_due'), calculated?.latest_due_date == null ? '—' : format( { kind: 'date' }, calculated.latest_due_date, { locale: ctx.locale } )]] as const as [title, value] (title)}
				<Surface tone="card" padding="md" radius="control">
					<Stack gap="xs">
						<p class="text-meta">{title}</p>
						<p class="text-metric">{value}</p>
					</Stack>
				</Surface>
			{/each}
		</Grid>
		<Table
			{ctx}
			of={charges}
			controlled
			embedded
			columns={[
				{ field: 'stage', label: t('app.line.stage') },
				{ field: 'charge_type', label: t('app.line.charge') },
				{
					field: 'amount',
					label: t('app.line.amount'),
					kind: { kind: 'money', currency: 'currency' },
					align: 'end'
				},
				{ field: 'basis', label: t('app.line.basis') }
			]}
		/>
		{#each warnings as w (w.key)}
			<Alert.Root variant="warning">
				<Alert.Description>{t(w.key, w.values)}</Alert.Description>
			</Alert.Root>
		{/each}
		{#if estimates.some((e) => e.amount === null)}
			<Alert.Root variant="warning">
				<Alert.Description>{t('app.charges.missing_fx')}</Alert.Description>
			</Alert.Root>
		{/if}
	</Stack>
{/snippet}

{#snippet headroomTab()}
	<Table
		{ctx}
		of={room}
		controlled
		embedded
		columns={[
			{ field: 'bank', label: t('app.line.bank') },
			{ field: 'name', label: t('app.line.facility') },
			{
				field: 'limit',
				label: t('app.line.limit'),
				kind: { kind: 'money', currency: 'USD' },
				align: 'end'
			},
			{
				field: 'used',
				label: t('app.line.used'),
				kind: { kind: 'money', currency: 'USD' },
				align: 'end'
			},
			{
				field: 'earmarked',
				label: t('app.line.earmarked'),
				kind: { kind: 'money', currency: 'USD' },
				align: 'end'
			},
			{
				field: 'available',
				label: t('app.line.available'),
				kind: { kind: 'money', currency: 'USD' },
				align: 'end'
			}
		]}
	/>
{/snippet}

{#snippet advicesTab()}
	{#if record !== null}
		{@const line = record}
		<Table
			{ctx}
			of="bank_document"
			where={{ drawdown: { eq: line.id } }}
			order_by={{ created_at: 'desc' }}
			columns={['advice_reference', 'bank', 'doc_type', 'advice_date', 'read_status']}
			toolbar={{
				title: false,
				new: () => open_record('bank_document', 'new', { values: { drawdown: line.id } })
			}}
		/>
	{/if}
{/snippet}

{#snippet orders()}
	<Table
		{ctx}
		of={(data?.po_financing.rows ?? []).map((l) => ({
			po_number: l.purchase_order?.po_number ?? '—',
			po_date: l.purchase_order?.po_date ?? null,
			currency: l.purchase_order?.currency ?? null,
			amount:
				l.purchase_order === null
					? null
					: text(sum(l.purchase_order.lines.map((line) => decimal(line.amount))))
		}))}
		controlled
		embedded
		columns={[
			{ field: 'po_number', label: t('app.line.po') },
			{ field: 'po_date', label: t('app.line.po_date'), kind: { kind: 'date' } },
			{
				field: 'amount',
				label: t('app.line.amount'),
				kind: { kind: 'money', currency: 'currency' },
				align: 'end'
			}
		]}
	/>
{/snippet}

{#snippet next()}
	{#if record?.status === 'earmarked'}
		<Button variant="brand" onclick={openAllocate}>{t('app.line.allocate')}</Button>
		<Button variant="outline" onclick={() => (sheet = 'cancel')}>{t('app.line.cancel')}</Button>
	{/if}
	{#if open}
		<Button variant="outline" onclick={() => openRun('advice')}>
			{t('app.line.record_advice')}
		</Button>
	{/if}
	{#if record?.status === 'applied' || record?.status === 'active'}
		<Button variant="outline" onclick={() => openRun('settle')}>{t('app.line.settle')}</Button>
	{/if}
	{#if bill}
		<Button variant="outline" onclick={() => (sheet = 'close')}>{t('app.line.close_bill')}</Button>
	{/if}
{/snippet}

{#if record === null}
	<RecordShell
		{ctx}
		of="drawdown"
		{sections}
		mode="create"
		values={view.mode === 'create' ? view.values : {}}
	/>
{:else}
	<RecordShell
		{ctx}
		of="drawdown"
		{sections}
		id={record.id}
		subtitle={['supplier', 'due_date']}
		footer_actions={next}
		tabs={[
			{
				name: 'figures',
				title: t('app.line.figures'),
				icon: 'lucide:calculator',
				body: figures
			},
			{
				name: 'advices',
				title: t('app.advices.title'),
				icon: 'lucide:file-scan',
				body: advicesTab
			},
			...(room.length > 0
				? [
						{
							name: 'headroom',
							title: t('app.limits.headroom'),
							icon: 'lucide:gauge',
							body: headroomTab
						}
					]
				: []),
			{ name: 'orders', title: t('app.line.orders'), icon: 'lucide:file-text', body: orders }
		]}
	/>
	<Sheet
		open={sheet === 'allocate'}
		on_open_change={(o) => !o && (sheet = null)}
		title={t('app.line.allocate')}
	>
		<Stack gap="md">
			{#if allocationQuotes.length > 0}
				<Stack gap="xs">
					<p class="text-label">{t('app.line.cost_ranking')}</p>
					<Table
						{ctx}
						of={allocationQuotes}
						controlled
						embedded
						columns={[
							{ field: 'rank', label: t('app.costs.rank'), kind: { kind: 'int' }, align: 'end' },
							{ field: 'bank', label: t('app.line.bank') },
							{ field: 'facility_name', label: t('app.line.facility') },
							{ field: 'ok', label: t('app.costs.eligibility'), cell: eligibilityCell },
							{
								field: 'all_in_pct',
								label: t('app.costs.all_in'),
								kind: { kind: 'decimal', scale: 2 },
								align: 'end'
							},
							{
								field: 'total',
								label: t('app.costs.total'),
								kind: { kind: 'money', currency: 'USD' },
								align: 'end'
							},
							{
								field: 'available',
								label: t('app.line.available'),
								kind: { kind: 'money', currency: 'USD' },
								align: 'end'
							},
							{ field: 'notes', label: t('app.costs.notes') }
						]}
						on_open={(q) => pick(q.facility)}
						row_class={(q) =>
							q.facility === pickedFacility ? 'bg-accent/40 [&>td]:bg-accent' : undefined}
					/>
				</Stack>
			{/if}
			{#key pickedFacility}
				<Form
					{ctx}
					of={{ automation: 'drawdown_allocate' }}
					values={{
						earmark: [record.id],
						product: record.product,
						...(pickedFacility === null ? {} : { facility: pickedFacility }),
						...(record.interest_rate_pct === null
							? {}
							: { interest_rate_pct: record.interest_rate_pct })
					}}
					fields={['facility', 'product', 'interest_rate_pct', 'charge_rate_pct']}
					submit={t('app.line.allocate')}
					on_outcome={done}
				/>
			{/key}
		</Stack>
	</Sheet>
	<Sheet
		open={sheet === 'advice'}
		on_open_change={(o) => !o && (sheet = null)}
		title={t('app.line.record_advice')}
	>
		{#if run === null}
			<Form
				{ctx}
				of={{ automation: 'drawdown_record_advice' }}
				values={{
					line: [record.id],
					...(record.bank_reference === null ? {} : { bank_reference: record.bank_reference }),
					...(adviceStart === null ? {} : { start_date: adviceStart }),
					...(record.due_date === null ? {} : { due_date: record.due_date }),
					...(record.interest_rate_pct === null
						? {}
						: { interest_rate_pct: record.interest_rate_pct })
				}}
				fields={[
					'bank_reference',
					'start_date',
					'due_date',
					'released_date',
					'interest_rate_pct',
					'charges',
					'document'
				]}
				submit={t('app.line.record_advice')}
				on_outcome={follow}
			/>
		{:else}
			<RunStatus {ctx} automation="drawdown_record_advice" {run} />
		{/if}
	</Sheet>
	<Sheet
		open={sheet === 'settle'}
		on_open_change={(o) => !o && (sheet = null)}
		title={t('app.line.settle')}
	>
		{#if run === null}
			<Form
				{ctx}
				of={{ automation: 'drawdown_settle' }}
				values={{
					line: [record.id],
					principal: record.amount,
					...(record.due_date === null ? {} : { settlement_date: record.due_date }),
					...(calculated?.interest_to_maturity == null
						? {}
						: { interest: calculated.interest_to_maturity })
				}}
				fields={[
					'settlement_date',
					'principal',
					'interest',
					'interest_rate_pct',
					'charges',
					'document'
				]}
				submit={t('app.line.settle')}
				on_outcome={follow}
			/>
		{:else}
			<RunStatus {ctx} automation="drawdown_settle" {run} />
		{/if}
	</Sheet>
	<Sheet
		open={sheet === 'close'}
		on_open_change={(o) => !o && (sheet = null)}
		title={t('app.line.close_bill')}
	>
		<Form
			{ctx}
			of={{ automation: 'drawdown_close_bill' }}
			values={{
				bill: [record.id],
				...(record.due_date === null ? {} : { date: record.due_date }),
				settlement: {
					how: 'convert',
					due_date: record.due_date ?? day.today,
					...(converts === undefined ? {} : { new_product: converts })
				}
			}}
			fields={['date', 'settlement', 'charges']}
			submit={t('app.line.close_bill')}
			on_outcome={done}
		/>
	</Sheet>
	<Sheet
		open={sheet === 'cancel'}
		on_open_change={(o) => !o && (sheet = null)}
		title={t('app.line.cancel')}
	>
		<Form
			{ctx}
			of={{ automation: 'drawdown_cancel' }}
			values={{ earmark: [record.id] }}
			fields={[]}
			submit={t('app.line.cancel')}
			on_outcome={done}
		/>
	</Sheet>
{/if}
