<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Effect } from 'effect';
	import {
		Badge,
		EmptyState,
		Show,
		Table,
		TableSkeleton,
		label,
		type Col,
		type Kind
	} from '@norbital-ai/ui';
	import { Bound, Inline } from '@norbital-ai/ui/layout';
	import ReportScope from './report-scope.svelte';
	import { cachedReport, viewerCacheKey, watermarkOf } from '../../../lib/report-cache.svelte.js';
	import { commissionBoardCache } from '../../../lib/report-caches.js';
	import {
		commissionRead,
		monthOf,
		PAID_WITHIN_DAYS,
		readCommission,
		type CommissionRow
	} from '../../../lib/monthly-commission.js';
	import { downloadXlsx } from '../../../lib/xlsx.js';

	let {
		ctx,
		period: month,
		scope
	}: { ctx: PageContext; period: PlainDate; scope?: Snippet } = $props();
	const period = $derived(monthOf(month));
	const commercial = $derived(ctx.catalog?.source_sales_lines?.output === 'commercial');
	const request = $derived(commissionRead(period, commercial));
	const first = $derived(ctx.query(request));
	const state = cachedReport(commissionBoardCache, {
		key: () => (first.current ? `commission:${viewerCacheKey(ctx)}:${period}` : null),
		watermark: () => watermarkOf(first.current),
		load: () =>
			first.current
				? readCommission(ctx, request, first.current, period, commercial)
				: Effect.succeed([])
	});
	const moneyKind: Kind = { kind: 'money', currency: 'currency' };
	const columns = $derived<readonly Col<CommissionRow>[]>([
		{ field: 'owner_name', label: label(ctx, 'orders', 'owner_name') },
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
			kind: moneyKind,
			align: 'end',
			cell: amountCell
		}
	]);
</script>

{#snippet amountCell({ row }: { row: CommissionRow })}
	<Inline align="center" justify="end" gap="xs">
		{#if row.unresolved > 0}
			<Badge variant="warning">
				{ctx.t('reports.commission.unresolved', { count: row.unresolved })}
			</Badge>
		{/if}
		<span class="font-medium tabular-nums">
			<Show {ctx} kind={moneyKind} value={row.amount} {row} />
		</span>
	</Inline>
{/snippet}

<ReportScope label={ctx.t('reports.scope.filters')}>{@render scope?.()}</ReportScope>
<Bound size="fill" min_height="18rem">
	{#if state.error || first.error}
		<EmptyState tone="danger" title={ctx.t('errors.commission_incomplete')} />
	{:else if state.current}
		{@const rows = state.current}
		<Table
			{ctx}
			of={rows}
			key="monthly_commission"
			{columns}
			toolbar={{
				title: ctx.t('component.commission'),
				description: ctx.t('reports.commission.rule', { days: PAID_WITHIN_DAYS }),
				new: false,
				actions:
					rows.length > 0
						? [
								{
									icon: 'lucide:file-spreadsheet',
									name: ctx.t('component.export_xlsx'),
									run: () => downloadXlsx('commission', period, columns, rows)
								}
							]
						: []
			}}
		>
			{#snippet empty()}
				<EmptyState title={ctx.t('reports.commission.empty')} />
			{/snippet}
		</Table>
	{:else}
		<TableSkeleton />
	{/if}
</Bound>
