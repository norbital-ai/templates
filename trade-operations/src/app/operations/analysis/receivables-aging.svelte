<script lang="ts">
	import ReportScope from './report-scope.svelte';
	import ReportTotals from './report-totals.svelte';
	// Receivables aging: what each customer owes on the cutoff, how long past due, and what credit offsets it.
	import type { Snippet } from 'svelte';
	import type { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { BigDecimal, Effect } from 'effect';
	import {
		Badge,
		Button,
		Combobox,
		EmptyState,
		InputGroup,
		Show,
		Table,
		TableSkeleton,
		Tabs,
		format,
		label,
		open_record,
		sum_money,
		type Col,
		type Kind,
		type ShowProps
	} from '@norbital-ai/ui';
	import { Cover, Stack } from '@norbital-ai/ui/layout';
	import { cachedReport, viewerCacheKey, watermarkOf } from '../../../lib/report-cache.svelte.js';
	import { normalizeReceivablesAging, receivablesAgingCache } from '../../../lib/report-caches.js';
	import {
		agingBuckets,
		agingGroup,
		agingSummary,
		daysOverdue,
		enrichAgingOrders,
		estimateAging,
		readAgingAt,
		receivablesDetails,
		recentReceivablesRead,
		recentSnapshots
	} from '../../../lib/reports.js';
	import { downloadXlsx } from '../../../lib/xlsx.js';

	let { ctx, as_of, scope }: { ctx: PageContext; as_of: PlainDate; scope?: Snippet } = $props();
	const day = ctx.clock('day');
	const future = $derived(as_of > day.today);
	let view = $state<'customers' | 'entries'>('customers');
	let basis = $state<'estimated' | 'gross'>('estimated');
	let relation = $state<'all' | 'related' | 'third'>('all');
	let customer = $state<{ key: string; name: string } | null>(null);
	const hasAccountReceivables = $derived(Boolean(ctx.catalog?.source_receivables));
	// Shared live query (~16 KB br): identical wire key to Dashboard & Credit Report so PageFuselage
	// keeps one SSE-synced view across all three screens!
	const recentReceivables = $derived(
		as_of <= day.today && hasAccountReceivables ? ctx.query(recentReceivablesRead) : null
	);
	const agingWatermark = $derived(
		as_of > day.today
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
					as_of
				)
			: null
	);
	const liveReady = $derived(
		!hasAccountReceivables ||
			(recentReceivables?.current !== undefined && agingWatermark?.current !== undefined)
	);
	const aging = cachedReport(receivablesAgingCache, {
		key: () =>
			as_of > day.today || !liveReady
				? null
				: `ar-aging:${viewerCacheKey(ctx)}:${hasAccountReceivables ? 'acct' : 'own'}:${as_of}`,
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
							receivablesDetails(recentMirror, as_of),
							Boolean(ctx.catalog?.transactions)
						),
						(rows) => ({ heads, rows, relatedKeys })
					);
				}
				return Effect.map(ctx.run('receivables_aging', { as_of }), normalizeReceivablesAging);
			}
			return readAgingAt(ctx, as_of, false, {
				transactions: Boolean(ctx.catalog?.transactions),
				integrations: Boolean(ctx.catalog?.sys_integration),
				parties: Boolean(ctx.catalog?.parties)
			});
		}
	});
	const heads = $derived(aging.current?.heads ?? []);
	const relatedKeys = $derived(aging.current?.relatedKeys ?? new Set<string>());
	const isRelated = (ledger: string, party: string) => relatedKeys.has(`${ledger}:${party}`);
	const estimated = $derived(heads.length > 0 && basis === 'estimated');
	const entries = $derived(
		aging.current?.rows
			? estimated
				? estimateAging(aging.current.rows)
				: aging.current.rows
			: null
	);
	const manyLedgers = $derived(new Set(entries?.map((row) => row.ledger)).size > 1);
	const nonZero = <R,>(rows: readonly R[], amount: (row: R) => string | null) =>
		rows.some((row) => {
			const value = amount(row);
			return value !== null && !BigDecimal.isZero(BigDecimal.fromStringUnsafe(value));
		});
	const overdueDays = (due: PlainDate | null) => daysOverdue(due, as_of) || null;
	const openBalance = (entry: NonNullable<typeof entries>[number]): string =>
		'estimated_balance' in entry && typeof entry.estimated_balance === 'string'
			? entry.estimated_balance
			: entry.balance;
	const entryOverdueDays = (entry: NonNullable<typeof entries>[number]) =>
		entry.bucket === 'unapplied' ||
		!BigDecimal.isPositive(BigDecimal.fromStringUnsafe(openBalance(entry)))
			? null
			: overdueDays(entry.due_on);
	// each customer: what is owed or held in credit, its buckets, and its oldest overdue invoice; largest owed first
	const customers = $derived.by(() => {
		if (!entries) return null;
		const byGroup = Map.groupBy(entries, agingGroup);
		return agingSummary(entries)
			.map((row) => {
				const net = BigDecimal.fromStringUnsafe(row.net);
				const matching = byGroup.get(row.group) ?? [];
				const first = matching[0];
				const related = first ? isRelated(first.ledger, first.party) : false;
				const oldest = matching.reduce<number | null>((max, entry) => {
					const days = entryOverdueDays(entry);
					return days !== null && (max === null || days > max) ? days : max;
				}, null);
				return {
					...row,
					related_party: related,
					party_relation: ctx.t(related ? 'reports.party.related' : 'reports.party.third_party'),
					owed: BigDecimal.format(BigDecimal.isPositive(net) ? net : BigDecimal.fromBigInt(0n)),
					in_credit: BigDecimal.format(
						BigDecimal.isNegative(net) ? BigDecimal.negate(net) : BigDecimal.fromBigInt(0n)
					),
					oldest_overdue: oldest
				};
			})
			.toSorted((a, b) =>
				BigDecimal.Order(BigDecimal.fromStringUnsafe(b.net), BigDecimal.fromStringUnsafe(a.net))
			);
	});
	const shownCustomers = $derived(
		customers?.filter(
			(row) =>
				(!customer || row.group === customer.key) &&
				(relation === 'all' || (relation === 'related' ? row.related_party : !row.related_party))
		) ?? []
	);
	const overdueBuckets = ['1_30', '31_60', '61_90', 'over_90'] as const;
	const totals = $derived(
		[...Map.groupBy(shownCustomers, (row) => row.currency)].map(([currency, rows]) => {
			const owed = BigDecimal.sumAll(rows.map((row) => BigDecimal.fromStringUnsafe(row.owed)));
			const inCredit = BigDecimal.sumAll(
				rows.map((row) => BigDecimal.fromStringUnsafe(row.in_credit))
			);
			const overdue = BigDecimal.sumAll(
				rows.flatMap((row) =>
					overdueBuckets.map((bucket) => BigDecimal.fromStringUnsafe(row[bucket]))
				)
			);
			const relatedOwed = BigDecimal.sumAll(
				rows.filter((row) => row.related_party).map((row) => BigDecimal.fromStringUnsafe(row.owed))
			);
			const unaged = BigDecimal.sumAll(rows.map((row) => BigDecimal.fromStringUnsafe(row.unaged)));
			return {
				currency,
				figures: [
					{ field: 'owed' as const, value: BigDecimal.format(owed) },
					...(BigDecimal.isPositive(overdue)
						? [{ field: 'overdue' as const, value: BigDecimal.format(overdue) }]
						: []),
					...(BigDecimal.isPositive(inCredit)
						? [{ field: 'in_credit' as const, value: BigDecimal.format(inCredit) }]
						: []),
					...(relation === 'all' && BigDecimal.isPositive(relatedOwed)
						? [{ field: 'related_receivable' as const, value: BigDecimal.format(relatedOwed) }]
						: []),
					...(BigDecimal.isPositive(unaged)
						? [{ field: 'unaged' as const, value: BigDecimal.format(unaged) }]
						: [])
				]
			};
		})
	);
	const entryRows = $derived(
		entries
			?.filter((row) => {
				const related = isRelated(row.ledger, row.party);
				return (
					(!customer || agingGroup(row) === customer.key) &&
					(relation === 'all' || (relation === 'related' ? related : !related))
				);
			})
			.map((row) => ({
				estimated_applied: null,
				estimated_balance: null,
				...row,
				issued_on: row.kind === 'open_item' ? row.issued_on : null,
				delivered_on: row.kind === 'open_item' ? row.delivered_on : null,
				due_on: row.kind === 'open_item' ? row.due_on : null,
				settlement: row.kind === 'open_item' ? row.settlement : null,
				invoice: row.kind === 'open_item' ? row.invoice : null,
				settled_on: row.kind === 'unapplied' ? row.settled_on : null,
				days_overdue: entryOverdueDays(row),
				bucket_label: ctx.t(`reports.aging.${row.bucket}`)
			})) ?? []
	);
	const scopeDescription = $derived(
		ctx.t(
			estimated
				? 'reports.aging.estimate_scope'
				: heads.length
					? 'reports.aging.account_scope'
					: 'reports.aging.cutoff_scope'
		)
	);
	// what the figures rest on, behind the table's info icon: the basis and each ledger's snapshot time
	const about = $derived(
		[
			scopeDescription,
			...heads
				.filter((head) => head.shard === 0)
				.map(
					(head) =>
						`${head.source?.name ?? ''} ${ctx.t('reports.aging.snapshot_at')} ${format(
							{ kind: 'instant' },
							head.observed_at,
							{
								locale: ctx.locale,
								...(ctx.tz == null ? {} : { zone: ctx.tz })
							}
						)}`
				)
		].join(' · ')
	);
	const title = $derived([ctx.t('component.ar_aging'), customer?.name].filter(Boolean).join(' · '));
	const moneyKind: Kind = { kind: 'money', currency: 'currency', optional: true };
	const dateKind: Kind = { kind: 'date', optional: true };
	const daysKind: Kind = { kind: 'int', optional: true };
	const money = <
		F extends
			| 'unaged'
			| 'owed'
			| 'in_credit'
			| 'balance'
			| 'unapplied'
			| 'credit'
			| 'overpaid'
			| 'estimated_applied'
			| 'estimated_balance'
			| (typeof agingBuckets)[number]
	>(
		field: F
	) => ({
		field,
		kind: moneyKind,
		label: ctx.t(`reports.aging.${field}`),
		align: 'end' as const
	});
