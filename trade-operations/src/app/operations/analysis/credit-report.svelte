<script lang="ts">
	// Credit report: who still owes money and how they stand against their Kingdee credit limit — open receivables,
	// credit used/available, over-limit, overdue invoices, and credit hold status.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		Combobox,
		EmptyState,
		Show,
		Table,
		TableSkeleton,
		Tabs,
		label,
		open_record,
		sum_money,
		type Col,
		type Kind
	} from '@norbital-ai/ui';
	import { Cluster, Cover, Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import { observe_once } from '@norbital-ai/ui/effect';
	import {
		creditPositionTotals,
		creditPositions,
		creditRead,
		estimateAging,
		readAgingAt
	} from '../../../lib/reports.js';
	import { downloadXlsx } from '../../../lib/xlsx.js';

	let { ctx }: { ctx: PageContext } = $props();
	const day = ctx.clock('day');
	const hasSnapshots = $derived(Boolean(ctx.catalog?.credit_snapshots));
	const credit = $derived(hasSnapshots ? ctx.query(creditRead) : null);
	const ages = $derived(
		Boolean(
			ctx.catalog?.source_receivables || (ctx.catalog?.transactions && ctx.catalog?.source_payments)
		)
	);
	const aging = observe_once(() =>
		ages
			? readAgingAt(ctx, day.today, Boolean(ctx.catalog?.source_receivables), {
					transactions: Boolean(ctx.catalog?.transactions),
					integrations: Boolean(ctx.catalog?.sys_integration),
					parties: Boolean(ctx.catalog?.parties)
				})
			: null
	);
	const agingRows = $derived(
		aging.current?.rows
			? aging.current.heads.length
				? estimateAging(aging.current.rows)
				: aging.current.rows
			: []
	);
	const error = $derived(credit?.error ?? aging.error);
	const positions = $derived(
		(!hasSnapshots || credit?.current) && (!ages || aging.current)
			? creditPositions(
					credit?.current?.credit_snapshots.rows ?? [],
					agingRows,
					day.today,
					aging.current?.relatedKeys
				)
			: null
	);
	let filter = $state<'all' | 'exceptions'>('all');
	const allCustomers = $derived(
		positions?.customers.map((row) => ({
			...row,
			party_relation: ctx.t(
				row.related_party ? 'reports.party.related' : 'reports.party.third_party'
			),
			reasons: row.reasons.map((reason) => ctx.t(`reports.credit.${reason}`))
		})) ?? null
	);
	const rows = $derived(
		allCustomers
			? filter === 'exceptions'
				? allCustomers.filter((row) => row.is_exception)
				: allCustomers
			: null
	);
	type CreditView =
		| { readonly tab: 'customers' }
		| {
				readonly tab: 'invoices';
				readonly customer: { readonly keys: readonly string[]; readonly name: string } | null;
		  };
	let creditView = $state<CreditView>({ tab: 'customers' });
	const selectedCustomer = $derived(creditView.tab === 'invoices' ? creditView.customer : null);
	const invoices = $derived(
		positions?.invoices.filter((row) => {
			if (selectedCustomer) return selectedCustomer.keys.includes(row.customer);
			return filter === 'exceptions' ? row.days_overdue > 0 : true;
		}) ?? []
	);
	const totals = $derived(creditPositionTotals(rows ?? []));
	const moneyKind: Kind = { kind: 'money', currency: 'currency', optional: true };
	const daysKind: Kind = { kind: 'int', optional: true };
</script>

{#snippet relationBadge({ value }: { value: unknown })}<Badge variant="outline">
		{String(value ?? '—')}
	</Badge>{/snippet}

{#snippet reasons({ row }: { row: NonNullable<typeof rows>[number] })}
	<Inline as="span" gap="xs">
		{#if row.reasons.length > 0}
			{#each row.reasons as reason (reason)}
				<Badge variant="outline">{reason}</Badge>
			{/each}
		{:else}
			<span class="text-xs text-muted-foreground">{ctx.t('reports.credit.current')}</span>
		{/if}
	</Inline>
{/snippet}

{#snippet filterControl()}
	<Inline gap="xs" align="center">
		<Combobox
			id="credit-report-filter"
			value={filter}
			options={[
				{ value: 'all', label: ctx.t('reports.credit.filter_all') },
				{ value: 'exceptions', label: ctx.t('reports.credit.filter_exceptions') }
			]}
			on_change={(value) => {
				if (value === 'all' || value === 'exceptions') filter = value;
			}}
		/>
		{#if selectedCustomer}
			<Button
				variant="ghost"
				onclick={() => {
					creditView = { tab: 'customers' };
				}}
			>
				{ctx.t('reports.aging.all_customers')}
			</Button>
		{/if}
	</Inline>
{/snippet}

{#snippet summary()}
	<Grid minimum="card" gap="sm">
		{#each totals as group (group.currency)}
			<div class="rounded-lg border border-border bg-card px-4 py-3">
				<Stack gap="xs">
					<p class="text-xs font-medium text-muted-foreground">
						{group.currency} · {ctx.t('reports.aging.customers')}: {group.customers}
					</p>
					<Cluster gap="md">
						{#each group.figures as figure (figure.field)}
							<Stack gap="none">
								<span class="text-xs text-muted-foreground">
									{ctx.t(
										figure.field === 'owed'
											? 'reports.credit.owed'
											: `reports.credit.${figure.field}`
									)}
								</span>
								<span class="text-sm font-medium tabular-nums">
									<Show
										{ctx}
										kind={moneyKind}
										value={figure.value}
										row={{ currency: group.currency }}
									/>
								</span>
							</Stack>
						{/each}
					</Cluster>
				</Stack>
			</div>
		{/each}
	</Grid>
{/snippet}

{#snippet customersTab()}
	{@const list = rows ?? []}
	{@const columns: readonly Col<(typeof list)[number]>[] = [
		{ field: 'party_name', label: label(ctx, 'orders', 'party_name') },
		{ field: 'party_relation', label: ctx.t('reports.party.relation'), cell: relationBadge },
		{ field: 'reasons', label: ctx.t('reports.credit.reasons'), cell: reasons },
		{ field: 'owed', label: ctx.t('reports.credit.owed'), kind: moneyKind, align: 'end' },
		{ field: 'not_due', label: ctx.t('reports.credit.not_due'), kind: moneyKind, align: 'end' },
		{ field: 'overdue', label: ctx.t('reports.credit.overdue'), kind: moneyKind, align: 'end' },
		{
			field: 'oldest_overdue',
			label: ctx.t('reports.aging.oldest_overdue'),
			kind: daysKind,
			align: 'end'
		},
		{
			field: 'credit_limit',
			label: label(ctx, 'credit_snapshots', 'credit_limit'),
			kind: moneyKind,
			align: 'end'
		},
		{
			field: 'credit_used',
			label: label(ctx, 'credit_snapshots', 'credit_used'),
			kind: moneyKind,
			align: 'end'
		},
		{
			field: 'credit_available',
			label: label(ctx, 'credit_snapshots', 'credit_available'),
			kind: moneyKind,
			align: 'end'
		},
		{
			field: 'over_limit',
			label: ctx.t('reports.credit.over_limit'),
			kind: moneyKind,
			align: 'end'
		}
	]}
	<Table
		{ctx}
		layout="grid"
		of={list}
		key="credit_report"
		{columns}
		selection_matrix_aggregation={{
			owed: sum_money(ctx.t('reports.credit.owed')),
			not_due: sum_money(ctx.t('reports.credit.not_due')),
			overdue: sum_money(ctx.t('reports.credit.overdue')),
			over_limit: sum_money(ctx.t('reports.credit.over_limit'))
		}}
		on_open={(row) => {
			creditView = {
				tab: 'invoices',
				customer: { keys: row.keys, name: [row.party_name, row.currency].join(' · ') }
			};
		}}
		toolbar={{
			title: ctx.t('reports.credit.title'),
			description: ctx.t('reports.credit.scope_all'),
			new: false,
			controls: filterControl,
			actions:
				list.length > 0
					? [
							{
								icon: 'lucide:file-spreadsheet',
								name: ctx.t('component.export_xlsx'),
								run: () =>
									downloadXlsx(
										'credit-report',
										day.today,
										columns,
										list.map((row) => ({ ...row, reasons: row.reasons.join(', ') }))
									)
							}
						]
					: []
		}}
	>
		{#snippet empty()}<EmptyState title={ctx.t('reports.credit.empty_all')} />{/snippet}
	</Table>
{/snippet}

{#snippet invoicesTab()}
	{@const columns: readonly Col<(typeof invoices)[number]>[] = [
		{ field: 'reference', label: ctx.t('reports.aging.reference') },
		...(selectedCustomer
			? []
			: [{ field: 'party_name' as const, label: label(ctx, 'orders', 'party_name') }]),
		{ field: 'order_number', label: ctx.t('models.orders.singular') },
		{
			field: 'issued_on',
			label: ctx.t('models.transactions.fields.issued_on'),
			kind: { kind: 'date', optional: true }
		},
		{ field: 'due_on', label: label(ctx, 'orders', 'due_on'), kind: { kind: 'date', optional: true } },
		{
			field: 'days_overdue',
			label: ctx.t('reports.aging.days_overdue'),
			kind: daysKind,
			align: 'end'
		},
		{ field: 'balance', label: ctx.t('reports.aging.balance'), kind: moneyKind, align: 'end' }
	]}
	<Table
		{ctx}
		layout="grid"
		of={invoices}
		key="credit_open_invoices"
		{columns}
		selection_matrix_aggregation={{
			balance: sum_money(ctx.t('reports.aging.balance'))
		}}
		on_open={(row) => {
			if (row.invoice) open_record('transactions', row.invoice);
			else if (row.order) open_record('orders', row.order);
		}}
		toolbar={{
			title: [ctx.t('reports.credit.open_invoices'), selectedCustomer?.name]
				.filter(Boolean)
				.join(' · '),
			description: ctx.t('reports.credit.scope_all'),
			new: false,
			controls: filterControl,
			actions:
				invoices.length > 0
					? [
							{
								icon: 'lucide:file-spreadsheet',
								name: ctx.t('component.export_xlsx'),
								run: () => downloadXlsx('credit-invoices', day.today, columns, invoices)
							}
						]
					: []
		}}
	>
		{#snippet empty()}<EmptyState
				title={ctx.t(selectedCustomer ? 'reports.aging.empty' : 'reports.credit.empty_all')}
			/>{/snippet}
	</Table>
{/snippet}

<Cover size="fill" min_height="18rem" gap="sm" {...totals.length > 0 ? { top: summary } : {}}>
	{#if error}<EmptyState
			tone="danger"
			title={credit?.error ? credit.error.message : ctx.t('reports.aging.incomplete')}
		/>
	{:else if !rows}
		<div aria-busy="true" aria-label={ctx.t('component.reports_loading')}><TableSkeleton /></div>
	{:else}
		<Tabs
			level={2}
			value={creditView.tab}
			on_value_change={(next) => {
				creditView =
					next === 'invoices' ? { tab: 'invoices', customer: null } : { tab: 'customers' };
			}}
			tabs={[
				{ name: 'customers', title: ctx.t('reports.aging.customers'), body: customersTab },
				{ name: 'invoices', title: ctx.t('reports.credit.open_invoices'), body: invoicesTab }
			]}
		/>
	{/if}
</Cover>
