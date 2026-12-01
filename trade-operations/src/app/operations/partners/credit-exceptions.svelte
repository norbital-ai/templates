<script lang="ts">
	// Credit control: customers held in Kingdee or over their credit limit, and credit releases auto-generated from
	// Kingdee sync as the approval vehicle for permanent limit increases or one-off releases.
	// Overdue invoice aging lives in Reports -> Receivables aging (AR).
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		EmptyState,
		Show,
		Table,
		TableSkeleton,
		Tabs,
		label,
		open_record,
		type Col,
		type Kind
	} from '@norbital-ai/ui';
	import { Cover, Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import { creditExceptions, creditRead, creditTotals } from '../../../lib/reports.js';
	import { downloadXlsx } from '../../../lib/xlsx.js';

	let { ctx }: { ctx: PageContext } = $props();
	const day = ctx.clock('day');
	const hasSnapshots = $derived(Boolean(ctx.catalog?.credit_snapshots));
	const hasReleases = $derived(Boolean(ctx.catalog?.credit_releases));
	const commercialReleases = $derived(ctx.catalog?.credit_releases?.output === undefined);
	const credit = $derived(hasSnapshots ? ctx.query(creditRead) : null);
	const exceptions = $derived(
		!hasSnapshots
			? { customers: [], invoices: [] }
			: credit?.current
				? creditExceptions(credit.current.credit_snapshots.rows, [], day.today)
				: null
	);
	const rows = $derived(
		exceptions?.customers.map((row) => ({
			...row,
			reasons: row.reasons.map((reason) => ctx.t(`reports.credit.${reason}`))
		})) ?? null
	);
	const openReleases = $derived(
		hasReleases
			? ctx.query({
					credit_releases: {
						...(commercialReleases ? {} : { output: 'logistics' as const }),
						where: { source_status: { in: ['blocked', 'bypassed'] } },
						fields: ['source_status'],
						limit: 500
					}
				})
			: null
	);
	const releaseAlertCount = $derived(openReleases?.current?.credit_releases.rows.length ?? 0);
	let chosenView = $state<'releases' | 'customers' | null>(null);
	const view = $derived<'releases' | 'customers'>(
		chosenView &&
			((chosenView === 'releases' && hasReleases) || (chosenView === 'customers' && hasSnapshots))
			? chosenView
			: hasReleases && releaseAlertCount > 0
				? 'releases'
				: hasSnapshots
					? 'customers'
					: 'releases'
	);
	const totals = $derived(
		hasSnapshots
			? creditTotals(rows ?? []).map((total) => ({
					...total,
					figures: total.figures.filter((figure) => figure.field !== 'overdue')
				}))
			: []
	);
	const moneyKind: Kind = { kind: 'money', currency: 'currency', optional: true };
	const releaseColumns = $derived(
		commercialReleases
			? ([
					'bill_number',
					'party',
					'order',
					'source_status',
					'approval_status',
					'bill_amount',
					'credit_limit',
					'credit_used',
					'over_limit',
					'overdue_days',
					'route',
					'temp_bump_status',
					'temp_bump_amount',
					'temp_bump_days',
					'proposed_limit',
					'released_by',
					'observed_at'
				] as const)
			: ([
					'bill_number',
					'party',
					'order',
					'source_status',
					'approval_status',
					'route',
					'released_by',
					'observed_at'
				] as const)
	);
</script>

{#snippet reasons({ row }: { row: NonNullable<typeof rows>[number] })}
	<Inline as="span" gap="xs">
		{#each row.reasons as reason (reason)}<Badge variant="outline">{reason}</Badge>{/each}
	</Inline>
{/snippet}
{#snippet summary()}
	<Stack gap="sm">
		{#each totals as total (total.currency)}
			<Grid as="dl" gap="sm" tracks="repeat(auto-fit,minmax(9rem,1fr))">
				<div>
					<dt class="text-meta">{ctx.t('reports.aging.customers')}</dt>
					<dd class="text-heading tabular-nums">{total.customers}</dd>
				</div>
				{#each total.figures as figure (figure.field)}
					<div>
						<dt class="text-meta">{ctx.t(`reports.credit.${figure.field}`)}</dt>
						<dd class="text-heading tabular-nums">
							<Show {ctx} kind={moneyKind} value={figure.value} row={total} />
						</dd>
					</div>
				{/each}
			</Grid>
		{/each}
	</Stack>
{/snippet}
{#snippet customersTab()}
	{@const list = rows ?? []}
	{@const columns: readonly Col<(typeof list)[number]>[] = [
		{ field: 'party_name', label: label(ctx, 'orders', 'party_name') },
		{ field: 'reasons', label: ctx.t('reports.credit.reasons'), cell: reasons },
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
		{ field: 'over_limit', label: ctx.t('reports.credit.over_limit'), kind: moneyKind, align: 'end' }
	]}
	<Table
		{ctx}
		layout="grid"
		of={list}
		key="credit_exceptions"
		{columns}
		on_open={(row) => {
			if (row.party_id) open_record('parties', row.party_id);
		}}
		toolbar={{
			title: ctx.t('component.credit_exceptions'),
			description: ctx.t('reports.credit.scope'),
			new: false,
			actions:
				list.length > 0
					? [
							{
								icon: 'lucide:file-spreadsheet',
								name: ctx.t('component.export_xlsx'),
								run: () =>
									downloadXlsx(
										'credit-exceptions',
										day.today,
										columns,
										list.map((row) => ({ ...row, reasons: row.reasons.join(', ') }))
									)
							}
						]
					: []
		}}
	>
		{#snippet empty()}<EmptyState title={ctx.t('reports.credit.empty')} />{/snippet}
	</Table>
{/snippet}

{#snippet releasesTab()}
	<Table
		{ctx}
		layout="grid"
		of="credit_releases"
		columns={releaseColumns}
		toolbar={{
			title: ctx.t('reports.credit.releases'),
			description: ctx.t('reports.credit.releases_scope'),
			new: false
		}}
	>
		{#snippet empty()}<EmptyState title={ctx.t('reports.credit.releases_empty')} />{/snippet}
	</Table>
{/snippet}

<Cover size="fill" min_height="18rem" gap="sm" {...totals.length > 0 ? { top: summary } : {}}>
	{#if credit?.error}<EmptyState tone="danger" title={credit.error.message} />
	{:else if hasSnapshots && !rows}
		<div aria-busy="true" aria-label={ctx.t('component.reports_loading')}><TableSkeleton /></div>
	{:else}
		<Tabs
			value={view}
			on_value_change={(next) => {
				chosenView = next === 'releases' ? 'releases' : 'customers';
			}}
			tabs={[
				...(hasSnapshots
					? [{ name: 'customers', title: ctx.t('reports.aging.customers'), body: customersTab }]
					: []),
				...(hasReleases
					? [
							{
								name: 'releases',
								title:
									releaseAlertCount > 0
										? `${ctx.t('reports.credit.releases')} (${releaseAlertCount})`
										: ctx.t('reports.credit.releases'),
								body: releasesTab
							}
						]
					: [])
			]}
		/>
	{/if}
</Cover>
