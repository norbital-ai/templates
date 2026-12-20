<script lang="ts">
	import ReportScope from './report-scope.svelte';
	import ReportTotals from '../../../lib/ui/report-totals.svelte';
	// Payables aging: what is owed to each supplier on the cutoff, how long past due, unmatched payments,
	// related vs third-party split, and GL 2202.03 accrued-not-invoiced balance noted beside the report.
	import type { Snippet } from 'svelte';
	import type { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { BigDecimal, Effect } from 'effect';
	import {
		Badge,
		Button,
		Combobox,
		InputGroup,
		Table,
		Tabs,
		format,
		label,
		open_record,
		sum_money,
		type Col,
		type Kind,
		type ShowProps
	} from '@norbital-ai/ui';
	import { Bound, Stack } from '@norbital-ai/ui/layout';
	import { cachedReport, viewerCacheKey, watermarkOf } from '../../../lib/report-cache.svelte.js';
	import { normalizePayablesAging, payablesAgingCache } from '../../../lib/report-caches.js';
	import {
		agingBuckets,
		agingGroup,
		agingSummary,
		daysOverdue,
		enrichPayablesAging,
		estimateAging,
		payableAccrualsFor,
		payablePartySplit,
		payablesDetails,
		readPayablesAgingAt,
		recentPayablesRead,
		recentSnapshots
	} from '../../../lib/reports.js';
	import { downloadXlsx } from '../../../lib/xlsx.js';
	import ListState from '../../../lib/ui/list-state.svelte';

	let { ctx, as_of, scope }: { ctx: PageContext; as_of: PlainDate; scope?: Snippet } = $props();
	const day = ctx.clock('day');
	const future = $derived(as_of > day.today);
	let view = $state<'suppliers' | 'entries'>('suppliers');
	let basis = $state<'estimated' | 'gross'>('estimated');
	let relation = $state<'all' | 'related' | 'third'>('all');
	let supplier = $state<{ key: string; name: string } | null>(null);
	const hasAccountPayables = $derived(Boolean(ctx.catalog?.source_payables));
	const recentPayables = $derived(
		as_of <= day.today && hasAccountPayables ? ctx.query(recentPayablesRead) : null
	);
	const agingWatermark = $derived(
		as_of > day.today
			? null
			: hasAccountPayables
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
						...(ctx.catalog?.source_purchase_lines
							? {
									source_purchase_lines: {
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
		hasAccountPayables &&
			recentPayables?.current &&
			!recentPayables.current.source_payables.next &&
			agingWatermark?.current
			? recentSnapshots(
					recentPayables.current.source_payables.rows,
					'sys_integration' in agingWatermark.current
						? agingWatermark.current.sys_integration.rows.map((row) => row.id)
						: null,
					as_of
				)
			: null
	);
	const liveReady = $derived(
		!hasAccountPayables ||
			(recentPayables?.current !== undefined && agingWatermark?.current !== undefined)
	);
	const aging = cachedReport(payablesAgingCache, {
		key: () =>
			as_of > day.today || !liveReady
				? null
				: `ap-aging:${viewerCacheKey(ctx)}:${hasAccountPayables ? 'acct' : 'own'}:${as_of}`,
		watermark: () =>
			hasAccountPayables
				? watermarkOf(
						recentPayables?.current &&
							!recentPayables.current.source_payables.next &&
							agingWatermark?.current
							? [
									recentPayables.current.source_payables.rows.map((r) => [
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
			if (hasAccountPayables) {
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
						currency: row.currency,
						observed_at: row.observed_at
					}));
					const accruals = payableAccrualsFor(recentMirror, as_of);
					return Effect.map(
						enrichPayablesAging(ctx, payablesDetails(recentMirror, as_of), {
							transactions: Boolean(ctx.catalog?.transactions),
							purchases: Boolean(ctx.catalog?.source_purchase_lines)
						}),
						(rows) => ({ heads, accruals, rows, relatedKeys })
					);
				}
				return Effect.map(ctx.run('payables_aging', { as_of }), normalizePayablesAging);
			}
			return readPayablesAgingAt(ctx, as_of, false, {
				transactions: Boolean(ctx.catalog?.transactions),
				integrations: Boolean(ctx.catalog?.sys_integration),
				purchases: Boolean(ctx.catalog?.source_purchase_lines),
				parties: Boolean(ctx.catalog?.parties)
			});
		}
	});
	const heads = $derived(aging.current?.heads ?? []);
	const accruals = $derived(aging.current?.accruals ?? []);
	const relatedKeys = $derived(aging.current?.relatedKeys ?? new Set<string>());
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
	const isPositiveValue = (value: string) =>
		BigDecimal.isPositive(BigDecimal.fromStringUnsafe(value));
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
	const isRelated = (ledger: string, party: string) => relatedKeys.has(`${ledger}:${party}`);

	const suppliers = $derived.by(() => {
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
	const shownSuppliers = $derived(
		suppliers?.filter(
			(row) =>
				(!supplier || row.group === supplier.key) &&
				(relation === 'all' || (relation === 'related' ? row.related_party : !row.related_party))
		) ?? []
	);
	const amountIn = (currency: string, value: string) =>
		format({ kind: 'money', currency }, value, { locale: ctx.locale, currency });
	const overdueBuckets = ['1_30', '31_60', '61_90', 'over_90'] as const;
	const splits = $derived(payablePartySplit(shownSuppliers));
	const totals = $derived(
		suppliers === null
			? null
			: [...Map.groupBy(shownSuppliers, (row) => row.currency)].map(([currency, rows]) => {
					const sum = (values: readonly string[]) =>
						BigDecimal.format(BigDecimal.sumAll(values.map(BigDecimal.fromStringUnsafe)));
					const figure = (label: string, value: string) => ({
						label,
						value: amountIn(currency, value)
					});
					const split = splits.find((s) => s.currency === currency);
					// Sum company-wide GL 2202.03 accruals across ledgers of this currency; hide when filtered to one party/relation.
					const byPeriod = Map.groupBy(
						relation === 'all' && !supplier ? accruals.filter((a) => a.currency === currency) : [],
						(a) => a.period
					);
					const unaged = sum(rows.map((row) => row.unaged));
					return {
						key: currency,
						figures: [
							figure(ctx.t('reports.payables.payable'), sum(rows.map((row) => row.owed))),
							figure(
								ctx.t('reports.payables.overdue'),
								sum(rows.flatMap((row) => overdueBuckets.map((bucket) => row[bucket])))
							),
							figure(ctx.t('reports.payables.prepaid'), sum(rows.map((row) => row.in_credit))),
							...(relation === 'all' && split && isPositiveValue(split.related.payable)
								? [figure(ctx.t('reports.payables.related_payable'), split.related.payable)]
								: []),
							...(isPositiveValue(unaged) ? [figure(ctx.t('reports.aging.unaged'), unaged)] : []),
							...[...byPeriod].map(([period, values]) =>
								figure(
									ctx.t('reports.payables.accrual_label', { period }),
									sum(values.map((a) => a.amount))
								)
							)
						]
					};
				})
	);
	const entryRows = $derived(
		entries
			?.filter((row) => {
				const related = isRelated(row.ledger, row.party);
				return (
					(!supplier || agingGroup(row) === supplier.key) &&
					(relation === 'all' || (relation === 'related' ? related : !related))
				);
			})
			.map((row) => {
				const kind = 'entry_kind' in row ? row.entry_kind : undefined;
				return {
					estimated_applied: null,
					estimated_balance: null,
					...row,
					issued_on: row.kind === 'open_item' ? row.issued_on : null,
					delivered_on: row.kind === 'open_item' ? row.delivered_on : null,
					due_on: row.kind === 'open_item' ? row.due_on : null,
					settlement: row.kind === 'open_item' ? row.settlement : null,
					invoice: row.kind === 'open_item' ? row.invoice : null,
					settled_on: row.kind === 'unapplied' ? row.settled_on : null,
					entry_kind_label: kind ? ctx.t(`reports.payables.kind.${kind}`) : '',
					days_overdue: entryOverdueDays(row),
					bucket_label: ctx.t(`reports.aging.${row.bucket}`)
				};
			}) ?? []
	);
	const scopeDescription = $derived(
		ctx.t(
			estimated
				? 'reports.payables.estimate_scope'
				: heads.length
					? 'reports.payables.account_scope'
					: 'reports.payables.cutoff_scope'
		)
	);
	const currentPeriod = $derived(day.today.slice(0, 7));
	const about = $derived(
		[
			scopeDescription,
			...(nonZero(shownSuppliers, (row) => row.unaged) ? [ctx.t('reports.aging.unaged_help')] : []),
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
				),
			...accruals.map((accrual) =>
				ctx.t(
					accrual.period === currentPeriod
						? 'reports.payables.accrual_open_month'
						: 'reports.payables.accrual_period',
					{
						period: accrual.period,
						amount: `${accrual.amount} ${accrual.currency}`
					}
				)
			)
		].join(' · ')
	);
	const failure = $derived(
		future
			? ctx.t('errors.report_future')
			: aging.error
				? ctx.t('reports.payables.incomplete')
				: aging.current && aging.current.rows === null
					? ctx.t('reports.aging.early_cutoff')
					: null
	);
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
		field: F,
		labelKey?:
			'reports.payables.payable' | 'reports.payables.prepaid' | 'reports.payables.unapplied'
	) => ({
		field,
		kind: moneyKind,
		label: labelKey ? ctx.t(labelKey) : ctx.t(`reports.aging.${field}`),
		align: 'end' as const
	});
</script>

{#snippet controls()}
	{#if hasAccountPayables}
		<InputGroup label={ctx.t('reports.aging.basis')} for="ap-aging-basis">
			<Combobox
				id="ap-aging-basis"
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
	<InputGroup label={ctx.t('reports.party.filter')} for="ap-party-relation">
		<Combobox
			id="ap-party-relation"
			value={relation}
			options={[
				{ value: 'all', label: ctx.t('reports.party.all') },
				{ value: 'related', label: ctx.t('reports.party.related') },
				{ value: 'third', label: ctx.t('reports.party.third_party') }
			]}
			on_change={(value) => {
				if (value === 'all' || value === 'related' || value === 'third') {
					relation = value;
					supplier = null;
				}
			}}
		/>
	</InputGroup>
	{#if supplier}
		<Button
			variant="outline"
			onclick={() => {
				supplier = null;
				view = 'suppliers';
			}}
		>
			{ctx.t('reports.payables.all_suppliers')}
		</Button>
	{/if}
{/snippet}
{#snippet badge({ value }: { value: ShowProps['value'] })}<Badge variant="outline">
		{String(value ?? '—')}
	</Badge>{/snippet}
{#snippet suppliersTab()}
	{@const columns: readonly Col<(typeof shownSuppliers)[number]>[] = [
		{ field: 'party_name', label: ctx.t('reports.sales.supplier') },
		{ field: 'party_relation', label: ctx.t('reports.party.relation'), cell: badge },
		money('owed', 'reports.payables.payable'), money('unaged'),
		money('in_credit', 'reports.payables.prepaid'),
		...(estimated ? [money('estimated_balance')] : []),
		...agingBuckets.filter(field=>field!=='undated'||entryRows.some(row=>row.bucket==='undated')).map((field) => money(field)),
		{
			field: 'oldest_overdue',
			label: ctx.t('reports.aging.oldest_overdue'),
			kind: daysKind,
			align: 'end'
		},
		...(['unapplied', 'credit', 'overpaid'] as const).flatMap((field) =>
			nonZero(shownSuppliers, (row) => row[field])
				? [money(field, field === 'unapplied' ? 'reports.payables.unapplied' : undefined)]
				: []
		),
		...(manyLedgers ? [{ field: 'ledger_name' as const, label: ctx.t('reports.aging.ledger') }] : [])
	]}
	<Table
		{ctx}
		layout="grid"
		of={shownSuppliers}
		key="ap_suppliers"
		{columns}
		selection_matrix_aggregation={{
			owed: sum_money(ctx.t('reports.payables.payable')),
			unaged: sum_money(ctx.t('reports.aging.unaged')),
			in_credit: sum_money(ctx.t('reports.payables.prepaid')),
			estimated_balance: sum_money(ctx.t('reports.aging.estimated_balance')),
			not_due: sum_money(ctx.t('reports.aging.not_due')),
			undated: sum_money(ctx.t('reports.aging.undated')),
			'1_30': sum_money(ctx.t('reports.aging.1_30')),
			'31_60': sum_money(ctx.t('reports.aging.31_60')),
			'61_90': sum_money(ctx.t('reports.aging.61_90')),
			over_90: sum_money(ctx.t('reports.aging.over_90'))
		}}
		on_open={(row) => {
			supplier = {
				key: row.group,
				name: [row.party_name, manyLedgers ? row.ledger_name : '', row.currency]
					.filter(Boolean)
					.join(' · ')
			};
			view = 'entries';
		}}
		toolbar={{
			title: supplier?.name ?? false,
			description: about,
			new: false,
			export: true,

			actions:
				shownSuppliers.length > 0
					? [
							{
								icon: 'lucide:file-spreadsheet',
								name: ctx.t('reports.export_all'),
								run: () => downloadXlsx('ap-aging-suppliers', day.today, columns, shownSuppliers)
							}
						]
					: []
		}}
	>
		{#snippet empty()}
			<ListState {ctx} {failure} loading={!entries} title={ctx.t('reports.payables.empty')} />
		{/snippet}
	</Table>
{/snippet}
{#snippet entriesTab()}
	{@const columns: readonly Col<(typeof entryRows)[number]>[] = [
		{ field: 'reference', label: ctx.t('reports.aging.reference') },
		...(entryRows.some((row) => row.entry_kind_label)
			? [{ field: 'entry_kind_label' as const, label: ctx.t('reports.sales.kind'), cell: badge }]
			: []),
		...(supplier ? [] : [{ field: 'party_name' as const, label: ctx.t('reports.sales.supplier') }]),
		...(entryRows.some((row) => row.order_number)
			? [{ field: 'order_number' as const, label: ctx.t('models.orders.singular') }]
			: []),
		{ field: 'issued_on', label: ctx.t('models.transactions.fields.issued_on'), kind: dateKind },
		...(entryRows.some((row) => row.delivered_on)
			? [
					{
						field: 'delivered_on' as const,
						label: ctx.t('reports.payables.received_on'),
						kind: dateKind
					}
				]
			: []),
		{ field: 'due_on', label: label(ctx, 'orders', 'due_on'), kind: dateKind },
		{
			field: 'days_overdue',
			label: ctx.t('reports.aging.days_overdue'),
			kind: daysKind,
			align: 'end'
		},
		{ field: 'bucket_label', label: ctx.t('reports.aging.bucket'), cell: badge },
		...(entryRows.some((row) => row.settlement)
			? [{ field: 'settlement' as const, label: ctx.t('reports.aging.settlement') }]
			: []),
		money('balance'),
		...(estimated ? [money('estimated_applied'), money('estimated_balance')] : []),
		...(['unapplied', 'credit', 'overpaid'] as const).flatMap((field) =>
			nonZero(entryRows, (row) => row[field])
				? [money(field, field === 'unapplied' ? 'reports.payables.unapplied' : undefined)]
				: []
		),
		...(entryRows.some((row) => row.settled_on)
			? [{ field: 'settled_on' as const, label: ctx.t('reports.purchases.paid_on'), kind: dateKind }]
			: []),
		...(manyLedgers ? [{ field: 'ledger_name' as const, label: ctx.t('reports.aging.ledger') }] : [])
	]}
	<Table
		{ctx}
		layout="grid"
		of={entryRows}
		key="ap_aging"
		{columns}
		selection_matrix_aggregation={{
			balance: sum_money(ctx.t('reports.aging.balance')),
			estimated_applied: sum_money(ctx.t('reports.aging.estimated_applied')),
			estimated_balance: sum_money(ctx.t('reports.aging.estimated_balance')),
			unapplied: sum_money(ctx.t('reports.payables.unapplied')),
			credit: sum_money(ctx.t('reports.aging.credit')),
			overpaid: sum_money(ctx.t('reports.aging.overpaid'))
		}}
		on_open={(row) => {
			if (row.invoice) open_record('transactions', row.invoice);
			else if (row.order) open_record('orders', row.order);
		}}
		toolbar={{
			title: supplier?.name ?? false,
			description: about,
			new: false,
			export: true,

			actions:
				entryRows.length > 0
					? [
							{
								icon: 'lucide:file-spreadsheet',
								name: ctx.t('reports.export_all'),
								run: () => downloadXlsx('ap-aging-entries', day.today, columns, entryRows)
							}
						]
					: []
		}}
	>
		{#snippet empty()}
			<ListState {ctx} {failure} loading={!entries} title={ctx.t('reports.payables.empty')} />
		{/snippet}
	</Table>
{/snippet}

<Stack size="fill" gap="sm">
	<ReportScope label={ctx.t('reports.scope.filters')}>
		{@render scope?.()}{@render controls()}
	</ReportScope>
	<ReportTotals
		rows={failure === null ? totals : null}
		labels={(['payable', 'overdue', 'prepaid'] as const).map((field) =>
			ctx.t(`reports.payables.${field}`)
		)}
	/>
	<Bound size="fill" min_height="18rem">
		<Tabs
			level={2}
			value={view}
			on_value_change={(next) => {
				view = next === 'entries' ? 'entries' : 'suppliers';
				supplier = null;
			}}
			tabs={[
				{ name: 'suppliers', title: ctx.t('reports.payables.suppliers'), body: suppliersTab },
				{ name: 'entries', title: ctx.t('reports.aging.entries'), body: entriesTab }
			]}
		/>
	</Bound>
</Stack>
