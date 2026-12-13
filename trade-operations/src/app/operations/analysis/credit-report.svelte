<script lang="ts">
	import ReportScope from './report-scope.svelte';
	import ReportTotals from './report-totals.svelte';
	// Credit report: who still owes money and how they stand against their Kingdee credit limit — open receivables,
	// credit used/available, over-limit, overdue invoices, and credit hold status.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Effect } from 'effect';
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
	import { Cover, Inline, Stack } from '@norbital-ai/ui/layout';
	import { cachedReport, viewerCacheKey, watermarkOf } from '../../../lib/report-cache.svelte.js';
	import {
		creditSnapshotsCache,
		normalizeReceivablesAging,
		receivablesAgingCache
	} from '../../../lib/report-caches.js';
	import {
		creditPositionTotals,
		creditScope,
		creditPositions,
		enrichAgingOrders,
		estimateAging,
		readAgingAt,
		readCreditSnapshots,
		receivablesDetails,
		recentReceivablesRead,
		recentSnapshots
	} from '../../../lib/reports.js';
	import { downloadXlsx } from '../../../lib/xlsx.js';

	let { ctx, reset }: { ctx: PageContext; reset: () => void } = $props();
	const day = ctx.clock('day');
	const hasSnapshots = $derived(Boolean(ctx.catalog?.credit_snapshots));
	const creditWatermark = $derived(
		hasSnapshots
			? ctx.query({
					credit_snapshots: { aggregate: { count: true, max: ['updated_at'] as const } }
				})
			: null
	);
	const credit = cachedReport(creditSnapshotsCache, {
		key: () => (hasSnapshots ? `credit-snapshots:${viewerCacheKey(ctx)}` : null),
		watermark: () => watermarkOf(creditWatermark?.current),
		load: () => readCreditSnapshots(ctx)
	});
	const hasAccountReceivables = $derived(Boolean(ctx.catalog?.source_receivables));
	const ages = $derived(
		Boolean(hasAccountReceivables || (ctx.catalog?.transactions && ctx.catalog?.source_payments))
	);
	const recentReceivables = $derived(
		ages && hasAccountReceivables ? ctx.query(recentReceivablesRead) : null
	);
	const agingWatermark = $derived(
		!ages
			? null
			: hasAccountReceivables
				? ctx.query({
						...(ctx.catalog?.parties
							? {
									parties: {
										where: { related_party: { eq: true } },
										fields: ['source', 'external_code'] as const,
										limit: 1000
									}
								}
							: {}),
						...(ctx.catalog?.transactions
							? {
									transactions: {
										where: { kind: { eq: 'invoice' as const }, status: { eq: 'issued' as const } },
										aggregate: { count: true, max: ['updated_at'] as const }
									}
								}
							: {}),
						...(ctx.catalog?.sys_integration
							? {
									sys_integration: {
										where: { integration: { eq: 'kingdee' } },
										fields: ['active'] as const
									}
								}
							: {})
					})
				: ctx.query({
						transactions: { aggregate: { count: true, max: ['updated_at'] as const } },
						source_payments: { aggregate: { count: true, max: ['updated_at'] as const } }
					})
	);
	const recentMirror = $derived(
		hasAccountReceivables &&
			recentReceivables?.current &&
			!recentReceivables.current.source_receivables.next &&
			agingWatermark?.current
			? recentSnapshots(
					recentReceivables.current.source_receivables.rows,
					'sys_integration' in agingWatermark.current
						? agingWatermark.current.sys_integration.rows.map((row) => row.id)
						: null,
					day.today
				)
			: null
	);
	const liveReady = $derived(
		!hasAccountReceivables ||
			(recentReceivables?.current !== undefined && agingWatermark?.current !== undefined)
	);
	const aging = cachedReport(receivablesAgingCache, {
		key: () =>
			!ages || !liveReady
				? null
				: `ar-aging:${viewerCacheKey(ctx)}:${hasAccountReceivables ? 'acct' : 'own'}:${day.today}`,
		watermark: () =>
			hasAccountReceivables
				? watermarkOf(
						recentReceivables?.current &&
							!recentReceivables.current.source_receivables.next &&
							agingWatermark?.current
							? [
									recentReceivables.current.source_receivables.rows.map((r) => [
										r.id,
										r.observed_at,
										r.recent_since,
										r.recent_entries?.length ?? -1
									]),
									agingWatermark.current
								]
							: undefined
					)
				: watermarkOf(agingWatermark?.current),
		load: () => {
			if (hasAccountReceivables) {
				if (recentMirror !== null && agingWatermark?.current) {
					const relatedKeys = new Set<string>();
					if ('parties' in agingWatermark.current) {
						for (const party of agingWatermark.current.parties.rows) {
							relatedKeys.add(`${party.source}:${party.external_code}`);
							relatedKeys.add(`${party.source}:${party.id}`);
						}
					}
					const heads = recentMirror.map((row) => ({
						source: row.source ? { id: row.source.id, name: row.source.name } : null,
						shard: row.shard,
						observed_at: row.observed_at
					}));
					return Effect.map(
						enrichAgingOrders(
							ctx,
							receivablesDetails(recentMirror, day.today),
							Boolean(ctx.catalog?.transactions)
						),
						(rows) => ({ heads, rows, relatedKeys })
					);
				}
				return Effect.map(
					ctx.run('receivables_aging', { as_of: day.today }),
					normalizeReceivablesAging
				);
			}
			return readAgingAt(ctx, day.today, false, {
				transactions: Boolean(ctx.catalog?.transactions),
				integrations: Boolean(ctx.catalog?.sys_integration),
				parties: Boolean(ctx.catalog?.parties)
			});
		}
	});
	const agingRows = $derived(
		aging.current?.rows
			? aging.current.heads.length
				? estimateAging(aging.current.rows)
				: aging.current.rows
			: []
	);
	const error = $derived(credit.error ?? aging.error);
	const positions = $derived(
		(!hasSnapshots || credit.current) && (!ages || aging.current)
			? creditPositions(credit.current ?? [], agingRows, day.today, aging.current?.relatedKeys)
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
	const scoped = $derived(
		creditScope(rows ?? [], positions?.invoices ?? [], selectedCustomer?.keys ?? null)
	);
	const invoices = $derived(scoped.invoices);
	const totals = $derived(creditPositionTotals(scoped.customers));
	const balanceLabel = $derived(
		ctx.t(aging.current?.heads.length ? 'reports.credit.estimated' : 'reports.credit.owed')
	);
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
				if (value === 'all' || value === 'exceptions') {
					filter = value;
					if (selectedCustomer) creditView = { tab: 'customers' };
				}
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
	<Stack gap="sm">
		{#each totals as group (group.currency)}
			<ReportTotals>
				<div>
					<dt>{ctx.t('reports.aging.customers')} · {group.currency}</dt>
					<dd>{group.customers}</dd>
				</div>
				{#each group.figures.filter( (f) => (f.field === 'over_limit' ? hasSnapshots : ages) ) as figure (figure.field)}
					<div>
						<dt>
							{figure.field === 'owed' ? balanceLabel : ctx.t(`reports.credit.${figure.field}`)}
						</dt>
						<dd>
							<Show
								{ctx}
								kind={moneyKind}
								value={figure.value}
								row={{ currency: group.currency }}
							/>
						</dd>
					</div>
				{/each}
			</ReportTotals>
		{/each}
	</Stack>
{/snippet}

{#snippet customersTab()}
	{@const list = rows ?? []}
	{@const columns: readonly Col<(typeof list)[number]>[] = [
		{ field: 'party_name', label: label(ctx, 'orders', 'party_name') },
		{ field: 'party_relation', label: ctx.t('reports.party.relation'), cell: relationBadge },
		{ field: 'reasons', label: ctx.t('reports.credit.reasons'), cell: reasons },
		{ field: 'owed', label: balanceLabel, kind: moneyKind, align: 'end' },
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
			owed: sum_money(balanceLabel),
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
			title: false,
			description: ctx.t('reports.credit.scope_all'),
			new: false,
			export: true,

			actions:
				list.length > 0
					? [
							{
								icon: 'lucide:file-spreadsheet',
								name: ctx.t('reports.export_all'),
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
			export: true,

			actions:
				invoices.length > 0
					? [
							{
								icon: 'lucide:file-spreadsheet',
								name: ctx.t('reports.export_all'),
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

<Stack size="fill" gap="sm">
	<ReportScope label={ctx.t('reports.scope.filters')}>
		<span class="text-sm">
			{ctx.t('reports.scope.today', { date: day.today })}
		</span>{@render filterControl()}<Button variant="ghost" onclick={reset}>
			{ctx.t('reports.scope.reset')}
		</Button>
	</ReportScope><Cover
		size="fill"
		min_height="18rem"
		gap="sm"
		{...totals.length > 0 ? { top: summary } : {}}
	>
		{#if error}<EmptyState
				tone="danger"
				title={credit.error
					? credit.error instanceof Error
						? credit.error.message
						: String(credit.error)
					: ctx.t('reports.aging.incomplete')}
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
</Stack>
