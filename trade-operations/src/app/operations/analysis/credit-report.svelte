<script lang="ts">
	// How each customer stands today: what they owe, what is late, and how much of their Kingdee credit is used.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Combobox,
		Table,
		format,
		label,
		sum_money,
		type Col,
		type Kind
	} from '@norbital-ai/ui';
	import { Bound, Inline, Stack } from '@norbital-ai/ui/layout';
	import {
		accountTotals,
		accountsRead,
		agedAccounts,
		agedEntries
	} from '../../../lib/reports/accounts.js';
	import { creditPositions, creditRead } from '../../../lib/reports/credit.js';
	import ListState from '../../../lib/ui/list-state.svelte';
	import ReportTotals from '../../../lib/ui/report-totals.svelte';
	import { downloadXlsx } from '../../../lib/xlsx.js';

	let { ctx }: { ctx: PageContext } = $props();
	const day = ctx.clock('day');
	const seesLimits = $derived(Boolean(ctx.catalog?.credit_snapshots));
	const limits = $derived(seesLimits ? ctx.query(creditRead) : null);
	const owing = $derived(ctx.query(accountsRead('sales', day.today)));
	const failure = $derived(
		limits?.error ||
			limits?.current?.credit_snapshots.next ||
			owing.error ||
			owing.current?.account_entries.next
			? ctx.t('reports.aging.incomplete')
			: null
	);
	let filter = $state<'all' | 'exceptions'>('all');
	const rows = $derived(
		failure === null && owing.current && (!limits || limits.current)
			? creditPositions(
					limits?.current?.credit_snapshots.rows ?? [],
					agedAccounts(agedEntries(owing.current.account_entries.rows, day.today))
				)
					.filter(({ reasons }) => filter === 'all' || reasons.length > 0)
					.map((row) => ({
						...row,
						why: row.reasons.map((reason) => ctx.t(`reports.credit.${reason}`)).join(', ')
					}))
			: null
	);
	type Shown = NonNullable<typeof rows>[number];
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
			| 'credit_limit'
			| 'credit_used'
			| 'credit_available'
			| 'over_limit'
	) =>
		field === 'owed'
			? ctx.t('reports.aging.sales.owed')
			: field === 'not_due' || field === 'overdue'
				? ctx.t(`reports.aging.${field}`)
				: field === 'over_limit'
					? ctx.t('reports.credit.over_limit')
					: label(ctx, 'credit_snapshots', field);
	const totals = $derived(
		rows &&
			accountTotals(rows, figures).map(({ currency, figures: sums }) => ({
				key: currency,
				figures: sums.map(({ field, value }) => ({
					label: said(field),
					value: format({ kind: 'money', currency }, value, { locale: ctx.locale, currency })
				}))
			}))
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
		{
			field: 'oldest_overdue',
			label: ctx.t('reports.aging.oldest_overdue'),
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
{#snippet filterControl()}
	<Combobox
		id="credit-report-filter"
		value={filter}
		options={(['all', 'exceptions'] as const).map((value) => ({
			value,
			label: ctx.t(`reports.credit.filter_${value}`)
		}))}
		on_change={(value) => {
			if (value !== null) filter = value;
		}}
	/>
{/snippet}

<Stack size="fill" gap="sm">
	<ReportTotals rows={failure === null ? totals : null} labels={figures.map(said)} />
	<Bound size="fill" min_height="18rem">
		<Table
			{ctx}
			layout="grid"
			of={rows ?? []}
			key="credit_report"
			{columns}
			selection_matrix_aggregation={{
				owed: sum_money(said('owed')),
				overdue: sum_money(said('overdue')),
				over_limit: sum_money(said('over_limit'))
			}}
			toolbar={{
				title: ctx.t('reports.scope.today', {
					date: format({ kind: 'date' }, day.today, { locale: ctx.locale })
				}),
				description: ctx.t('reports.credit.scope_all'),
				trailing: filterControl,
				new: false,
				export: true,
				actions: rows?.length
					? [
							{
								icon: 'lucide:file-spreadsheet',
								name: ctx.t('reports.export_all'),
								run: () => downloadXlsx('credit-report', day.today, columns, rows ?? [])
							}
						]
					: []
			}}
		>
			{#snippet empty()}
				<ListState {ctx} {failure} loading={!rows} title={ctx.t('reports.credit.empty_all')} />
			{/snippet}
		</Table>
	</Bound>
</Stack>
