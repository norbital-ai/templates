<script lang="ts">
	// One order's clear verdict & impact analysis:
	// 1. Can this order be placed? (daily selling limit & customer credit check)
	// 2. Own stock projection (shortage vs covered)
	// 3. Downstream impact on other deliveries (counts only for colleagues' orders, never leaking details)
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Badge, Table, format, type Col } from '@norbital-ai/ui';
	import { Bound, Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import type { OrderCreditWarning } from '../../../service/credit_release/+service.js';
	import type { ImpactRow, OrderImpact } from '../../../lib/order-impact.svelte.js';
	import { sellingLimit, type SellingNow } from '../../../lib/selling-limit.svelte.js';
	import ListState from '../../../lib/ui/list-state.svelte';
	import Quantity from '../../../lib/ui/quantity.svelte';

	/** `impact`: what `orderImpact` worked out, live. */
	let {
		ctx,
		impact,
		selling = null,
		credit = null
	}: {
		ctx: PageContext;
		impact: OrderImpact;
		selling?: SellingNow | null;
		credit?: OrderCreditWarning | null;
	} = $props();

	const limit = sellingLimit(ctx, () => selling);
	const rows = $derived(impact.rows);
	const summary = $derived(impact.summary);
	const text = { kind: 'text', optional: true } as const;

	const eligibility = $derived.by(
		(): {
			readonly tone: 'success' | 'warning' | 'destructive';
			readonly text: string;
		} | null => {
			if (impact.buys) return null;
			if (limit.over) {
				return {
					tone: 'destructive',
					text: ctx.t('cover.impact.verdict.limit_blocked', {
						...limit.over,
						day: format({ kind: 'date' }, limit.over.day, { locale: ctx.locale })
					})
				};
			}
			if (credit?.held) {
				return { tone: 'destructive', text: ctx.t('component.order_credit_hold') };
			}
			if (credit?.currentOver !== null && credit?.currentOver !== undefined) {
				return { tone: 'warning', text: ctx.t('cover.impact.verdict.credit_over') };
			}
			if (credit?.projectedOver !== null && credit?.projectedOver !== undefined) {
				return { tone: 'warning', text: ctx.t('cover.impact.verdict.credit_projected') };
			}
			return { tone: 'success', text: ctx.t('cover.impact.verdict.can_place') };
		}
	);

	const projectionVerdict = $derived.by(
		(): {
			readonly tone: 'success' | 'warning' | 'destructive' | 'outline';
			readonly text: string;
		} | null => {
			if (!summary) return null;
			if (summary.ownTotal === 0) {
				if (summary.hasUncounted) {
					return { tone: 'warning', text: ctx.t('cover.impact.verdict.uncounted') };
				}
				return null;
			}
			if (summary.ownShort > 0) {
				return {
					tone: 'destructive',
					text: ctx.t('cover.impact.verdict.own_short', {
						short: summary.ownShort,
						total: summary.ownTotal
					})
				};
			}
			return {
				tone: 'success',
				text: ctx.t('cover.impact.verdict.own_covered', { total: summary.ownTotal })
			};
		}
	);

	const downstreamVerdict = $derived.by(
		(): {
			readonly tone: 'success' | 'destructive' | 'info';
			readonly text: string;
		} | null => {
			if (!summary) return null;
			if (summary.downstreamShortCount > 0) {
				return {
					tone: 'destructive',
					text: ctx.t('cover.impact.makes_short', { count: summary.downstreamShortCount })
				};
			}
			if (summary.downstreamCoveredCount > 0) {
				return {
					tone: 'info',
					text: ctx.t('cover.impact.covers', { count: summary.downstreamCoveredCount })
				};
			}
			return { tone: 'success', text: ctx.t('cover.impact.nobody') };
		}
	);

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

<Stack size="fill" gap="sm">
	{#if eligibility || projectionVerdict || downstreamVerdict}
		<Surface tone="subtle" padding="sm" radius="control">
			<Inline align="center" gap="sm" class="flex-wrap">
				{#if eligibility}
					<Badge variant={eligibility.tone}>{eligibility.text}</Badge>
				{/if}
				{#if projectionVerdict}
					<Badge variant={projectionVerdict.tone}>{projectionVerdict.text}</Badge>
				{/if}
				{#if downstreamVerdict}
					<Badge variant={downstreamVerdict.tone}>{downstreamVerdict.text}</Badge>
				{/if}
			</Inline>
		</Surface>
	{/if}
	<Bound size="fill" min_height="14rem">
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
	</Bound>
</Stack>
