<script lang="ts">
	// What customers owe or suppliers are owed on a day, how long past due, and the invoices and payments behind it. One
	// account's own open in a sheet beside the list, which stays where it was.
	import type { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Combobox,
		InputGroup,
		Sheet,
		Table,
		TimeInput,
		format,
		open_record,
		sum_money,
		type Col,
		type Kind
	} from '@norbital-ai/ui';
	import { Bound } from '@norbital-ai/ui/layout';
	import { earliestCutoff } from '../../service/period/+service.js';
	import {
		accountKey,
		accountTotals,
		accountsRead,
		accrualsOn,
		agedAccounts,
		agedEntries,
		agingBuckets,
		creditRead,
		overLimits,
		type AgedAccount
	} from '../../service/accounts/+service.js';
	import {
		buildPlannedPayables,
		plannedPayablesInvoicesRead,
		plannedPayablesLinesRead,
		type PlannedPayableRow,
		type PlannedPayablesBucket
	} from '../../service/planned_payables/+service.js';
	import { displayUnit, qtyToDisplay } from '../../service/quantities/+service.js';
	import AgingName from '../../lib/ui/aging-name.svelte';
	import ListState from '../../lib/ui/list-state.svelte';
	import ReportScope from '../../lib/ui/report-scope.svelte';
	import ReportTotals from '../../lib/ui/report-totals.svelte';
	import { exportAction } from '../../lib/xlsx.js';
	import AccountEntries from './account-entries.svelte';

	let {
		ctx,
		direction,
		on,
		on_change
	}: {
		ctx: PageContext;
		direction: 'sales' | 'purchasing';
		on: PlainDate;
		on_change: (on: string | null) => void;
	} = $props();
	const day = ctx.clock('day');
	const told = $derived(on >= earliestCutoff && on <= day.today);
	let basis = $state<'left' | 'invoiced'>('left');
	let picked = $state<{ readonly key: string; readonly name: string } | null>(null);
	let view = $state<'accounts' | 'entries' | 'planned'>('accounts');
	const isPlanned = $derived(direction === 'purchasing' && view === 'planned');

	const read = $derived(
		told && !isPlanned ? ctx.query.account_entries(accountsRead(direction, on)) : null
	);
	// a limit is today's: it says nothing of an earlier day
	const limits = $derived(
		direction === 'sales' && on === day.today && ctx.catalog?.credit_snapshots
			? ctx.query.credit_snapshots(creditRead)
			: null
	);
	const plannedLinesRead = $derived(
		isPlanned && ctx.catalog?.order_lines ? ctx.query.order_lines(plannedPayablesLinesRead) : null
	);
	const plannedInvoicesRead = $derived(
		isPlanned && ctx.catalog?.transactions
			? ctx.query.transactions(plannedPayablesInvoicesRead)
			: null
	);
	const plannedResult = $derived(
		isPlanned && plannedLinesRead?.current && (!plannedInvoicesRead || plannedInvoicesRead.current)
			? buildPlannedPayables({
					lines: plannedLinesRead.current.rows,
					invoices: plannedInvoicesRead?.current?.rows ?? [],
					asOf: on
				})
			: null
	);
	const plannedFailure = $derived(
		isPlanned ? ((plannedLinesRead?.error ?? plannedInvoicesRead?.error)?.message ?? null) : null
	);

	const answer = $derived(read?.current ?? null);
	const failure = $derived(
		on > day.today
			? ctx.t('errors.report_future')
			: on < earliestCutoff
				? ctx.t('reports.aging.early_cutoff')
				: read?.error || answer?.next
					? ctx.t('reports.aging.incomplete')
					: null
	);
	const entries = $derived(
		answer && failure === null ? agedEntries(answer.rows, on, basis === 'invoiced') : null
	);
	/** The one account opened from the list: its invoices and payments, and its own figures. */
	const pickedEntries = $derived(
		picked && entries ? entries.filter((row) => accountKey(row) === picked?.key) : null
	);
	// the limits colour the names: the list waits for them, so no name changes once it is there
	const accounts = $derived(
		entries && (!limits || limits.current || limits.error)
			? agedAccounts(entries, overLimits(limits?.current?.rows ?? []))
			: null
	);
	const manyLedgers = $derived(new Set(entries?.map((row) => row.ledger_name)).size > 1);
	/** What one side calls something. */
	const said = (word: 'owed' | 'in_credit' | 'unapplied' | 'accounts' | 'empty') =>
		ctx.t(`reports.aging.${direction}.${word}`);
	const figures = ['owed', 'overdue', 'in_credit'] as const;
	const figureLabel = (field: (typeof figures)[number]) =>
		field === 'overdue' ? ctx.t('reports.aging.overdue') : said(field);
	const amount = (currency: string, value: string) =>
		format({ kind: 'money', currency }, value, { locale: ctx.locale, currency });
	// the whole ledger's: it is no one party's, nor of one kind of them
	const accrued = $derived(answer && direction === 'purchasing' ? accrualsOn(answer.rows) : []);
	const totals = $derived(
		accounts &&
			accountTotals(accounts, figures).map(({ currency, figures: sums }) => ({
				key: currency,
				figures: [
					...sums.map(({ field, value }) => ({
						label: figureLabel(field),
						value: amount(currency, value)
					})),
					...accrued.flatMap((one) =>
						one.currency === currency
							? [
									{
										label: ctx.t('reports.aging.accrued', { month: one.month }),
										value: amount(currency, one.amount)
									}
								]
							: []
					)
				]
			}))
	);
	const pickedTotals = $derived(
		accounts && picked
			? accountTotals(
					accounts.filter((row) => row.key === picked?.key),
					figures
				).map(({ currency, figures: sums }) => ({
					key: currency,
					figures: sums.map(({ field, value }) => ({
						label: figureLabel(field),
						value: amount(currency, value)
					}))
				}))
			: null
	);
	const about = $derived(
		[
			ctx.t(`reports.aging.${direction}.about`),
			...(basis === 'left' ? [ctx.t('reports.aging.left_help')] : []),
			...(accounts?.some((row) => row.unaged) ? [ctx.t('reports.aging.unaged_help')] : []),
			...(accrued.length > 0 ? [ctx.t('reports.aging.accrued_help')] : [])
		].join('\n\n')
	);

	const moneyKind: Kind = { kind: 'money', currency: 'currency', optional: true };
	const accountMoney = (
		field: 'owed' | 'in_credit' | 'credit' | 'unapplied' | 'unaged' | (typeof agingBuckets)[number]
	) => ({
		field,
		kind: moneyKind,
		align: 'end' as const,
		label:
			field === 'owed' || field === 'in_credit' || field === 'unapplied'
				? said(field)
				: ctx.t(`reports.aging.${field}`)
	});
	const accountColumns = $derived<readonly Col<AgedAccount>[]>([
		{ field: 'party_name', label: ctx.t(`reports.trade.party.${direction}`), cell: accountName },
		...(accounts?.some((row) => row.related_party)
			? [
					{
						field: 'related_party' as const,
						label: ctx.t('reports.party.relation'),
						cell: related
					}
				]
			: []),
		accountMoney('owed'),
		accountMoney('in_credit'),
		...(['not_due', '1_30', '31_60', '61_90', 'over_90'] as const).map(accountMoney),
		{
			field: 'oldest_overdue',
			label: ctx.t('reports.aging.oldest_overdue'),
			kind: { kind: 'int', optional: true },
			align: 'end'
		},
		// a kind of balance nobody has takes no room
		...(['undated', 'unaged', 'credit', 'unapplied'] as const)
			.filter((field) => accounts?.some((row) => row[field] !== null))
			.map(accountMoney),
		...(manyLedgers
			? [{ field: 'ledger_name' as const, label: ctx.t('reports.aging.ledger') }]
			: [])
	]);
	const plannedSummaryRows = $derived(
		plannedResult?.totals.map((t) => ({
			key: t.currency,
			figures: [
				{ label: ctx.t('reports.aging.planned.total'), value: amount(t.currency, t.total) },
				{ label: ctx.t('reports.aging.overdue'), value: amount(t.currency, t.overdue) },
				{ label: ctx.t('reports.aging.planned.due_7d'), value: amount(t.currency, t.due_7d) },
				{ label: ctx.t('reports.aging.planned.due_30d'), value: amount(t.currency, t.due_30d) },
				{ label: ctx.t('reports.aging.planned.due_60d'), value: amount(t.currency, t.due_60d) },
				{ label: ctx.t('reports.aging.planned.over_60d'), value: amount(t.currency, t.over_60d) },
				{ label: ctx.t('reports.aging.planned.undated'), value: amount(t.currency, t.undated) }
			]
		})) ?? null
	);
	const plannedBucketLabel = (bucket: PlannedPayablesBucket) =>
		bucket === 'overdue'
			? ctx.t('reports.aging.overdue')
			: ctx.t(`reports.aging.planned.${bucket}`);
	const plannedBucketVariant = (
		bucket: PlannedPayablesBucket
	): 'destructive' | 'warning' | 'info' | 'outline' =>
		bucket === 'overdue'
			? 'destructive'
			: bucket === 'due_7d'
				? 'warning'
				: bucket === 'due_30d'
					? 'info'
					: 'outline';
	const plannedColumns = $derived<readonly Col<PlannedPayableRow>[]>([
		{ field: 'party_name', label: ctx.t('reports.trade.party.purchasing') },
		{ field: 'order_number', label: ctx.t('models.orders.fields.number') },
		{ field: 'product_name', label: ctx.t('models.order_lines.fields.product') },
		{
			field: 'unbilled_qty',
			label: ctx.t('reports.aging.planned.unbilled_qty'),
			align: 'end',
			cell: plannedQtyCell
		},
		{
			field: 'estimated_payment_date',
			label: ctx.t('reports.aging.planned.payment_date'),
			kind: { kind: 'date', optional: true }
		},
		{
			field: 'bucket',
			label: ctx.t('reports.aging.planned.bucket'),
			cell: plannedBucketCell
		},
		{
			field: 'days_until_due',
			label: ctx.t('reports.aging.planned.days_until'),
			kind: { kind: 'int', optional: true },
			align: 'end'
		},
		{
			field: 'unbilled_amount',
			label: ctx.t('reports.aging.planned.unbilled_amount'),
			kind: moneyKind,
			align: 'end'
		},
		{
			field: 'delivery_date',
			label: ctx.t('reports.aging.planned.delivery_date'),
			kind: { kind: 'date', optional: true }
		},
		{ field: 'payment_terms', label: ctx.t('reports.aging.settlement') },
		{ field: 'owner_name', label: ctx.t('models.orders.fields.owner') }
	]);
