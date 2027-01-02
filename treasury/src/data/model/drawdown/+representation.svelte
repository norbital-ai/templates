<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Badge,
		Field,
		Form,
		Icon,
		RecordShell,
		RunStatus,
		Sheet,
		Table,
		TableSkeleton,
		automation_outcome,
		format,
		value_object,
		type RecordAction,
		type RecordSection,
		type Value
	} from '@norbital-ai/ui';
	import { Cluster, Grid, Stack, Surface } from '@norbital-ai/ui/layout';
	import { decodeNotes } from '../../../service/notes/+service.ts';
	import { CONVERTIBLE } from '../../../service/products/+service.ts';
	import {
		CHANGES,
		cachedReport,
		together,
		viewerCacheKey
	} from '../../../lib/report-cache.svelte.js';

	let { view, ctx }: { view: ModelRecordView<'drawdown'>; ctx: ModelPageContext<'drawdown'> } =
		$props();
	const t = ctx.t;
	const treasuryCtx = $derived(ctx.for('treasury'));
	const cancelCtx = $derived(ctx.for('treasury', 'finance'));
	const reportCtx = $derived(ctx.for('treasury', 'finance', 'viewer'));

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
	const record = $derived(view.mode === 'create' ? null : view.record);
	const openForAdvice = $derived(
		record !== null &&
			(record.status === 'earmarked' || record.status === 'applied' || record.status === 'active')
	);
	const canSettle = $derived(
		record !== null && (record.status === 'active' || record.status === 'unclear')
	);
	const bill = $derived(
		record !== null &&
			(record.status === 'applied' || record.status === 'active') &&
			CONVERTIBLE[record.product] !== undefined
	);

	const watch = $derived.by(() => {
		const line = record;
		if (line === null) return null;
		return together([
			ctx.query.drawdown({ name: 'default', aggregate: CHANGES, as_of: 'approved' }),
			ctx.query.drawdown_charge({
				name: 'default',
				where: { drawdown: { eq: line.id } },
				aggregate: CHANGES
			}),
			ctx.query.po_financing({
				name: 'default',
				where: { drawdown: { eq: line.id } },
				aggregate: CHANGES
			}),
			ctx.query.facility({ name: 'default', aggregate: CHANGES }),
			ctx.query.facility_fee({ name: 'default', aggregate: CHANGES }),
			ctx.query.sub_limit({ name: 'default', aggregate: CHANGES }),
			ctx.query.fx_rate({ name: 'default', aggregate: CHANGES })
		]);
	});

	const report = cachedReport({
		key: () =>
			record === null || reportCtx === null
				? null
				: `${viewerCacheKey(ctx)}:${record.id}:${record.revision}:${day.today}`,
		first: () =>
			record === null || reportCtx === null || watch?.current === undefined
				? undefined
				: { id: record.id, stamp: watch.current, reader: reportCtx },
		load: ({ id, reader }) => reader.run('drawdown_analysis', { drawdown: id })
	});
	const analysis = $derived(report.current);

	const charges = $derived(
		(analysis?.charges ?? []).map((c) => ({
			stage: t(`models.drawdown_charge.fields.stage.${c.stage}`),
			charge_type: t(`models.drawdown_charge.fields.charge_type.${c.charge_type}`),
			currency: c.currency,
			amount: c.amount ?? null,
			basis: c.actual ? t('app.line.actual') : t('app.line.estimate'),
			actual: c.actual
		}))
	);
	const allocationQuotes = $derived(
		(analysis?.allocation_quotes ?? []).map((q) => ({
			...q,
			notes: q.note_keys.map((key) => t(key)).join(' · ')
		}))
	);
	const discrepancies = $derived(decodeNotes(record?.discrepancy_note, t));

	const money = (value: string | null | undefined) =>
		value == null
			? '—'
			: format({ kind: 'money' }, value, {
					locale: ctx.locale,
					currency: record?.currency ?? 'USD'
				});

	const adviceStart = $derived(record?.start_date ?? record?.expected_draw_date ?? null);
	const converts = $derived(record === null ? undefined : CONVERTIBLE[record.product]?.[0]);
	let sheet = $state<null | 'allocate' | 'advice' | 'settle' | 'close'>(null);
	let run = $state<string | null>(null);
	const defaultFacility = $derived(
		record?.facility ?? allocationQuotes.find((q) => q.ok)?.facility ?? null
	);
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
	const recordActions = $derived.by<readonly RecordAction[]>(() => {
		if (record === null) return [];
		const row = record;
		const items: RecordAction[] = [];
		if (row.status === 'earmarked' && treasuryCtx !== null) {
			items.push({
				key: 'allocate',
				icon: 'lucide:landmark',
				label: t('app.line.allocate'),
				run: () => {
					sheet = 'allocate';
				}
			});
		}
		if (treasuryCtx !== null && openForAdvice) {
			items.push({
				key: 'record_advice',
				icon: 'lucide:file-scan',
				label: t('app.line.record_advice'),
				run: () => {
					openRun('advice');
				}
			});
		}
		if (treasuryCtx !== null && canSettle) {
			items.push({
				key: 'settle',
				icon: 'lucide:badge-check',
				label: t('app.line.settle'),
				run: () => {
					openRun('settle');
				}
			});
		}
		if (treasuryCtx !== null && bill) {
			items.push({
				key: 'close_bill',
				icon: 'lucide:arrow-left-right',
				label: t('app.line.close_bill'),
				run: () => {
					sheet = 'close';
				}
			});
		}
		if (row.status === 'earmarked' && cancelCtx !== null) {
			const canceller = cancelCtx;
			items.push({
				key: 'cancel',
				icon: 'lucide:ban',
				label: t('app.line.cancel'),
				group: 'danger',
				destructive: true,
				confirm: {
					title: t('app.line.cancel'),
					body: t('automations.drawdown_cancel.description'),
					confirm_label: t('app.line.cancel'),
					destructive: true
				},
				run: () => automation_outcome(canceller.run('drawdown_cancel', { earmark: [row.id] }))
			});
		}
		return items;
	});
