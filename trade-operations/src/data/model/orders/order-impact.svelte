<script lang="ts">
	// One order's clear verdict & impact analysis:
	// 1. Can this order be placed? (daily selling limit & customer credit check)
	// 2. Own stock projection (shortage vs covered)
	// 3. Downstream impact on other deliveries:
	//    - Regular users: informative counts & anonymized rows only (never leaking colleagues' orders or owners)
	//    - Approving managers/admins: full detail including clickable order numbers, warehouses, owners, and reduced-cushion rows
	import { Badge, EmptyState, Table, format, type Col } from '@norbital-ai/ui';
	import { Bound, Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import type { OrderCreditWarning } from '../../../service/credit_release/+service.js';
	import type { StockViewerCtx } from '../../../lib/cover.js';
	import type {
		AnonymizedImpactRow,
		ManagerImpactRow,
		OrderImpact
	} from '../../../lib/order-impact.svelte.js';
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
		ctx: StockViewerCtx;
		impact: OrderImpact;
		selling?: SellingNow | null;
		credit?: OrderCreditWarning | null;
	} = $props();

	const limit = sellingLimit(ctx, () => selling);
	const state = $derived(impact.state);
	const summary = $derived(state.kind === 'ready' ? state.summary : null);
	const managerCtx = $derived(ctx.for('manager'));
	const text = { kind: 'text', optional: true } as const;

	const eligibility = $derived.by(
		(): {
			readonly tone: 'success' | 'warning' | 'destructive';
			readonly text: string;
		} | null => {
			if (state.kind !== 'ready' || impact.buys) return null;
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

	const cushionVerdict = $derived(
		impact.fullDetail && summary && summary.downstreamLessCount > 0
			? ctx.t('cover.impact.less_cushion', { count: summary.downstreamLessCount })
			: null
	);

	// what decides comes first and stays in view: which order/product/warehouse, its status, and what that was without this order
	const sharedColumns = $derived<readonly Col<AnonymizedImpactRow>[]>([
		{ field: 'product', label: ctx.t('cover.column.product'), kind: text, width: 124 },
		{
			field: 'warehouse',
			hide: 'narrow',
			label: ctx.t('models.orders.fields.warehouse'),
			kind: text,
			width: 124
		},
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
		}
	]);

	const anonymizedColumns = $derived<readonly Col<AnonymizedImpactRow>[]>([
		{ field: 'name', label: ctx.t('cover.column.order'), kind: text, width: 168 },
		...sharedColumns
	]);

	const managerColumns = $derived<readonly Col<ManagerImpactRow>[]>([
		{
			field: 'name',
			label: ctx.t('cover.column.order'),
			kind: text,
			width: 168,
			cell: managerOrderCell
		},
		...sharedColumns,
		{
			field: 'owner',
			hide: 'narrow',
			label: ctx.t('cover.column.owner'),
			kind: text
		}
	]);
</script>

{#snippet managerOrderCell({ row }: { row: ManagerImpactRow })}
	{#if row.orderId && managerCtx !== null}
		<button
			type="button"
			class="font-medium underline decoration-dotted underline-offset-2 hover:text-brand"
			onclick={(event) => {
				event.stopPropagation();
				if (row.orderId) managerCtx.open('orders', row.orderId);
			}}
		>
			{row.name}
		</button>
	{:else}
		<span>{row.name}</span>
	{/if}
{/snippet}
{#snippet quantityCell({
	row,
	value
}: {
	row: AnonymizedImpactRow;
	value: string | null | undefined;
})}
	<Quantity {ctx} {value} unit={row.unit} />
{/snippet}
{#snippet answerCell({ row }: { row: AnonymizedImpactRow })}
	<Badge inline variant={row.tone}>{row.answer}</Badge>
{/snippet}
{#snippet emptyImpact()}
	<ListState
		{ctx}
		failure={state.kind === 'error' ? state.message : null}
		loading={state.kind === 'loading'}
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

{#if state.kind === 'incomplete' || state.kind === 'idle'}
	<Bound size="fill" min_height="14rem">
		<EmptyState
			size="fill"
			title={ctx.t('cover.impact.incomplete_title')}
			hint={ctx.t('cover.impact.empty')}
		/>
	</Bound>
{:else}
	<Stack size="fill" gap="sm">
		{#if eligibility || projectionVerdict || downstreamVerdict || cushionVerdict}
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
					{#if cushionVerdict}
						<Badge variant="warning">{cushionVerdict}</Badge>
					{/if}
				</Inline>
			</Surface>
		{/if}
		<Bound size="fill" min_height="14rem">
			{#if state.kind === 'ready' && state.detail === 'manager'}
				{@const readyManager = state}
				<Table
					ctx={readyManager.ctx}
					of={readyManager.rows}
					key="order_impact"
					columns={managerColumns}
					on_open={(row: ManagerImpactRow) => {
						if (row.orderId) readyManager.ctx.open('orders', row.orderId);
					}}
					toolbar={{
						title: impact.outcome,
						description: impact.basis,
						new: false
					}}
					empty={emptyImpact}
				/>
			{:else}
				<Table
					{ctx}
					of={state.kind === 'ready' ? state.rows : []}
					key="order_impact"
					columns={anonymizedColumns}
					toolbar={{
						title: state.kind === 'ready' ? impact.outcome : ctx.t('cover.impact.tab'),
						description: impact.basis,
						new: false
					}}
					empty={emptyImpact}
				/>
			{/if}
		</Bound>
	</Stack>
{/if}
