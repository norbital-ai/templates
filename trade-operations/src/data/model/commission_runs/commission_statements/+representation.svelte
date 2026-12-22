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
					'reference',
					'order',
					'received',
					'received_on',
					'days_to_pay',
					'amount',
					'spread',
					'product',
					'reason',
					'paid_before',
					'period'
				]}
				toolbar={{ new: false, delete: false }}
			/>
		</Stack>
	{/if}
</RecordShell>
