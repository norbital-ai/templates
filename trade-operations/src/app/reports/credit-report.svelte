<script lang="ts">
	// How each customer stands today: what they owe, what is late, and how much of their Kingdee credit is used. One
	// customer's open invoices open in a sheet beside the list, which stays where it was.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Combobox,
		Sheet,
		Table,
		format,
		label,
		sum_money,
		type Col,
		type Kind
	} from '@norbital-ai/ui';
	import { Bound, Inline } from '@norbital-ai/ui/layout';
	import {
		accountTotals,
		accountsRead,
		agedAccounts,
		agedEntries,
		creditPositions,
		creditRead,
		openInvoices,
		overdueBuckets
	} from '../../service/accounts/+service.js';
	import ListState from '../../lib/ui/list-state.svelte';
	import ReportScope from '../../lib/ui/report-scope.svelte';
	import ReportTotals from '../../lib/ui/report-totals.svelte';
	import { exportAction } from '../../lib/xlsx.js';
	import AccountEntries from './account-entries.svelte';

	let { ctx }: { ctx: PageContext } = $props();
	const day = ctx.clock('day');
	const seesLimits = $derived(Boolean(ctx.catalog?.credit_snapshots));
	const limits = $derived(seesLimits ? ctx.query.credit_snapshots(creditRead) : null);
	const owing = $derived(ctx.query.account_entries(accountsRead('sales', day.today)));
	const failure = $derived(
		limits?.error || limits?.current?.next || owing.error || owing.current?.next
			? ctx.t('reports.aging.incomplete')
			: null
	);
	let view = $state<'customers' | 'invoices'>('customers');
	let filter = $state<'all' | 'exceptions'>('all');
	/** The customer opened from the list, whose open invoices its sheet shows. */
	let picked = $state<{ readonly key: string; readonly name: string } | null>(null);
	const entries = $derived(
		failure === null && owing.current ? agedEntries(owing.current.rows, day.today) : null
	);
	const rows = $derived(
		entries && (!limits || limits.current)
			? creditPositions(limits?.current?.rows ?? [], agedAccounts(entries))
					.filter(({ reasons }) => filter === 'all' || reasons.length > 0)
					.map((row) => ({
						...row,
						why: row.reasons.map((reason) => ctx.t(`reports.credit.${reason}`)).join(', ')
					}))
			: null
	);
	type Shown = NonNullable<typeof rows>[number];
	const invoices = $derived(
		entries && rows && openInvoices(entries, new Set(rows.map(({ key }) => key)))
	);
	const pickedInvoices = $derived(
		entries && picked ? openInvoices(entries, new Set([picked.key])) : null
	);
	const title = $derived(
		ctx.t('reports.scope.today', {
			report: ctx.t('reports.credit.title'),
			date: format({ kind: 'date' }, day.today, { locale: ctx.locale })
		})
	);
	const figures = $derived(
		(['owed', 'overdue', 'over_limit'] as const).filter(
			(field) => field !== 'over_limit' || seesLimits
		)
	);
	const said = (
		field:
			| 'owed'
			| 'not_due'
			| 'overdue'
			| (typeof overdueBuckets)[number]
			| 'credit_limit'
			| 'credit_used'
			| 'credit_available'
			| 'over_limit'
	) =>
		field === 'owed'
			? ctx.t('reports.aging.sales.owed')
			: field === 'over_limit'
				? ctx.t('reports.credit.over_limit')
				: field === 'credit_limit' || field === 'credit_used' || field === 'credit_available'
					? label(ctx, 'credit_snapshots', field)
					: ctx.t(`reports.aging.${field}`);
	const totalsOf = (accounts: readonly Shown[]) =>
		accountTotals(accounts, figures).map(({ currency, figures: sums }) => ({
			key: currency,
			figures: sums.map(({ field, value }) => ({
				label: said(field),
				value: format({ kind: 'money', currency }, value, { locale: ctx.locale, currency })
			}))
		}));
	const totals = $derived(rows && totalsOf(rows));
	const pickedTotals = $derived(
		rows && picked ? totalsOf(rows.filter(({ key }) => key === picked?.key)) : null
	);
	const moneyKind: Kind = { kind: 'money', currency: 'currency', optional: true };
	const money = (field: Parameters<typeof said>[0]) => ({
		field,
		label: said(field),
		kind: moneyKind,
		align: 'end' as const
	});
	const columns = $derived<readonly Col<Shown>[]>([
		{ field: 'party_name', label: ctx.t('reports.trade.party.sales') },
		{ field: 'why', label: ctx.t('reports.credit.reasons'), cell: why },
		money('owed'),
		money('overdue'),
		...overdueBuckets.map(money),
		{
			field: 'overdue_invoices',
			label: ctx.t('reports.aging.overdue_invoices'),
			kind: { kind: 'int', optional: true },
			align: 'end'
		},
		...(seesLimits
			? (['credit_limit', 'credit_used', 'credit_available', 'over_limit'] as const).map(money)
			: [])
	]);
