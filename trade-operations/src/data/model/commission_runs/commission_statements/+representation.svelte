<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { format, RecordShell, Table } from '@norbital-ai/ui';
	import { Stack } from '@norbital-ai/ui/layout';
	import ReportTotals from '../../../../lib/ui/report-totals.svelte';

	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'commission_statements'>;
		ctx: ModelPageContext<'commission_statements'>;
	} = $props();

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
	const formatSpread = (value: unknown): string => {
		const num = Number(value);
		if (!Number.isFinite(num)) return String(value);
		const rounded = Math.round(num * 100) / 100;
		const normalized = Object.is(rounded, -0) ? 0 : rounded;
		return format({ kind: 'decimal', scale: 2 }, normalized.toFixed(2), { locale: ctx.locale });
	};
</script>

{#snippet spreadCell({ value }: { value: unknown })}
	{#if value == null || value === ''}
		<span class="text-muted-foreground">—</span>
	{:else}
		<span class="tabular-nums">{formatSpread(value)}</span>
	{/if}
{/snippet}

{#snippet statementSummary()}
	<ReportTotals rows={figures} labels={[]} />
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
			<Table
				{ctx}
				of="commission_lines"
				key="statement_lines"
				hidden_where={{ statement: { eq: statement.id } }}
				group_by="status"
				order_by={[{ status: 'asc' }, { period: 'desc' }, { received_on: 'desc' }]}
				page_size={50}
				columns={[
					{ field: 'reference', width: 148 },
					{ field: 'order', width: 136 },
					{ field: 'received', width: 112 },
					{ field: 'due_on', width: 96 },
					{ field: 'received_on', width: 96 },
					{ field: 'amount', width: 96 },
					{ field: 'spread', width: 110, align: 'end', cell: spreadCell },
					{ field: 'product', width: 120 },
					{ field: 'reason', width: 228 },
					{ field: 'paid_before', width: 100 },
					{ field: 'period', width: 96 }
				]}
				summary={statementSummary}
				toolbar={{
					title: ctx.t('models.commission_lines.label'),
					new: false,
					delete: false
				}}
			/>
		</Stack>
	{/if}
</RecordShell>
