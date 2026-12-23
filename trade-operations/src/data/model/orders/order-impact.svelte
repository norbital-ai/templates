<script lang="ts">
	// One order against the others, as `orderImpact` works it out: its own deliveries, those it makes short, and those a
	// purchase covers.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Badge, Table, type Col } from '@norbital-ai/ui';
	import type { ImpactRow, OrderImpact } from '../../../lib/order-impact.svelte.js';
	import ListState from '../../../lib/ui/list-state.svelte';
	import Quantity from '../../../lib/ui/quantity.svelte';

	/** `impact`: what `orderImpact` worked out, live. */
	let { ctx, impact }: { ctx: PageContext; impact: OrderImpact } = $props();

	const rows = $derived(impact.rows);
	const text = { kind: 'text', optional: true } as const;
	// what decides comes first and stays in view: which product, its status, and what that was without this order
	const columns = $derived<readonly Col<ImpactRow>[]>([
		{ field: 'name', label: ctx.t('cover.column.order'), kind: text, width: 168 },
		{ field: 'product', label: ctx.t('cover.column.product'), kind: text, width: 124 },
		{
			field: 'answer',
			card_label: ctx.t('cover.answer.label'),
			label: ctx.t('cover.answer.label'),
			kind: text,
			cell: answerCell,
			width: 212
		},
		{ field: 'was', hide: 'narrow', label: ctx.t('cover.impact.was'), kind: text, width: 208 },
		{
			field: 'date',
			label: ctx.t('cover.column.date'),
			kind: { kind: 'date', optional: true },
			width: 106
		},
		{
			field: 'quantity',
			label: ctx.t('cover.column.quantity'),
			kind: { kind: 'decimal', scale: 3, optional: true },
			align: 'end',
			cell: quantityCell
		},
		{
			field: 'left',
			label: ctx.t('stock.forecast.col_left'),
			kind: { kind: 'decimal', scale: 3, optional: true },
			align: 'end',
			cell: quantityCell
		},
		{ field: 'owner', hide: 'narrow', label: ctx.t('cover.column.owner'), kind: text }
	]);
</script>

{#snippet quantityCell({ row, value }: { row: ImpactRow; value: string | null | undefined })}
	<Quantity {ctx} {value} unit={row.unit} />
{/snippet}
{#snippet answerCell({ row }: { row: ImpactRow })}
	<Badge inline variant={row.tone}>{row.answer}</Badge>
{/snippet}
<Table
	{ctx}
	of={rows ?? []}
	key="order_impact"
	{columns}
	toolbar={{ title: impact.outcome, description: impact.basis, new: false }}
>
	{#snippet empty()}
		<ListState
			{ctx}
			failure={impact.failure}
			loading={!rows}
			title={ctx.t(
				impact.uncounted.has('no_date')
					? 'cover.impact.undated'
					: impact.uncounted.has('passed')
						? 'cover.impact.passed'
						: impact.saved
							? 'cover.empty'
							: impact.buys
								? 'cover.impact.covers_none'
								: 'cover.impact.empty'
			)}
		/>
	{/snippet}
</Table>
