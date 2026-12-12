<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Effect } from 'effect';
	import { EmptyState, Table, TableSkeleton, label, open_record, type Col } from '@norbital-ai/ui';
	import { estimateRead, readEstimates } from '../../../lib/monthly-commission.js';
	import {
		cachedReport,
		createReportCache,
		watermarkOf
	} from '../../../lib/report-cache.svelte.js';
	let {
		ctx,
		period,
		drafts,
		trailing
	}: { ctx: PageContext; period: PlainDate; drafts: boolean; trailing: Snippet | undefined } =
		$props();
	const request = $derived(estimateRead(period, drafts));
	const first = $derived(ctx.query(request));
	type Estimates = Effect.Success<ReturnType<typeof readEstimates>>;
	const state = cachedReport(createReportCache<Estimates>(2), {
		key: () => (first.current ? `${period}:${drafts}` : null),
		watermark: () => watermarkOf(first.current),
		load: () => (first.current ? readEstimates(ctx, request, first.current) : Effect.succeed([]))
	});
	const rows = $derived(
		state.current?.map((row) => ({
			...row,
			reason: row.issue
				? ctx.t(`reports.commission.${row.issue}`)
				: row.amount === null
					? '—'
					: ctx.t('reports.commission.estimate')
		}))
	);
</script>

{#if state.error || first.error}
	<EmptyState
		tone="danger"
		title={first.error?.message ??
			(state.error instanceof Error
				? state.error.message
				: ctx.t('reports.commission.expression_error'))}
	/>
{:else if rows}
	{@const columns:readonly Col<(typeof rows)[number]>[]=[
 {field:'number',label:ctx.t('models.orders.singular')},
 {field:'ordered_on',label:label(ctx,'orders','ordered_on'),kind:{kind:'date'}},
 {field:'amount',label:ctx.t('reports.commission.estimate'),kind:{kind:'money',currency:'currency',optional:true},align:'end'},
 {field:'reason',label:label(ctx,'orders','status')}
]}
	<Table
		{ctx}
		layout="grid"
		of={rows}
		key="order_estimates"
		{columns}
		on_open={(row) => open_record('orders', row.id)}
		toolbar={{ title: false, description: false, new: false, ...(trailing ? { trailing } : {}) }}
	>
		{#snippet empty()}<EmptyState title={ctx.t('reports.commission.empty_estimates')} />{/snippet}
	</Table>
{:else}
	<TableSkeleton />
{/if}
