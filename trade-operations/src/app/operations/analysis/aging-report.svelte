<script lang="ts">
	// What customers owe or suppliers are owed on a day, how long past due, and the invoices and payments behind it.
	import type { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		Combobox,
		InputGroup,
		Table,
		Tabs,
		TimeInput,
		format,
		label,
		open_record,
		sum_money,
		type Col,
		type Kind
	} from '@norbital-ai/ui';
	import { Bound, Stack } from '@norbital-ai/ui/layout';
	import { earliestCutoff } from '../../../lib/history.js';
	import {
		accountKey,
		accountTotals,
		accountsRead,
		accrualsOn,
		agedAccounts,
		agedEntries,
		agingBuckets,
		lateness,
		type AgedAccount,
		type AgedEntry
	} from '../../../lib/reports/accounts.js';
	import { creditRead, overLimits } from '../../../lib/reports/credit.js';
	import AgingName from '../../../lib/ui/aging-name.svelte';
	import ListState from '../../../lib/ui/list-state.svelte';
	import ReportTotals from '../../../lib/ui/report-totals.svelte';
	import { downloadXlsx } from '../../../lib/xlsx.js';
	import ReportScope from './report-scope.svelte';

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
	const read = $derived(told ? ctx.query(accountsRead(direction, on)) : null);
	// a limit is today's: it says nothing of an earlier day
	const limits = $derived(
		direction === 'sales' && on === day.today && ctx.catalog?.credit_snapshots
			? ctx.query(creditRead)
			: null
	);
	let basis = $state<'left' | 'invoiced'>('left');
	let relation = $state<'all' | 'related' | 'third'>('all');
	let picked = $state<{ readonly key: string; readonly name: string } | null>(null);
	let view = $state<'accounts' | 'entries'>('accounts');

	const answer = $derived(read?.current?.account_entries ?? null);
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
		answer && failure === null
			? agedEntries(answer.rows, on, basis === 'invoiced').filter(
					(row) =>
						(relation === 'all' || (relation === 'related') === row.related_party) &&
						(!picked || accountKey(row) === picked.key)
				)
			: null
	);
	// the limits colour the names: the list waits for them, so no name changes once it is there
	const accounts = $derived(
		entries && (!limits || limits.current || limits.error)
			? agedAccounts(entries, overLimits(limits?.current?.credit_snapshots.rows ?? []))
			: null
	);
	const manyLedgers = $derived(new Set(entries?.map((row) => row.ledger_name)).size > 1);
	/** What one side calls something. */
	const said = (word: 'owed' | 'in_credit' | 'unapplied' | 'moved_on' | 'accounts' | 'empty') =>
		ctx.t(`reports.aging.${direction}.${word}`);
	const figures = ['owed', 'overdue', 'in_credit'] as const;
	const figureLabel = (field: (typeof figures)[number]) =>
		field === 'overdue' ? ctx.t('reports.aging.overdue') : said(field);
	const amount = (currency: string, value: string) =>
		format({ kind: 'money', currency }, value, { locale: ctx.locale, currency });
	// the whole ledger's: it is no one party's, nor of one kind of them
	const accrued = $derived(
		answer && direction === 'purchasing' && relation === 'all' && !picked
			? accrualsOn(answer.rows)
			: []
	);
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
	const about = $derived(
		[
			ctx.t(`reports.aging.${direction}.about`),
			...(basis === 'left' ? [ctx.t('reports.aging.left_help')] : []),
			...(accounts?.some((row) => row.unaged) ? [ctx.t('reports.aging.unaged_help')] : []),
			...(accrued.length > 0 ? [ctx.t('reports.aging.accrued_help')] : [])
		].join(' ')
	);

	const moneyKind: Kind = { kind: 'money', currency: 'currency', optional: true };
	const daysKind: Kind = { kind: 'int', optional: true };
	const dateKind: Kind = { kind: 'date', optional: true };
	const ledger = $derived(
		manyLedgers ? [{ field: 'ledger_name' as const, label: ctx.t('reports.aging.ledger') }] : []
	);
	/** Columns with something in them: a kind of balance nobody has takes no room. */
	const filled = <F extends string>(
		rows: readonly Readonly<Record<F, string | null>>[] | null,
		fields: readonly F[]
	) => fields.filter((field) => rows?.some((row) => row[field] !== null));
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
		...(relation === 'all' && accounts?.some((row) => row.related_party)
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
			kind: daysKind,
			align: 'end'
		},
		...filled(accounts, ['undated', 'unaged', 'credit', 'unapplied']).map(accountMoney),
		...ledger
	]);
	const entryMoney = (field: 'balance' | 'applied' | 'left' | 'credit' | 'unapplied') => ({
		field,
		kind: moneyKind,
		align: 'end' as const,
		label: field === 'unapplied' ? said(field) : ctx.t(`reports.aging.${field}`)
	});
	type ShownEntry = AgedEntry & { readonly kind_name: string };
	const shownEntries = $derived<readonly ShownEntry[]>(
		(entries ?? []).map((row) => ({ ...row, kind_name: ctx.t(`reports.aging.kind.${row.kind}`) }))
	);
	const entryColumns = $derived<readonly Col<ShownEntry>[]>([
		{ field: 'reference', label: ctx.t('reports.aging.reference'), cell: entryName },
		{ field: 'kind_name', label: ctx.t('reports.aging.kind') },
		...(picked
			? []
			: [{ field: 'party_name' as const, label: ctx.t(`reports.trade.party.${direction}`) }]),
		{ field: 'order_number', label: ctx.t('models.orders.singular') },
		{ field: 'dated_on', label: ctx.t('reports.aging.dated_on'), kind: dateKind },
		{ field: 'delivered_on', label: said('moved_on'), kind: dateKind },
		{ field: 'due_on', label: label(ctx, 'orders', 'due_on'), kind: dateKind },
		{
			field: 'days_overdue',
			label: ctx.t('reports.aging.days_overdue'),
			kind: daysKind,
			align: 'end'
		},
		{ field: 'settlement', label: ctx.t('reports.aging.settlement') },
		entryMoney('balance'),
		...(basis === 'left' ? [entryMoney('applied'), entryMoney('left')] : []),
		...filled(entries, ['credit', 'unapplied']).map(entryMoney),
		...ledger
	]);