</script>

{#snippet controls()}
	{#if heads.length}
		<InputGroup label={ctx.t('reports.aging.basis')} for="ar-aging-basis">
			<Combobox
				id="ar-aging-basis"
				value={basis}
				options={[
					{ value: 'estimated', label: ctx.t('reports.aging.basis_estimated') },
					{ value: 'gross', label: ctx.t('reports.aging.basis_gross') }
				]}
				on_change={(value) => {
					if (value !== null) basis = value;
				}}
			/>
		</InputGroup>
	{/if}
	<InputGroup label={ctx.t('reports.party.filter')} for="ar-party-relation">
		<Combobox
			id="ar-party-relation"
			value={relation}
			options={[
				{ value: 'all', label: ctx.t('reports.party.all') },
				{ value: 'related', label: ctx.t('reports.party.related') },
				{ value: 'third', label: ctx.t('reports.party.third_party') }
			]}
			on_change={(value) => {
				if (value === 'all' || value === 'related' || value === 'third') {
					relation = value;
					customer = null;
				}
			}}
		/>
	</InputGroup>
	{#if customer}
		<Button
			variant="outline"
			onclick={() => {
				customer = null;
				view = 'customers';
			}}
		>
			{ctx.t('reports.aging.all_customers')}
		</Button>
	{/if}
{/snippet}
{#snippet badge({ value }: { value: ShowProps['value'] })}<Badge variant="outline">
		{String(value ?? '—')}
	</Badge>{/snippet}
{#snippet summary()}
	<Stack gap="sm">
		{#each totals as total (total.currency)}
			<ReportTotals>
				{#each total.figures as figure (figure.field)}
					<div>
						<dt>{ctx.t(`reports.aging.${figure.field}`)}</dt>
						<dd>
							<Show {ctx} kind={moneyKind} value={figure.value} row={total} />
						</dd>
					</div>
				{/each}
			</ReportTotals>{#if total.figures.some((f) => f.field === 'unaged')}<p
					class="text-sm text-muted-foreground"
				>
					{ctx.t('reports.aging.unaged_help')}
				</p>{/if}
		{/each}
	</Stack>
{/snippet}
{#snippet customersTab()}
	{@const columns: readonly Col<(typeof shownCustomers)[number]>[] = [
		{ field: 'party_name', label: label(ctx, 'orders', 'party_name') },
		{ field: 'party_relation', label: ctx.t('reports.party.relation'), cell: badge },
		money('owed'),
		money('in_credit'),
		...(estimated ? [money('estimated_balance')] : []),
		...agingBuckets.filter(field=>field!=='undated'||entryRows.some(row=>row.bucket==='undated')).map((field) => money(field)),
		...(nonZero(shownCustomers, (row) => row.unaged) ? [money('unaged')] : []),
		{
			field: 'oldest_overdue',
			label: ctx.t('reports.aging.oldest_overdue'),
			kind: daysKind,
			align: 'end'
		},
		...(['unapplied', 'credit', 'overpaid'] as const).flatMap((field) =>
			nonZero(shownCustomers, (row) => row[field]) ? [money(field)] : []
		),
		...(manyLedgers ? [{ field: 'ledger_name' as const, label: ctx.t('reports.aging.ledger') }] : [])
	]}
	<Table
		{ctx}
		layout="grid"
		of={shownCustomers}
		key="ar_customers"
		{columns}
		selection_matrix_aggregation={{
			owed: sum_money(ctx.t('reports.aging.owed')),
			in_credit: sum_money(ctx.t('reports.aging.in_credit')),
			estimated_balance: sum_money(ctx.t('reports.aging.estimated_balance')),
			not_due: sum_money(ctx.t('reports.aging.not_due')),
			undated: sum_money(ctx.t('reports.aging.undated')),
			'1_30': sum_money(ctx.t('reports.aging.1_30')),
			'31_60': sum_money(ctx.t('reports.aging.31_60')),
			'61_90': sum_money(ctx.t('reports.aging.61_90')),
			over_90: sum_money(ctx.t('reports.aging.over_90')),
			unaged: sum_money(ctx.t('reports.aging.unaged'))
		}}
		on_open={(row) => {
			customer = {
				key: row.group,
				name: [row.party_name, manyLedgers ? row.ledger_name : '', row.currency]
					.filter(Boolean)
					.join(' · ')
			};
			view = 'entries';
		}}
		toolbar={{
			title,
			description: about,
			new: false,
			export: true,

			actions:
				shownCustomers.length > 0
					? [
							{
								icon: 'lucide:file-spreadsheet',
								name: ctx.t('reports.export_all'),
								run: () => downloadXlsx('ar-aging-customers', day.today, columns, shownCustomers)
							}
						]
					: []
		}}
	>
		{#snippet empty()}<EmptyState title={ctx.t('reports.aging.empty')} />{/snippet}
	</Table>
{/snippet}
{#snippet entriesTab()}
	{@const columns: readonly Col<(typeof entryRows)[number]>[] = [
		{ field: 'reference', label: ctx.t('reports.aging.reference') },
		...(customer ? [] : [{ field: 'party_name' as const, label: label(ctx, 'orders', 'party_name') }]),
		{ field: 'order_number', label: ctx.t('models.orders.singular') },
		{ field: 'issued_on', label: ctx.t('models.transactions.fields.issued_on'), kind: dateKind },
		...(entryRows.some((row) => row.delivered_on)
			? [{ field: 'delivered_on' as const, label: ctx.t('reports.aging.delivered_on'), kind: dateKind }]
			: []),
		{ field: 'due_on', label: label(ctx, 'orders', 'due_on'), kind: dateKind },
		{ field: 'days_overdue', label: ctx.t('reports.aging.days_overdue'), kind: daysKind, align: 'end' },
		{ field: 'bucket_label', label: ctx.t('reports.aging.bucket'), cell: badge },
		...(entryRows.some((row) => row.settlement)
			? [{ field: 'settlement' as const, label: ctx.t('reports.aging.settlement') }]
			: []),
		money('balance'),
		...(estimated ? [money('estimated_applied'), money('estimated_balance')] : []),
		...(['unapplied', 'credit', 'overpaid'] as const).flatMap((field) =>
			nonZero(entryRows, (row) => row[field]) ? [money(field)] : []
		),
		...(entryRows.some((row) => row.settled_on)
			? [{ field: 'settled_on' as const, label: ctx.t('reports.aging.receipt_date'), kind: dateKind }]
			: []),
		...(manyLedgers ? [{ field: 'ledger_name' as const, label: ctx.t('reports.aging.ledger') }] : [])
	]}
	<Table
		{ctx}
		layout="grid"
		of={entryRows}
		key="ar_aging"
		{columns}
		selection_matrix_aggregation={{
			balance: sum_money(ctx.t('reports.aging.balance')),
			estimated_applied: sum_money(ctx.t('reports.aging.estimated_applied')),
			estimated_balance: sum_money(ctx.t('reports.aging.estimated_balance')),
			unapplied: sum_money(ctx.t('reports.aging.unapplied')),
			credit: sum_money(ctx.t('reports.aging.credit')),
			overpaid: sum_money(ctx.t('reports.aging.overpaid'))
		}}
		on_open={(row) => {
			if (row.invoice) open_record('transactions', row.invoice);
			else if (row.order) open_record('orders', row.order);
		}}
		toolbar={{
			title,
			description: about,
			new: false,
			export: true,

			actions:
				entryRows.length > 0
					? [
							{
								icon: 'lucide:file-spreadsheet',
								name: ctx.t('reports.export_all'),
								run: () => downloadXlsx('ar-aging-entries', day.today, columns, entryRows)
							}
						]
					: []
		}}
	>
		{#snippet empty()}<EmptyState title={ctx.t('reports.aging.empty')} />{/snippet}
	</Table>
{/snippet}

<Stack size="fill" gap="sm">
	<ReportScope label={ctx.t('reports.scope.filters')}>
		{@render scope?.()}{@render controls()}
	</ReportScope><Cover
		size="fill"
		min_height="18rem"
		gap="sm"
		{...totals.length > 0 ? { top: summary } : {}}
	>
		{#if future}
			<Stack size="fill" gap="sm">
				<EmptyState tone="danger" title={ctx.t('errors.report_future')} />
			</Stack>
		{:else if aging.error}
			<Stack size="fill" gap="sm">
				<EmptyState tone="danger" title={ctx.t('reports.aging.incomplete')} />
			</Stack>
		{:else if aging.current && aging.current.rows === null}
			<Stack size="fill" gap="sm">
				<EmptyState tone="danger" title={ctx.t('reports.aging.early_cutoff')} />
			</Stack>
		{:else if !entries}
			<div aria-busy="true" aria-label={ctx.t('component.reports_loading')}><TableSkeleton /></div>
		{:else}
			<Tabs
				level={2}
				value={view}
				on_value_change={(next) => {
					view = next === 'entries' ? 'entries' : 'customers';
					customer = null;
				}}
				tabs={[
					{ name: 'customers', title: ctx.t('reports.aging.customers'), body: customersTab },
					{ name: 'entries', title: ctx.t('reports.aging.entries'), body: entriesTab }
				]}
			/>
		{/if}
	</Cover>
</Stack>
