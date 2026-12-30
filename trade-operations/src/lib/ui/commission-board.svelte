<script lang="ts">
	// Commission of one's own: the month as it stands, and what was paid. Of everyone: the runs that pay it and the
	// exceptions agreed to as well. One table at a time, picked and scoped on its title's line.
	import { id_of, PlainDate, type Id, type Row } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		Combobox,
		EmptyState,
		InputGroup,
		Show,
		Table,
		TimeInput,
		format,
		use_act,
		type Col,
		type Kind
	} from '@norbital-ai/ui';
	import { Bound, Inline } from '@norbital-ai/ui/layout';
	import { Schema } from 'effect';
	import { tick } from 'svelte';
	import { payTotals } from '../commission-pay.js';
	import {
		commissionReport,
		type CommissionCtx,
		type CommissionScope
	} from '../commission-report.svelte.js';
	import type { CommissionRow } from '../../service/commission/+service.js';
	import { firstOfMonth } from '../../service/period/+service.js';
	import ListState from './list-state.svelte';
	import ReportScope from './report-scope.svelte';
	import { exportAction } from '../xlsx.js';

	const VIEWS = {
		mine: ['month', 'paid'],
		everyone: ['runs', 'month', 'paid', 'exceptions']
	} as const;
	type View = (typeof VIEWS)[CommissionScope][number];

	let { ctx, of }: { ctx: CommissionCtx; of: CommissionScope } = $props();

	type RunRow = Pick<Row<'commission_runs'>, 'status'> & {
		readonly statements?: Parameters<typeof payTotals>[1];
	};
	const isRun = Schema.is(id_of('commission_runs'));
	const day = ctx.clock('day');
	const overseeCtx = $derived(ctx.for('manager', 'finance'));
	const prepareCtx = $derived(ctx.for('finance'));
	const oversees = $derived(of === 'everyone' && overseeCtx !== null);
	const prepares = $derived(prepareCtx !== null);
	const views = $derived<readonly View[]>(VIEWS[of]);
	let chosen = $state<View | null>(null);
	const view = $derived(views.find((name) => name === chosen) ?? views[0] ?? 'month');
	/** Statements of closed runs: a draft is not paid yet. */
	const paid = $derived({
		run: { is: { closings: { some: {} } } },
		...(of === 'mine' && ctx.actor?.kind === 'member' ? { owner: { eq: ctx.actor.id } } : {})
	});

	let period = $state(firstOfMonth(day.today));
	const report = commissionReport(
		ctx,
		() => (view === 'month' ? of : null),
		() => period
	);
	const money: Kind = { kind: 'money', currency: 'currency' };
	const monthly: Kind = { kind: 'date', precision: 'month' };
	const picked = (value: string | null) => (value && PlainDate.parse(value)) || null;
	const nameOf = (month: string) => format(monthly, month, { locale: ctx.locale });
	const columns = $derived<readonly Col<CommissionRow>[]>([
		...(oversees
			? [{ field: 'owner_name', label: ctx.t('reports.trade.staff.sales') } as const]
			: []),
		{
			field: 'invoices',
			card_label: ctx.t('reports.commission.invoices'),
			label: ctx.t('reports.commission.invoices'),
			kind: { kind: 'int' },
			align: 'end'
		},
		{
			field: 'amount',
			label: ctx.t('component.commission'),
			kind: money,
			align: 'end',
			cell: amountCell
		}
	]);

	const known = $derived(
		oversees && overseeCtx !== null
			? overseeCtx.query.commission_runs({
					name: 'row',
					order_by: [{ period: 'desc' }, { prepared_at: 'desc' }],
					limit: 25
				})
			: null
	);
	/** The runs of the statements listed, for the month each paid. */
	let paidIn = $state.raw<readonly Id<'commission_runs'>[]>([]);
	const paidRunsRead = $derived(
		paidIn.length > 0
			? ctx.query.commission_runs({
					name: 'row',
					where: { id: { in: paidIn } },
					limit: paidIn.length
				})
			: null
	);
	const paidRuns = $derived(
		new Map<unknown, Pick<Row<'commission_runs'>, 'kind' | 'period'>>(
			paidRunsRead?.current?.rows.map((run) => [run.id, run])
		)
	);
	/** What a run would pay next. */
	type Next =
		| { readonly state: 'unknown' }
		/** Commission was never run here: the first month is Finance's to pick. */
		| { readonly state: 'first' }
		| { readonly state: 'open' }
		| { readonly state: 'waiting' }
		| { readonly state: 'ready'; readonly month: PlainDate };
	const next = $derived.by((): Next => {
		const runs = known?.current?.rows;
		if (!runs) return { state: 'unknown' };
		// a closing that waits for approval still has its run open
		if (runs.some((run) => run.status !== 'closed' || run.$approval)) return { state: 'open' };
		const last = runs.find(({ kind }) => kind === 'monthly');
		if (!last) return { state: 'first' };
		const month = firstOfMonth(last.period, 1);
		return month < firstOfMonth(day.today) ? { state: 'ready', month } : { state: 'waiting' };
	});
	const start = use_act(ctx);
	/** The first month ever paid here; the month before this one unless picked. */
	let first = $state<PlainDate | null>(null);
	const firstMonth = $derived(first ?? firstOfMonth(day.today, -1));
	const prepare = (input: { kind?: 'monthly' | 'off_cycle'; month?: PlainDate }) => {
		if (!prepareCtx) return;
		start.run(prepareCtx.run('commission_run', input));
	};