</script>

{#snippet plannedQtyCell({ row }: { row: PlannedPayableRow })}
	{@const unbilled = qtyToDisplay(row.unbilled_qty, row.unit) ?? row.unbilled_qty}
	{@const ordered = qtyToDisplay(row.ordered_qty, row.unit) ?? row.ordered_qty}
	{@const u = displayUnit(row.unit, ctx.locale) || row.unit}
	<span class="tabular-nums">{unbilled} / {ordered} {u}</span>
{/snippet}
{#snippet plannedBucketCell({ row }: { row: PlannedPayableRow })}
	<Badge variant={plannedBucketVariant(row.bucket)}>{plannedBucketLabel(row.bucket)}</Badge>
{/snippet}
{#snippet plannedTable()}
	<Table
		{ctx}
		layout="grid"
		of={plannedResult?.rows ?? []}
		key="planned_payables_purchasing"
		columns={plannedColumns}
		selection_matrix_aggregation={{
			unbilled_amount: sum_money(ctx.t('reports.aging.planned.unbilled_amount'))
		}}
		on_open={(row) => open_record('orders', row.order_id)}
		toolbar={{
			title: ctx.t('reports.aging.planned.title'),
			trailing: scopeBar,
			description: ctx.t('reports.aging.planned.about'),
			new: false,
			export: true,
			actions: exportAction(
				ctx.t('reports.export_all'),
				'planned-po-payments',
				on,
				plannedColumns,
				plannedResult?.rows ?? null
			)
		}}
		summary={plannedSummary}
	>
		{#snippet empty()}
			<ListState
				{ctx}
				failure={plannedFailure}
				loading={!plannedResult}
				title={ctx.t('reports.aging.planned.empty')}
			/>
		{/snippet}
	</Table>
{/snippet}
{#snippet plannedSummary()}
	<ReportTotals
		rows={plannedFailure === null ? plannedSummaryRows : null}
		labels={[
			ctx.t('reports.aging.planned.total'),
			ctx.t('reports.aging.overdue'),
			ctx.t('reports.aging.planned.due_7d'),
			ctx.t('reports.aging.planned.due_30d'),
			ctx.t('reports.aging.planned.due_60d'),
			ctx.t('reports.aging.planned.over_60d'),
			ctx.t('reports.aging.planned.undated')
		]}
	/>
{/snippet}

{#snippet accountName({ row }: { row: AgedAccount })}
	<AgingName {ctx} name={row.party_name} concerns={row.concerns} />
{/snippet}
{#snippet related({ row }: { row: AgedAccount })}
	{#if row.related_party}<Badge variant="outline">{ctx.t('reports.party.related')}</Badge>{/if}
{/snippet}
{#snippet accountsTable()}
	<Table
		{ctx}
		layout="grid"
		of={accounts ?? []}
		key={`accounts_${direction}`}
		columns={accountColumns}
		selection_matrix_aggregation={{
			owed: sum_money(said('owed')),
			in_credit: sum_money(said('in_credit')),
			not_due: sum_money(ctx.t('reports.aging.not_due')),
			'1_30': sum_money(ctx.t('reports.aging.1_30')),
			'31_60': sum_money(ctx.t('reports.aging.31_60')),
			'61_90': sum_money(ctx.t('reports.aging.61_90')),
			over_90: sum_money(ctx.t('reports.aging.over_90'))
		}}
		on_open={(row) => {
			picked = {
				key: row.key,
				name: [row.party_name, ...(manyLedgers ? [row.ledger_name] : []), row.currency].join(' · ')
			};
		}}
		toolbar={{
			title: ctx.t(direction === 'sales' ? 'component.ar_aging' : 'component.ap_aging'),
			trailing: scopeBar,
			description: about,
			new: false,
			export: true,
			actions: exportAction(
				ctx.t('reports.export_all'),
				`accounts-${direction}`,
				on,
				accountColumns,
				accounts
			)
		}}
		summary={reportSummary}
	>
		{#snippet empty()}
			<ListState {ctx} {failure} loading={!accounts} title={said('empty')} />
		{/snippet}
	</Table>
{/snippet}
{#snippet entriesTable(rows: typeof entries, of: 'all' | 'account')}
	<AccountEntries
		{ctx}
		{direction}
		{on}
		key={`account_entries_${direction}_${of}`}
		entries={rows}
		{failure}
		fields={[
			'reference',
			'kind_name',
			...(of === 'account' ? [] : (['party_name'] as const)),
			'order_number',
			'staff_name',
			'dated_on',
			'delivered_on',
			'due_on',
			'days_overdue',
			'settlement',
			'balance',
			...(basis === 'left' ? (['applied', 'left'] as const) : []),
			'credit',
			'unapplied'
		]}
		title={of === 'all'
			? ctx.t(direction === 'sales' ? 'component.ar_aging' : 'component.ap_aging')
			: false}
		trailing={of === 'all' ? scopeBar : undefined}
		summary={of === 'all' ? reportSummary : pickedSummary}
		description={about}
		nothing={said('empty')}
	/>
{/snippet}

{#snippet viewControl()}
	<Combobox
		id="aging-view"
		aria-label={ctx.t('reports.trade.view')}
		class="w-auto"
		searchable={false}
		value={view}
		options={direction === 'purchasing'
			? ([
					{ value: 'accounts', label: said('accounts') },
					{ value: 'entries', label: ctx.t('reports.aging.entries') },
					{ value: 'planned', label: ctx.t('reports.aging.planned.view') }
				] as const)
			: ([
					{ value: 'accounts', label: said('accounts') },
					{ value: 'entries', label: ctx.t('reports.aging.entries') }
				] as const)}
		on_change={(next) => {
			if (next !== null) view = next;
		}}
	/>
{/snippet}
{#snippet asOfControl()}
	<InputGroup label={ctx.t('component.aging_as_of')} for="aging-on" class="w-auto">
		<TimeInput {ctx} id="aging-on" value={on} {on_change} />
	</InputGroup>
{/snippet}
{#snippet basisControl()}
	<Combobox
		id="aging-basis"
		aria-label={ctx.t('reports.aging.basis')}
		class="w-auto"
		searchable={false}
		value={basis}
		options={(['left', 'invoiced'] as const).map((value) => ({
			value,
			label: ctx.t(`reports.aging.basis.${value}`)
		}))}
		on_change={(value) => {
			if (value !== null) basis = value;
		}}
	/>
{/snippet}

{#snippet scopeBar()}
	<ReportScope
		label={ctx.t('reports.scope.filters')}
		items={[
			{
				key: 'view',
				label: ctx.t('reports.trade.view'),
				active: view !== 'accounts',
				snippet: viewControl
			},
			{
				key: 'as_of',
				label: ctx.t('component.aging_as_of'),
				active: on !== day.today,
				snippet: asOfControl
			},
			...(!isPlanned
				? [
						{
							key: 'basis',
							label: ctx.t('reports.aging.basis'),
							active: basis !== 'left',
							snippet: basisControl
						}
					]
				: [])
		]}
	/>
{/snippet}
{#snippet reportSummary()}
	<ReportTotals rows={failure === null ? totals : null} labels={figures.map(figureLabel)} />
{/snippet}
{#snippet pickedSummary()}
	<ReportTotals rows={failure === null ? pickedTotals : null} labels={figures.map(figureLabel)} />
{/snippet}

<Bound size="fill" min_height="18rem">
	{#if isPlanned}
		{@render plannedTable()}
	{:else if view === 'accounts'}
		{@render accountsTable()}
	{:else}
		{@render entriesTable(entries, 'all')}
	{/if}
</Bound>
<Sheet
	open={picked !== null}
	on_open_change={(next) => {
		if (!next) picked = null;
	}}
	title={picked?.name ?? ''}
	memory={`trade-aging-${direction}`}
>
	<Bound size="fill" min_height="18rem">
		{@render entriesTable(pickedEntries, 'account')}
	</Bound>
</Sheet>
