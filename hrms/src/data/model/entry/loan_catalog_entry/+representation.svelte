<script lang="ts">
	import {
		Button,
		Field,
		FieldControl,
		Form,
		Icon,
		MoneyInput,
		RecordShell,
		Surface,
		Table,
		TimeInput,
		Tooltip,
		create_values,
		toast,
		use_record_controller,
		type FormState,
		type InsertOf,
		type Value
	} from '@norbital-ai/ui';
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { Bound, Cluster, Grid, Stack } from '@norbital-ai/ui/layout';
	import type { Id } from '@norbital-ai/fuselage';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { asked } from '../../../../lib/ui/asked.js';
	import { isJsonObject, numberOf } from '../../../../service/foundation/+service.js';
	import CatalogField from '../../../../lib/ui/settings/catalog_field.svelte';
	import { entryCompany } from '../../../../lib/ui/person/entry_company.svelte.js';
	import ScopedPersonField from '../../../../lib/ui/person/scoped_person_field.svelte';
	import {
		buildLoanSchedule,
		loanScheduleProblems,
		loanScheduleState,
		type LoanScheduleProblem
	} from './service/loan_schedule.js';
	import { pageDeductionCap } from '../../../../lib/ui/deduction_cap.svelte.js';

	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'loan_catalog_entry'>;
		ctx: ModelPageContext<'loan_catalog_entry'>;
	} = $props();
	const record = $derived(view.mode === 'create' ? null : view.record);
	const clock = ctx.clock('day');
	const controller = use_record_controller();
	const liveForm = $derived(controller?.current ?? null);

	type Repayment = {
		readonly key: string;
		readonly id: Id<'loan_catalog_entry_repayment'> | null;
		readonly revision: number | null;
		readonly amount: string;
		readonly paid_on: string | null;
		readonly payroll_run_id: Id<'payroll_run'> | null;
	};
	type DraftState =
		{ readonly mode: 'auto' } | { readonly mode: 'manual'; readonly draft: readonly Repayment[] };
	type ScheduleState =
		| { readonly status: 'create'; readonly mode: 'auto' }
		| { readonly status: 'create'; readonly mode: 'manual'; readonly draft: readonly Repayment[] }
		| { readonly status: 'loading' }
		| { readonly status: 'error'; readonly message: string }
		| {
				readonly status: 'ready';
				readonly rows: readonly Repayment[];
				readonly draft: readonly Repayment[] | null;
		  };
	let draftState = $state<DraftState>({ mode: 'auto' });
	let nextLocal = 0;

	const PLAIN = new Intl.NumberFormat('en', { useGrouping: false, maximumFractionDigits: 20 });
	const moneyText = (amount: number) => PLAIN.format(amount);

	const repaymentsQuery = $derived(
		record === null || view.mode === 'create'
			? null
			: ctx.query.loan_catalog_entry_repayment({
					name: 'row',
					where: { loan_id: { eq: record.id } },
					order_by: { paid_on: 'asc' },
					// fuselage-check:allow page-read-limit -- one loan's repayments, every one on its schedule
					limit: 10000
				})
	);

	watch(
		() => record?.id ?? null,
		() => {
			draftState = { mode: 'auto' };
		}
	);

	const loadState = $derived.by<ScheduleState>(() => {
		if (record === null || view.mode === 'create') {
			return draftState.mode === 'manual'
				? { status: 'create', mode: 'manual', draft: draftState.draft }
				: { status: 'create', mode: 'auto' };
		}
		if (repaymentsQuery?.error !== undefined) {
			return { status: 'error', message: repaymentsQuery.error.message };
		}
		const answer = repaymentsQuery?.current;
		if (answer === undefined) return { status: 'loading' };
		const rows: readonly Repayment[] = answer.rows.map((row) => ({
			key: String(row.id),
			id: row.id,
			revision: row.revision,
			amount: row.amount,
			paid_on: row.paid_on ?? null,
			payroll_run_id: row.payroll_run_id ?? null
		}));
		return {
			status: 'ready',
			rows,
			draft: draftState.mode === 'manual' ? draftState.draft : null
		};
	});
	const canEditSchedule = $derived(loadState.status === 'create' || loadState.status === 'ready');

	const given = create_values<InsertOf<'loan_catalog_entry'>>();

	const termsOf = (
		quantityVal: Value | undefined,
		periodVal: Value | undefined
	): { readonly principal: number; readonly from: string; readonly to: string } => {
		const period = isJsonObject(periodVal) ? periodVal : null;
		return {
			principal: numberOf(quantityVal) ?? 0,
			from: typeof period?.from === 'string' ? period.from : '',
			to: typeof period?.to === 'string' ? period.to : ''
		};
	};

	const createTerms = $derived.by(() => {
		if (record !== null) return { principal: 0, from: '', to: '' };
		return termsOf(liveForm?.get('quantity'), liveForm?.get('repayment_period'));
	});

	const createAutoRows = $derived.by<readonly Repayment[]>(() => {
		if (loadState.status !== 'create' || loadState.mode !== 'auto') return [];
		if (loanScheduleState({ ...createTerms, repayments: [] }) === 'NO_TERMS') return [];
		return buildLoanSchedule({ ...createTerms, repayments: [] }).create.map((row) => ({
			key: `auto:${row.paid_on}`,
			id: null,
			revision: null,
			amount: moneyText(row.amount),
			paid_on: row.paid_on,
			payroll_run_id: null
		}));
	});

	const shown = $derived<readonly Repayment[]>(
		loadState.status === 'create'
			? loadState.mode === 'manual'
				? loadState.draft
				: createAutoRows
			: loadState.status === 'ready'
				? (loadState.draft ?? loadState.rows)
				: []
	);

	// On create, keep the parent form's nested `repayments` layer in lockstep with the inline matrix.
	watch(
		() => {
			if (
				record !== null ||
				liveForm === null ||
				liveForm.spec.target.of !== 'model' ||
				liveForm.spec.target.mode !== 'create'
			)
				return null;
			return {
				form: liveForm,
				employment_id: liveForm.get('employment_id'),
				items: shown
			};
		},
		(next) => {
			if (next === null) return;
			next.form.queue_children(
				'repayments',
				next.items.map((row) => ({
					action: 'create' as const,
					values: {
						employment_id: next.employment_id,
						amount: row.amount,
						paid_on: row.paid_on
					}
				}))
			);
		}
	);

	const scheduleFor = (form: FormState) => {
		const terms = termsOf(
			form.get('quantity') ?? record?.quantity,
			form.get('repayment_period') ?? record?.repayment_period
		);
		return {
			...terms,
			repayments: shown.map((row) => ({
				id: row.key,
				amount: Number(row.amount),
				paid_on: row.paid_on ?? '',
				taken: row.payroll_run_id !== null
			}))
		};
	};

	const label = (problem: LoanScheduleProblem): string =>
		ctx.t(
			problem === 'principal'
				? 'loan.principal_required'
				: problem === 'period'
					? 'loan.period_required'
					: problem === 'amount'
						? 'loan.amount_invalid'
						: problem === 'duplicate'
							? 'loan.month_overlap'
							: problem === 'total'
								? 'loan.must_equal_principal'
								: problem === 'sealed_exceeds'
									? 'loan.sealed_exceeds'
									: problem === 'no_dates'
										? 'loan.no_months'
										: 'loan.invalid_dates'
		);

	// the cap the server holds each instalment to (`capBreach`), told before the Save: the schedule shown, against the
	// stint's month as stored with this loan's own stored instalments left out
	const stint = $derived(record?.employment_id ?? liveForm?.get('employment_id'));
	const company = entryCompany(ctx, () => stint);
	const deductionCap = pageDeductionCap(ctx, () => ({
		law: company.law,
		employment: typeof stint === 'string' ? stint : undefined,
		days: shown.flatMap((row) => (row.paid_on === null ? [] : [row.paid_on]))
	}));
	const capProblem = (code: Value | undefined) => {
		if (typeof code !== 'string' || typeof stint !== 'string') return [];
		const breach = deductionCap.breach(
			shown.flatMap((row) =>
				row.paid_on === null
					? []
					: [{ employment_id: stint, on: row.paid_on, code, amount: row.amount }]
			),
			loadState.status === 'ready'
				? loadState.rows.flatMap((row) => (row.id === null ? [] : [String(row.id)]))
				: []
		);
		return breach === undefined
			? []
			: [{ field: 'quantity', message: ctx.t('errors.deduction_cap_exceeded', breach) }];
	};
	// an edited schedule, or another code (another cap: an approved housing loan's is higher), is held to it again
	const validateEdit = (values: Readonly<Record<string, Value>>) => {
		const code = values['catalog_code'] ?? record?.catalog_code;
		return loadState.status === 'ready' &&
			(loadState.draft !== null || code !== record?.catalog_code)
			? capProblem(code)
			: [];
	};

	const validateCreate = (values: Readonly<Record<string, Value>>) => {
		const terms = termsOf(values['quantity'], values['repayment_period']);
		const problems = loanScheduleProblems({
			...terms,
			repayments: shown.map((row) => ({
				id: row.key,
				amount: Number(row.amount),
				paid_on: row.paid_on ?? '',
				taken: row.payroll_run_id !== null
			}))
		});
		return [
			...problems.flatMap((problem) => {
				if (problem === 'principal')
					return values['quantity'] !== null
						? [{ field: 'quantity', message: label(problem) }]
						: [];
				if (problem === 'period')
					return values['repayment_period'] !== null
						? [{ field: 'repayment_period', message: label(problem) }]
						: [];
				return values['quantity'] !== null && values['repayment_period'] !== null
					? [{ field: 'quantity', message: label(problem) }]
					: [];
			}),
			...(problems.length === 0 ? capProblem(values['catalog_code']) : [])
		];
	};

	const updateRow = (key: string, patch: { amount?: string; paid_on?: string | null }) => {
		if (!canEditSchedule) return;
		draftState = {
			mode: 'manual',
			draft: shown.map((row) => (row.key === key ? { ...row, ...patch } : row))
		};
	};
	const removeRow = (key: string) => {
		if (!canEditSchedule) return;
		draftState = { mode: 'manual', draft: shown.filter((row) => row.key !== key) };
	};
	const addRow = (form: FormState) => {
		if (!canEditSchedule) return;
		const schedule = scheduleFor(form);
		nextLocal += 1;
		draftState = {
			mode: 'manual',
			draft: [
				...shown,
				{
					key: `new:${nextLocal}`,
					id: null,
					revision: null,
					amount: '0',
					paid_on: schedule.from !== '' ? schedule.from : `${String(clock.today).slice(0, 7)}-01`,
					payroll_run_id: null
				}
			]
		};
	};
	const applySchedule = (schedule: ReturnType<typeof scheduleFor>) => {
		let plan: ReturnType<typeof buildLoanSchedule>;
		try {
			plan = buildLoanSchedule(schedule);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : ctx.t('component.error'));
			return;
		}
		const removed = new Set(plan.remove);
		const kept = shown.filter((row) => !removed.has(row.key));
		const added: Repayment[] = plan.create.map((row) => {
			nextLocal += 1;
			return {
				key: `new:${nextLocal}`,
				id: null,
				revision: null,
				amount: moneyText(row.amount),
				paid_on: row.paid_on,
				payroll_run_id: null
			};
		});
		draftState =
			record === null ? { mode: 'auto' } : { mode: 'manual', draft: [...kept, ...added] };
	};
	const regenerate = (form: FormState) => {
		if (!canEditSchedule) return;
		const schedule = scheduleFor(form);
		asked(
			shown.length === 0
				? null
				: {
						title: ctx.t('loan.generate_title'),
						body: ctx.t('loan.generate_body'),
						confirm_label: ctx.t('loan.regenerate'),
						destructive: true
					},
			() => applySchedule(schedule)
		);
	};

	// Commit every repayment create/update/delete atomically in the loan Form's single Save.
	const repaymentActs = (): Readonly<Record<string, readonly Value[]>> => {
		if (record === null || loadState.status !== 'ready' || loadState.draft === null) return {};
		const storedRows = loadState.rows;
		const nextDraft = loadState.draft;
		const storedById = new Map(
			storedRows.flatMap((row) => (row.id === null ? [] : [[String(row.id), row] as const]))
		);
		const keptIds = new Set(nextDraft.flatMap((row) => (row.id === null ? [] : [String(row.id)])));
		const deletes: Value[] = storedRows.flatMap((row) =>
			row.id !== null && row.revision !== null && !keptIds.has(String(row.id))
				? [{ target: { id: row.id, revision: row.revision } }]
				: []
		);
		const updates: Value[] = nextDraft.flatMap((row) => {
			if (row.id === null || row.revision === null) return [];
			const before = storedById.get(String(row.id));
			if (before === undefined) return [];
			const set: Record<string, Value> = {};
			if (row.amount !== before.amount) set['amount'] = row.amount;
			if (row.paid_on !== before.paid_on) set['paid_on'] = row.paid_on;
			return Object.keys(set).length === 0
				? []
				: [{ target: { id: row.id, revision: row.revision }, set }];
		});
		const creates: Value[] = nextDraft.flatMap((row) =>
			row.id === null
				? [
						{
							employment_id: record.employment_id,
							loan_id: record.id,
							amount: row.amount,
							paid_on: row.paid_on
						}
					]
				: []
		);
		return {
			...(deletes.length === 0 ? {} : { 'loan_catalog_entry_repayment.delete': deletes }),
			...(updates.length === 0 ? {} : { 'loan_catalog_entry_repayment.update': updates }),
			...(creates.length === 0 ? {} : { 'loan_catalog_entry_repayment.create': creates })
		};
	};