</script>

{#snippet accountName({ row }: { row: AgedAccount })}
	<AgingName {ctx} name={row.party_name} concerns={row.concerns} />
{/snippet}
{#snippet related({ row }: { row: AgedAccount })}
	{#if row.related_party}<Badge variant="outline">{ctx.t('reports.party.related')}</Badge>{/if}
{/snippet}
{#snippet entryName({ row }: { row: ShownEntry })}
	<AgingName {ctx} name={row.reference} concerns={lateness(row.days_overdue)} />
{/snippet}
{#snippet empty()}
	<ListState {ctx} {failure} loading={!accounts} title={said('empty')} />
{/snippet}
{#snippet accountsTab()}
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
			view = 'entries';
		}}
		toolbar={{
			description: about,
			new: false,
			export: true,
			actions: accounts?.length
				? [
						{
							icon: 'lucide:file-spreadsheet',
							name: ctx.t('reports.export_all'),
							run: () => downloadXlsx(`accounts-${direction}`, on, accountColumns, accounts)
						}
					]
				: []
		}}
		{empty}
	/>
{/snippet}
{#snippet entriesTab()}
	<Table
		{ctx}
		layout="grid"
		of={shownEntries}
		key={`account_entries_${direction}`}
		columns={entryColumns}
		selection_matrix_aggregation={{
			balance: sum_money(ctx.t('reports.aging.balance')),
			left: sum_money(ctx.t('reports.aging.left')),
			credit: sum_money(ctx.t('reports.aging.credit')),
			unapplied: sum_money(said('unapplied'))
		}}
		on_open={(row) => {
			if (row.order) open_record('orders', row.order);
		}}
		toolbar={{
			title: picked?.name ?? false,
			description: about,
			new: false,
			export: true,
			actions: shownEntries.length
				? [
						{
							icon: 'lucide:file-spreadsheet',
							name: ctx.t('reports.export_all'),
							run: () =>
								downloadXlsx(`account-entries-${direction}`, on, entryColumns, shownEntries)
						}
					]
				: []
		}}
		{empty}
	/>
{/snippet}

<Stack size="fill" gap="sm">
	<ReportScope label={ctx.t('reports.scope.filters')}>
		<InputGroup label={ctx.t('component.aging_as_of')} for="aging-on">
			<TimeInput {ctx} id="aging-on" value={on} {on_change} />
		</InputGroup>
		<InputGroup label={ctx.t('reports.aging.basis')} for="aging-basis">
			<Combobox
				id="aging-basis"
				value={basis}
				options={(['left', 'invoiced'] as const).map((value) => ({
					value,
					label: ctx.t(`reports.aging.basis.${value}`)
				}))}
				on_change={(value) => {
					if (value !== null) basis = value;
				}}
			/>
		</InputGroup>
		<InputGroup label={ctx.t('reports.party.filter')} for="aging-relation">
			<Combobox
				id="aging-relation"
				value={relation}
				options={[
					{ value: 'all', label: ctx.t('reports.party.all') },
					{ value: 'related', label: ctx.t('reports.party.related') },
					{ value: 'third', label: ctx.t('reports.party.third_party') }
				]}
				on_change={(value) => {
					if (value === null) return;
					relation = value;
					picked = null;
				}}
			/>
		</InputGroup>
		{#if picked}
			<Button
				variant="outline"
				onclick={() => {
					picked = null;
					view = 'accounts';
				}}
			>
				{ctx.t(`reports.aging.${direction}.back`)}
			</Button>
		{/if}
	</ReportScope>
	<ReportTotals rows={failure === null ? totals : null} labels={figures.map(figureLabel)} />
	<Bound size="fill" min_height="18rem">
		<Tabs
			level={2}
			value={view}
			on_value_change={(next) => {
				view = next === 'entries' ? 'entries' : 'accounts';
				picked = null;
			}}
			tabs={[
				{ name: 'accounts', title: said('accounts'), body: accountsTab },
				{ name: 'entries', title: ctx.t('reports.aging.entries'), body: entriesTab }
			]}
		/>
	</Bound>
</Stack>