</script>

{#snippet eligibilityCell({ value }: { value: boolean | undefined })}
	<Badge variant={value ? 'success' : 'warning'}>
		{value ? t('app.costs.eligible') : t('app.costs.ineligible')}
	</Badge>
{/snippet}

{#snippet basisCell({ value, row }: { value: string | undefined; row: (typeof charges)[number] })}
	<Badge variant={row.actual ? 'outline' : 'default'}>{value ?? '—'}</Badge>
{/snippet}

{#snippet figures()}
	{#if analysis === undefined}
		<div aria-busy="true"><TableSkeleton /></div>
	{:else}
		<Stack gap="md">
			<Grid as="dl" minimum="compact" data-metrics>
				{#each [[t('app.line.tenor'), analysis.tenor_days == null ? '—' : t( 'app.line.days', { days: analysis.tenor_days } )], [t('app.line.interest_to_maturity'), money(analysis.interest_to_maturity)], [t('app.line.accrued_today'), money(analysis.accrued_today)], [t('app.line.latest_due'), analysis.latest_due_date == null ? '—' : format( { kind: 'date' }, analysis.latest_due_date, { locale: ctx.locale } )]] as const as [title, value] (title)}
					<Surface tone="card" padding="md" radius="control">
						<Stack gap="xs">
							<dt class="text-meta">{title}</dt>
							<dd class="text-metric tabular-nums">{value}</dd>
						</Stack>
					</Surface>
				{/each}
			</Grid>
			{#each discrepancies as note, index (index)}
				<Alert.Root variant="warning">
					<Alert.Description>{note}</Alert.Description>
				</Alert.Root>
			{/each}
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
					{ field: 'basis', label: t('app.line.basis'), cell: basisCell }
				]}
			/>
			{#each analysis.warnings as w (w.key)}
				<Alert.Root variant="warning">
					<Alert.Description>{t(w.key, w.values)}</Alert.Description>
				</Alert.Root>
			{/each}
			{#if analysis.has_missing_fx}
				<Alert.Root variant="warning">
					<Alert.Description>{t('app.charges.missing_fx')}</Alert.Description>
				</Alert.Root>
			{/if}
		</Stack>
	{/if}
{/snippet}

{#snippet headroomTab()}
	<Table
		{ctx}
		of={analysis?.room ?? []}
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
				new:
					treasuryCtx !== null
						? () => treasuryCtx.open('bank_document', 'new', { values: { drawdown: line.id } })
						: false
			}}
		/>
	{/if}
{/snippet}

{#snippet orders()}
	<Table
		{ctx}
		of={analysis?.orders ?? []}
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
		on_open={(row) => ctx.open('purchase_order', row.id)}
	/>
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
		record_actions={recordActions}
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
			...(record.status === 'earmarked'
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
	{#if treasuryCtx !== null}
		{@const writer = treasuryCtx}
		<Sheet
			open={sheet === 'allocate'}
			on_open_change={(o) => !o && (sheet = null)}
			title={t('app.line.allocate')}
		>
			<Form
				ctx={writer}
				of={{ automation: 'drawdown_allocate' }}
				values={{
					earmark: [record.id],
					product: record.product,
					...(defaultFacility === null ? {} : { facility: defaultFacility }),
					...(record.interest_rate_pct === null
						? {}
						: { interest_rate_pct: record.interest_rate_pct })
				}}
				fields={['facility', 'product', 'interest_rate_pct', 'charge_rate_pct']}
				submit={t('app.line.allocate')}
				on_outcome={done}
			>
				{#snippet children(form)}
					<Stack gap="md">
						{#if allocationQuotes.length > 0}
							<Stack gap="xs" class="@container">
								<p class="text-label">{t('app.line.cost_ranking')}</p>
								<div class="hidden @md:block">
									<Table
										ctx={writer}
										of={allocationQuotes}
										controlled
										embedded
										columns={[
											{
												field: 'rank',
												label: t('app.costs.rank'),
												kind: { kind: 'int' },
												align: 'end'
											},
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
										on_open={(q) => form.set('facility', q.facility)}
										row_class={(q) =>
											q.facility === form.get('facility')
												? 'bg-accent/40 [&>td]:bg-accent'
												: undefined}
									/>
								</div>
								<div class="@md:hidden">
									<Stack gap="xs">
										{#each allocationQuotes as q (q.facility)}
											{@const active = q.facility === form.get('facility')}
											<button
												type="button"
												aria-pressed={active}
												onclick={() => form.set('facility', q.facility)}
												class={[
													'flex min-h-14 w-full flex-col gap-1.5 rounded-md border p-3 text-left transition-colors active:scale-[0.99] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
													active
														? 'border-brand bg-accent/50'
														: 'border-border bg-card hover:bg-accent/30'
												].join(' ')}
											>
												<Cluster gap="xs" align="center" justify="between">
													<span class="min-w-0 truncate text-sm font-medium">
														#{q.rank} · {q.bank} · {q.facility_name}
													</span>
													<Cluster gap="xs" align="center">
														<Badge variant={q.ok ? 'success' : 'warning'}>
															{q.ok ? t('app.costs.eligible') : t('app.costs.ineligible')}
														</Badge>
														{#if active}
															<Icon name="lucide:check" class="size-4 shrink-0 text-brand" />
														{/if}
													</Cluster>
												</Cluster>
												<Cluster gap="md" align="baseline" class="text-xs">
													<span>
														<span class="text-muted-foreground">{t('app.costs.all_in')}:</span>
														<span class="font-medium tabular-nums">
															{q.all_in_pct == null ? '—' : `${Number(q.all_in_pct).toFixed(2)}%`}
														</span>
													</span>
													<span>
														<span class="text-muted-foreground">{t('app.costs.total')}:</span>
														<span class="font-medium tabular-nums">
															{q.total == null
																? '—'
																: format({ kind: 'money' }, q.total, {
																		locale: ctx.locale,
																		currency: 'USD'
																	})}
														</span>
													</span>
													<span>
														<span class="text-muted-foreground">{t('app.line.available')}:</span>
														<span class="font-medium tabular-nums">
															{q.available == null
																? '—'
																: format({ kind: 'money' }, q.available, {
																		locale: ctx.locale,
																		currency: 'USD'
																	})}
														</span>
													</span>
												</Cluster>
												{#if q.notes}
													<p class="text-xs text-muted-foreground">{q.notes}</p>
												{/if}
											</button>
										{/each}
									</Stack>
								</div>
							</Stack>
						{/if}
						<Grid minimum="compact" gap="md">
							<Field ctx={writer} name="facility" />
							<Field ctx={writer} name="product" />
							<Field ctx={writer} name="interest_rate_pct" />
							<Field ctx={writer} name="charge_rate_pct" />
						</Grid>
					</Stack>
				{/snippet}
			</Form>
		</Sheet>
		<Sheet
			open={sheet === 'advice'}
			on_open_change={(o) => !o && (sheet = null)}
			title={t('app.line.record_advice')}
		>
			{#if run === null}
				<Form
					ctx={writer}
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
				<RunStatus ctx={writer} automation="drawdown_record_advice" {run} />
			{/if}
		</Sheet>
		<Sheet
			open={sheet === 'settle'}
			on_open_change={(o) => !o && (sheet = null)}
			title={t('app.line.settle')}
		>
			{#if run === null}
				<Form
					ctx={writer}
					of={{ automation: 'drawdown_settle' }}
					values={{
						line: [record.id],
						principal: record.amount,
						...(record.due_date === null ? {} : { settlement_date: record.due_date }),
						...(analysis?.interest_to_maturity == null
							? {}
							: { interest: analysis.interest_to_maturity })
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
				<RunStatus ctx={writer} automation="drawdown_settle" {run} />
			{/if}
		</Sheet>
		<Sheet
			open={sheet === 'close'}
			on_open_change={(o) => !o && (sheet = null)}
			title={t('app.line.close_bill')}
		>
			<Form
				ctx={writer}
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
	{/if}
{/if}
