<script lang="ts">
	// What customers owe or suppliers are owed on a day, how long past due, and the invoices and payments behind it.
	// Default toggles OFF = exact Kingdee posted AR/AP. Opt-in toggles merge unaudited Kingdee entries and/or
	// unaudited / unlinked orders using `(ordered - invoiced) / ordered * line_total` with zero double-counting.
	import type { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Checkbox,
		Combobox,
		InputGroup,
		Label,
		Sheet,
		Table,
		TimeInput,
		format,
		sum_money,
		type Col,
		type Kind
	} from '@norbital-ai/ui';
	import { Bound, Inline } from '@norbital-ai/ui/layout';
	import { earliestCutoff } from '../../service/period/+service.js';
	import {
		accountKey,
		accountTotals,
		accountsRead,
		accrualsOn,
		agedAccounts,
		agedEntries,
		agingBuckets,
		buildUnbilledOrderEntries,
		creditRead,
		mergeAgingEntries,
		overLimits,
		parseSettlementRules,
		unbilledInvoicesRead,
		unbilledOrdersRead,
		type AgedAccount,
		type SettlementTermRule
	} from '../../service/accounts/+service.js';
	import { ledgersRead } from '../../integration/kingdee/ledger.js';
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
		ctx: PageContext<'manager' | 'finance'>;
		direction: 'sales' | 'purchasing';
		on: PlainDate;
		on_change: (on: string | null) => void;
	} = $props();
	const day = ctx.clock('day');
	const told = $derived(on >= earliestCutoff && on <= day.today);
	let basis = $state<'left' | 'invoiced'>('left');
	let includeUnaudited = $state(false);
	let includeOrders = $state(false);
	let picked = $state<{ readonly key: string; readonly name: string } | null>(null);

	const read = $derived(told ? ctx.query.account_entries(accountsRead(direction, on)) : null);
	// a limit is today's: it says nothing of an earlier day
	const limits = $derived(
		direction === 'sales' && on === day.today ? ctx.query.credit_snapshots(creditRead) : null
	);
	// Lazily fetch unaudited/unlinked order lines, invoices, and ledger settlement terms ONLY when toggled ON.
	const orderLinesRead = $derived(
		told && includeOrders ? ctx.query.order_lines(unbilledOrdersRead(direction)) : null
	);
	const orderInvoicesRead = $derived(
		told && includeOrders ? ctx.query.transactions(unbilledInvoicesRead(direction)) : null
	);
	const ledgersQuery = $derived(
		told && includeOrders ? ctx.query.sys_integration(ledgersRead) : null
	);

	const answer = $derived(read?.current ?? null);
	const failure = $derived(
		on > day.today
			? ctx.t('errors.report_future')
			: on < earliestCutoff
				? ctx.t('reports.aging.early_cutoff')
				: read?.error || answer?.next || orderLinesRead?.error || orderInvoicesRead?.error
					? ctx.t('reports.aging.incomplete')
					: null
	);
	const settlementRulesByLedger = $derived.by(() => {
		const map = new Map<string, Readonly<Record<string, SettlementTermRule>>>();
		for (const ledger of ledgersQuery?.current?.rows ?? []) {
			const cfg = ledger.configuration;
			const raw =
				typeof cfg === 'object' && cfg !== null ? Reflect.get(cfg, 'settlementRules') : undefined;
			map.set(ledger.id, parseSettlementRules(raw));
		}
		return map;
	});
	const postedEntries = $derived(
		answer && failure === null
			? agedEntries(answer.rows, on, basis === 'invoiced', { includeUnaudited })
			: null
	);
	const ordersReady = $derived(
		!includeOrders ||
			Boolean(orderLinesRead?.current && orderInvoicesRead?.current && ledgersQuery?.current)
	);
	const orderEntries = $derived(
		includeOrders && ordersReady && failure === null
			? buildUnbilledOrderEntries({
					direction,
					lines: orderLinesRead?.current?.rows ?? [],
					invoices: orderInvoicesRead?.current?.rows ?? [],
					settlementRulesByLedger,
					on,
					includeUnauditedInvoices: includeUnaudited
				})
			: []
	);
	const entries = $derived(
		postedEntries && ordersReady ? mergeAgingEntries(postedEntries, orderEntries) : null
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
</script>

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
{#snippet entriesTable(rows: typeof entries)}
	<AccountEntries
		{ctx}
		{direction}
		{on}
		key={`account_entries_${direction}_account`}
		entries={rows}
		{failure}
		fields={[
			'reference',
			'kind_name',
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
		title={false}
		summary={pickedSummary}
		description={about}
		nothing={said('empty')}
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
{#snippet unauditedControl()}
	<Inline align="center" gap="xs" class="px-1">
		<Checkbox
			id={`aging-unaudited-${direction}`}
			checked={includeUnaudited}
			on_checked_change={(checked) => (includeUnaudited = checked === true)}
		/>
		<Label for={`aging-unaudited-${direction}`} class="cursor-pointer whitespace-nowrap text-xs">
			{ctx.t('reports.aging.include_unaudited')}
		</Label>
	</Inline>
{/snippet}
{#snippet ordersControl()}
	<Inline align="center" gap="xs" class="px-1">
		<Checkbox
			id={`aging-orders-${direction}`}
			checked={includeOrders}
			on_checked_change={(checked) => (includeOrders = checked === true)}
		/>
		<Label for={`aging-orders-${direction}`} class="cursor-pointer whitespace-nowrap text-xs">
			{ctx.t(`reports.aging.include_orders.${direction}`)}
		</Label>
	</Inline>
{/snippet}

{#snippet scopeBar()}
	<ReportScope
		label={ctx.t('reports.scope.filters')}
		items={[
			{
				key: 'as_of',
				label: ctx.t('component.aging_as_of'),
				active: on !== day.today,
				snippet: asOfControl
			},
			{
				key: 'basis',
				label: ctx.t('reports.aging.basis'),
				active: basis !== 'left',
				snippet: basisControl
			},
			{
				key: 'unaudited',
				label: ctx.t('reports.aging.include_unaudited'),
				active: includeUnaudited,
				snippet: unauditedControl
			},
			{
				key: 'orders',
				label: ctx.t(`reports.aging.include_orders.${direction}`),
				active: includeOrders,
				snippet: ordersControl
			}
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
	{@render accountsTable()}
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
		{@render entriesTable(pickedEntries)}
	</Bound>
</Sheet>