</script>

{#snippet amountCell({ row }: { row: CommissionRow })}
	<Inline align="center" justify="end" gap="xs">
		{#if row.unresolved > 0}
			<Badge variant="warning">
				{ctx.t('reports.commission.unresolved', { count: row.unresolved })}
			</Badge>
		{/if}
		<span class="font-medium tabular-nums">
			<Show {ctx} kind={money} value={row.amount} {row} />
		</span>
	</Inline>
{/snippet}
{#snippet periodCell({ value }: { value: PlainDate | undefined })}
	{value === undefined ? '' : nameOf(value)}
{/snippet}
{#snippet payCell({ row }: { row: RunRow })}
	<span class="tabular-nums">
		{row.status === 'preparing' ? '—' : payTotals(ctx, row.statements)}
	</span>
{/snippet}
{#snippet monthCell({ value }: { value: unknown })}
	{@const run = paidRuns.get(value)}
	{#if run}
		<Inline as="span" gap="xs">
			{nameOf(run.period)}
			{#if run.kind === 'off_cycle'}
				<Badge variant="outline">{ctx.t('models.commission_runs.fields.kind.off_cycle')}</Badge>
			{/if}
		</Inline>
	{/if}
{/snippet}
{#snippet noRuns()}
	<EmptyState
		title={ctx.t('commission.no_runs')}
		hint={ctx.t(prepares ? 'commission.no_runs_hint' : 'commission.no_runs_wait')}
		icon="inbox"
	/>
{/snippet}

{#snippet viewControl()}
	<Combobox
		id="commission-view"
		aria-label={ctx.t('reports.trade.view')}
		class="w-auto"
		searchable={false}
		value={view}
		options={views.map((value) => ({ value, label: ctx.t(`commission.view.${value}`) }))}
		on_change={(name) => {
			chosen = views.find((one) => one === name) ?? null;
			// the bar moves to the next table's title line, and the reader's place with it
			void tick().then(() => document.getElementById('commission-view')?.focus());
		}}
	/>
{/snippet}
{#snippet monthControl()}
	<TimeInput
		{ctx}
		id="commission-month"
		of="date"
		precision="month"
		value={period}
		on_change={(value: string | null) => (period = firstOfMonth(picked(value) ?? day.today))}
	/>
{/snippet}
{#snippet firstMonthControl()}
	<InputGroup label={ctx.t('commission.first_month')} for="commission-first-month" class="w-auto">
		<TimeInput
			{ctx}
			id="commission-first-month"
			of="date"
			precision="month"
			value={firstMonth}
			on_change={(value: string | null) => (first = picked(value))}
		/>
	</InputGroup>
{/snippet}
{#snippet prepareControl()}
	{#if next.state === 'first'}
		<Button disabled={start.pending} onclick={() => prepare({ month: firstMonth })}>
			{ctx.t('commission.prepare', { month: nameOf(firstMonth) })}
		</Button>
	{:else if next.state === 'ready'}
		<Button disabled={start.pending} onclick={() => prepare({ kind: 'monthly' })}>
			{ctx.t('commission.prepare', { month: nameOf(next.month) })}
		</Button>
	{/if}
{/snippet}

{#snippet scope()}
	<ReportScope
		label={ctx.t('reports.scope.filters')}
		items={[
			{
				key: 'view',
				label: ctx.t('reports.trade.view'),
				active: view !== views[0],
				snippet: viewControl
			},
			...(view === 'month'
				? [
						{
							key: 'month',
							label: ctx.t('component.price_book_month'),
							active: period !== firstOfMonth(day.today),
							snippet: monthControl
						}
					]
				: []),
			...(view === 'runs' && prepares && next.state === 'first'
				? [
						{
							key: 'first_month',
							label: ctx.t('commission.first_month'),
							active: first !== null,
							snippet: firstMonthControl
						}
					]
				: []),
			...(view === 'runs' && prepares && (next.state === 'first' || next.state === 'ready')
				? [{ key: 'prepare', active: false, snippet: prepareControl }]
				: [])
		]}
	/>
{/snippet}

<Bound size="fill" min_height="18rem">
	{#if view === 'month'}
		<Table
			{ctx}
			of={report.rows ?? []}
			key={`monthly_commission_${of}`}
			{columns}
			toolbar={{
				title: ctx.t('component.commission'),
				trailing: scope,
				description: ctx.t('reports.commission.rule'),
				new: false,
				actions: exportAction(
					ctx.t('component.export_xlsx'),
					'commission',
					report.period.slice(0, 7),
					[
						...columns,
						{
							field: 'unresolved',
							label: ctx.t('reports.commission.left_out'),
							kind: { kind: 'int' }
						}
					],
					report.rows
				)
			}}
		>
			{#snippet empty()}
				<ListState
					{ctx}
					failure={report.failed ? ctx.t('errors.commission_incomplete') : null}
					loading={!report.rows}
					title={ctx.t('reports.commission.empty')}
				/>
			{/snippet}
		</Table>
	{:else if view === 'runs' && overseeCtx}
		<Table
			ctx={overseeCtx}
			of="commission_runs"
			key="commission_runs"
			order_by={[{ period: 'desc' }, { prepared_at: 'desc' }]}
			include={{ statements: { fields: ['currency', 'amount'] } }}
			columns={[
				{ field: 'period', cell: periodCell },
				{ field: 'kind', width: 160 },
				'status',
				{
					field: 'statements',
					label: ctx.t('commission.to_pay'),
					align: 'end',
					width: 200,
					cell: payCell
				},
				'number',
				'prepared_by',
				'prepared_at',
				'note'
			]}
			toolbar={{
				new: false,
				delete: false,
				trailing: scope,
				actions:
					prepares && (next.state === 'ready' || next.state === 'waiting')
						? [
								{
									name: ctx.t('commission.prepare_corrections'),
									icon: 'lucide:file-pen-line',
									run: () => prepare({ kind: 'off_cycle' })
								}
							]
						: []
			}}
			empty={noRuns}
		/>
	{:else if view === 'paid'}
		<Table
			{ctx}
			of="commission_statements"
			key={`commission_paid_${of}`}
			hidden_where={paid}
			order_by={[{ created_at: 'desc' }]}
			on_rows={(rows: readonly { readonly run?: unknown }[]) => {
				paidIn = [...new Set(rows.map(({ run }) => run).filter(isRun))];
			}}
			columns={[
				{ field: 'run', label: ctx.t('component.price_book_month'), cell: monthCell },
				...(oversees ? (['owner'] as const) : []),
				'invoices',
				'earned',
				'adjustments',
				'carried_in',
				'amount',
				'carried_out'
			]}
			toolbar={{
				title: ctx.t('commission.view.paid'),
				new: false,
				delete: false,
				trailing: scope
			}}
		/>
	{:else if overseeCtx}
		<Table
			ctx={overseeCtx}
			of="commission_overrides"
			key="commission_exceptions"
			order_by={[{ period: 'desc' }]}
			columns={['period', 'owner', 'amount', 'order', 'reason']}
			toolbar={{ trailing: scope }}
		/>
	{/if}
</Bound>
