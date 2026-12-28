<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { format, RecordShell, Table, type RecordView } from '@norbital-ai/ui';
	import { Stack } from '@norbital-ai/ui/layout';
	import ReportTotals from '../../../../lib/ui/report-totals.svelte';

	let { view, ctx }: { view: RecordView<'commission_statements'>; ctx: PageContext } = $props();

	const statement = $derived(view.mode === 'create' ? null : view.record);
	/** How it comes to what it pays, in the order it is added up; what is not part of it stays out. */
	const figures = $derived.by(() => {
		if (statement === null) return null;
		const { currency } = statement;
		const some = (amount: string) => Number(amount) !== 0;
		return [
			{
				key: currency,
				figures: (
					[
						'earned',
						'adjustments',
						...(some(statement.carried_in) ? (['carried_in'] as const) : []),
						'amount',
						...(some(statement.carried_out) ? (['carried_out'] as const) : []),
						...(some(statement.to_recover) ? (['to_recover'] as const) : [])
					] as const
				).map((name) => ({
					label: ctx.t(`models.commission_statements.fields.${name}`),
					value: format({ kind: 'money' }, statement[name], { locale: ctx.locale, currency })
				}))
			}
		];
	});
</script>

{#snippet spreadCell({ value }: { value: unknown })}
	{#if value == null || value === ''}
		<span class="text-muted-foreground">—</span>
	{:else}
		<span class="tabular-nums">
			{format({ kind: 'decimal', scale: 2 }, String(value), { locale: ctx.locale })}
		</span>
	{/if}
{/snippet}

<RecordShell
	{ctx}
	of="commission_statements"
	mode={view.mode}
	{...statement === null
		? { values: view.mode === 'create' ? view.values : {} }
		: { id: statement.id }}
	subtitle={['run', 'currency']}
>
	{#if statement !== null}
		<Stack size="fill" gap="md">
			<ReportTotals rows={figures} labels={[]} />
			<Table
				{ctx}
				of="commission_lines"
				key="statement_lines"
				hidden_where={{ statement: { eq: statement.id } }}
				group_by="status"
				order_by={[{ status: 'asc' }, { period: 'desc' }, { received_on: 'desc' }]}
				page_size={50}
				columns={[
					{ field: 'reference', width: 164 },
					{ field: 'order', width: 120 },
					{ field: 'received', width: 112 },
					{ field: 'due_on', width: 92 },
					{ field: 'received_on', width: 92 },
					{ field: 'amount', width: 96 },
					{ field: 'spread', width: 92, align: 'end', cell: spreadCell },
					{ field: 'product', width: 128 },
					{ field: 'reason', width: 236 },
					{ field: 'paid_before', width: 100 },
					{ field: 'period', width: 96 }
				]}
				toolbar={{ new: false, delete: false }}
			/>
		</Stack>
	{/if}
</RecordShell>