</script>

{#snippet why({ row }: { row: Shown })}
	<Inline as="span" gap="xs">
		{#each row.reasons as reason (reason)}
			<Badge variant="outline">{ctx.t(`reports.credit.${reason}`)}</Badge>
		{/each}
	</Inline>
{/snippet}

{#snippet openTable(shown: typeof invoices, of: 'all' | 'customer')}
	<AccountEntries
		{ctx}
		direction="sales"
		on={day.today}
		key={`credit_entries_${of}`}
		entries={shown}
		{failure}
		fields={[
			'reference',
			...(of === 'customer' ? [] : (['party_name'] as const)),
			'order_number',
			'staff_name',
			'due_on',
			'days_overdue',
			'age',
			'left',
			'taken_by'
		]}
		title={of === 'all' ? title : false}
		trailing={of === 'all' ? scopeBar : undefined}
		summary={of === 'all' ? reportSummary : pickedSummary}
		description={ctx.t('reports.aging.left_help')}
		nothing={ctx.t(
			of === 'customer' ? 'reports.credit.no_open_invoice' : 'reports.credit.empty_all'
		)}
	/>
{/snippet}

{#snippet viewControl()}
	<Combobox
		id="credit-view"
		aria-label={ctx.t('reports.trade.view')}
		class="w-auto"
		searchable={false}
		value={view}
		options={(['customers', 'invoices'] as const).map((value) => ({
			value,
			label: ctx.t(`reports.credit.view.${value}`)
		}))}
		on_change={(next) => {
			if (next !== null) view = next;
		}}
	/>
{/snippet}
{#snippet filterControl()}
	<Combobox
		id="credit-filter"
		aria-label={ctx.t('reports.credit.filter')}
		class="w-auto"
		searchable={false}
		value={filter}
		options={(['all', 'exceptions'] as const).map((value) => ({
			value,
			label: ctx.t(`reports.credit.filter_${value}`)
		}))}
		on_change={(next) => {
			if (next !== null) filter = next;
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
				active: view !== 'customers',
				snippet: viewControl
			},
			{
				key: 'filter',
				label: ctx.t('reports.credit.filter'),
				active: filter !== 'all',
				snippet: filterControl
			}
		]}
	/>
{/snippet}
{#snippet reportSummary()}
	<ReportTotals rows={failure === null ? totals : null} labels={figures.map(said)} />
{/snippet}
{#snippet pickedSummary()}
	<ReportTotals rows={failure === null ? pickedTotals : null} labels={figures.map(said)} />
{/snippet}

<Bound size="fill" min_height="18rem">
	{#if view === 'invoices'}
		{@render openTable(invoices, 'all')}
	{:else}
		<Table
			{ctx}
			layout="grid"
			of={rows ?? []}
			key="credit_report"
			{columns}
			selection_matrix_aggregation={{
				owed: sum_money(said('owed')),
				overdue: sum_money(said('overdue')),
				'1_30': sum_money(said('1_30')),
				'31_60': sum_money(said('31_60')),
				'61_90': sum_money(said('61_90')),
				over_90: sum_money(said('over_90')),
				over_limit: sum_money(said('over_limit'))
			}}
			on_open={(row) => {
				picked = { key: row.key, name: `${row.party_name} · ${row.currency}` };
			}}
			toolbar={{
				title,
				trailing: scopeBar,
				description: ctx.t('reports.credit.scope_all'),
				new: false,
				export: true,
				actions: exportAction(
					ctx.t('reports.export_all'),
					'credit-report',
					day.today,
					columns,
					rows
				)
			}}
			summary={reportSummary}
		>
			{#snippet empty()}
				<ListState {ctx} {failure} loading={!rows} title={ctx.t('reports.credit.empty_all')} />
			{/snippet}
		</Table>
	{/if}
</Bound>
<Sheet
	open={picked !== null}
	on_open_change={(next) => {
		if (!next) picked = null;
	}}
	title={picked?.name ?? ''}
	memory="trade-credit-customer"
>
	<Bound size="fill" min_height="18rem">
		{@render openTable(pickedInvoices, 'customer')}
	</Bound>
</Sheet>
