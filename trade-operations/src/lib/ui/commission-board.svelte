<script lang="ts">
	// A month's commission, one row a salesperson: everyone the reader's policies let them see.
	import type { Snippet } from 'svelte';
	import type { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Badge, Show, Table, type Col, type Kind } from '@norbital-ai/ui';
	import { Bound, Inline } from '@norbital-ai/ui/layout';
	import { commissionReport } from '../commission-report.svelte.js';
	import { PAID_WITHIN_DAYS, type CommissionRow } from '../monthly-commission.js';
	import { downloadXlsx } from '../xlsx.js';
	import ListState from './list-state.svelte';

	let {
		ctx,
		period: month,
		scope
	}: {
		ctx: PageContext;
		period: PlainDate;
		/** The month's picker, at the end of the table's toolbar. */
		scope?: Snippet;
	} = $props();
	const report = commissionReport(
		ctx,
		() => month,
		() => true
	);
	const moneyKind: Kind = { kind: 'money', currency: 'currency' };
	const columns = $derived<readonly Col<CommissionRow>[]>([
		{ field: 'owner_name', label: ctx.t('reports.trade.staff.sales') },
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

<Bound size="fill" min_height="18rem">
	<!-- the table stays while a month loads or fails, so the month picked in its toolbar never leaves -->
	<Table
		{ctx}
		of={report.rows ?? []}
		key="monthly_commission"
		{columns}
		toolbar={{
			title: ctx.t('component.commission'),
			description: ctx.t('reports.commission.rule', { days: PAID_WITHIN_DAYS }),
			new: false,
			...(scope ? { trailing: scope } : {}),
			actions: report.rows?.length
				? [
						{
							icon: 'lucide:file-spreadsheet',
							name: ctx.t('component.export_xlsx'),
							run: () =>
								downloadXlsx(
									'commission',
									report.period.slice(0, 7),
									[
										...columns,
										{
											field: 'unresolved',
											label: ctx.t('reports.commission.left_out'),
											kind: { kind: 'int' }
										}
									],
									report.rows ?? []
								)
						}
					]
				: []
		}}
	>
		{#snippet empty()}
			<ListState
				{ctx}
				failure={report.failed ? ctx.t('errors.commission_incomplete') : null}
				loading={!report.rows}
				title={ctx.t('reports.commission.empty')}
			/>
		{/snippet}
	</Table>
</Bound>