</script>

{#snippet repaymentsEmpty()}
	<div class="grid grid-cols-2 gap-2 border-b px-3 py-2 text-xs font-medium text-muted-foreground">
		<span>{ctx.t('loan.repayment_amount')}</span>
		<span>{ctx.t('loan.column_date')}</span>
	</div>
	<p class="px-3 py-3 text-sm text-muted-foreground">{ctx.t('loan.no_repayments')}</p>
{/snippet}

<RecordShell
	{ctx}
	of="loan_catalog_entry"
	mode={view.mode}
	{...record === null ? { values: given } : { id: record.id }}
	on_done={(outcome) => {
		if (outcome.kind === 'committed') {
			draftState = { mode: 'auto' };
		}
	}}
>
	<Form
		{ctx}
		of="loan_catalog_entry"
		mode={record === null ? 'create' : 'update'}
		size="content"
		{...record === null
			? { values: given, validate: validateCreate }
			: { id: record.id, record, acts: repaymentActs, validate: validateEdit }}
		on_reset={() => {
			draftState = { mode: 'auto' };
		}}
	>
		{#snippet children(form)}
			{@const viewing = form.mode === 'view'}
			{@const locked = !canEditSchedule || viewing}
			{@const schedule = scheduleFor(form)}
			{@const scheduleState = loanScheduleState(schedule)}
			{@const problems =
				record === null &&
				form.get('quantity') === null &&
				form.get('repayment_period') === null &&
				shown.length === 0
					? []
					: loanScheduleProblems(schedule)}
			{#snippet amountCell({ row }: { row: Repayment })}
				<MoneyInput
					{ctx}
					scale={2}
					value={row.amount}
					readonly={locked}
					on_change={(next) => {
						if (typeof next === 'string') updateRow(row.key, { amount: next });
					}}
				/>
			{/snippet}
			{#snippet dateCell({ row }: { row: Repayment })}
				<TimeInput
					{ctx}
					of="date"
					precision="month"
					value={row.paid_on}
					readonly={locked}
					on_change={(paid_on: string | null) => updateRow(row.key, { paid_on })}
				/>
			{/snippet}
			{#snippet removeControl(row: Repayment)}
				{#if row.payroll_run_id != null}<Tooltip text={ctx.t('entry.included_in_payroll')}>
						{#snippet trigger({ props })}
							<span
								{...props}
								role="img"
								aria-label={ctx.t('entry.included_in_payroll')}
								class="inline-flex size-8 items-center justify-center rounded-sm text-muted-foreground pointer-coarse:size-11"
							>
								<Icon name="lucide:lock-keyhole" class="size-4" />
							</span>
						{/snippet}
					</Tooltip>{:else if !locked}<Button
						size="icon"
						variant="outline"
						aria-label={ctx.t('loan.remove_repayment')}
						hint={ctx.t('loan.remove_repayment')}
						onclick={() => removeRow(row.key)}
					>
						<Icon name="lucide:x" class="size-4" />
					</Button>{/if}
			{/snippet}
			<Stack gap="lg">
				<Grid minimum="compact">
					{#if record === null}<ScopedPersonField {ctx} entityId={company.id} />{/if}
					<CatalogField {ctx} of="loan_catalog" law={company.law} />
					{#each ['quantity', 'repayment_period', 'evidence_file'] as name (name)}<Field
							{ctx}
							{name}
						/>{/each}
				</Grid>
				<Stack gap="sm" data-loan-repayments>
					<Cluster
						gap="sm"
						align="center"
						justify="between"
						class="min-h-8 pointer-coarse:min-h-11"
					>
						<h3 class="font-medium">{ctx.t('loan.repayments')}</h3>
						{#if !viewing}
							<Cluster gap="xs" align="center">
								<Button
									size="icon"
									variant="outline"
									aria-label={ctx.t('loan.add_repayment')}
									hint={ctx.t('loan.add_repayment_hint')}
									disabled={!canEditSchedule}
									onclick={() => addRow(form)}
								>
									<Icon name="lucide:plus" class="size-4" />
								</Button>
								<Button
									size="icon"
									variant="outline"
									aria-label={scheduleState === 'READY'
										? ctx.t('loan.recalculate')
										: ctx.t('loan.regenerate')}
									hint={ctx.t('loan.schedule_hint')}
									disabled={!canEditSchedule || scheduleState === 'NO_TERMS'}
									onclick={() => regenerate(form)}
								>
									<Icon name="lucide:refresh-cw" class="size-4" />
								</Button>
							</Cluster>
						{/if}
					</Cluster>
					{#if loadState.status === 'error'}
						<p role="alert" class="text-sm text-destructive">{loadState.message}</p>
					{/if}
					<div class="@container">
						<div class="hidden @sm:block">
							<Surface tone="card" padding="none" radius="control" class="overflow-hidden">
								<Bound>
									<Table
										{ctx}
										of={shown}
										key="loan-repayments-matrix"
										layout="grid"
										embedded
										controlled
										row_trailing={removeControl}
										empty={repaymentsEmpty}
										columns={[
											{ field: 'amount', label: ctx.t('loan.repayment_amount'), cell: amountCell },
											{ field: 'paid_on', label: ctx.t('loan.column_date'), cell: dateCell }
										]}
									/>
								</Bound>
							</Surface>
						</div>
						<div class="@sm:hidden">
							{#if shown.length === 0}
								<Surface tone="card" padding="md" radius="control">
									{@render repaymentsEmpty()}
								</Surface>
							{:else}
								<Stack gap="sm">
									{#each shown as row, idx (row.key)}
										<Surface tone="card" padding="sm" radius="control">
											<Stack gap="sm">
												<Cluster gap="sm" align="center" justify="between">
													<span class="text-xs font-medium text-muted-foreground tabular-nums">
														#{idx + 1}
													</span>
													{@render removeControl(row)}
												</Cluster>
												<FieldControl
													id={`loan-repayment-amount-${row.key}`}
													label={ctx.t('loan.repayment_amount')}
												>
													<MoneyInput
														{ctx}
														id={`loan-repayment-amount-${row.key}`}
														scale={2}
														value={row.amount}
														readonly={locked}
														on_change={(next) => {
															if (typeof next === 'string') updateRow(row.key, { amount: next });
														}}
													/>
												</FieldControl>
												<FieldControl
													id={`loan-repayment-date-${row.key}`}
													label={ctx.t('loan.column_date')}
												>
													<TimeInput
														{ctx}
														id={`loan-repayment-date-${row.key}`}
														of="date"
														precision="month"
														value={row.paid_on}
														readonly={locked}
														on_change={(paid_on: string | null) => updateRow(row.key, { paid_on })}
													/>
												</FieldControl>
											</Stack>
										</Surface>
									{/each}
								</Stack>
							{/if}
						</div>
					</div>
					<Cluster gap="sm" align="center">
						{#each problems as problem}<span class="text-xs text-tone-warning-text">
								{label(problem)}
							</span>{/each}
					</Cluster>
				</Stack>
			</Stack>
		{/snippet}
	</Form>
</RecordShell>
