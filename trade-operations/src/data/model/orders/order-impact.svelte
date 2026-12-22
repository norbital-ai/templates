<script lang="ts">
	// One sales order against the others, as `orderImpact` works it out: its own deliveries, and those it makes short.
	import type { Snippet } from 'svelte';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Badge, Table, type Col } from '@norbital-ai/ui';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { PICKED_ROW, reservationActions, type ReservationKind } from '../../../lib/cover.js';
	import type { ProductStock } from '../../../lib/stock-availability.js';
	import type { ImpactRow, OrderImpact } from '../../../lib/order-impact.svelte.js';
	import DeliveryActions from '../../../lib/ui/delivery-actions.svelte';
	import ListState from '../../../lib/ui/list-state.svelte';
	import OverlayFailure from '../../../lib/ui/overlay-failure.svelte';
	import Quantity from '../../../lib/ui/quantity.svelte';
	import type { ReservationIntent } from '../../../lib/ui/reservation-dialog.svelte';

	let {
		ctx,
		impact,
		on_bar
	}: {
		ctx: PageContext;
		/** What `orderImpact` worked out, live. */
		impact: OrderImpact;
		/** Given the picked row's actions for the foot of the sheet; without it they stand under the table. */
		on_bar?: (bar: Snippet | null) => void;
	} = $props();

	const actorId = $derived(ctx.actor?.kind === 'member' ? ctx.actor.id : null);
	const rows = $derived(impact.rows);
	let intent = $state<{
		readonly product: ProductStock;
		readonly intent: ReservationIntent;
	} | null>(null);
	// the reservation dialog loads when one is first opened
	const reservationDialog = () => import('../../../lib/ui/reservation-dialog.svelte');

	const actionsOf = (row: ImpactRow) => {
		const source = impact.sourceOf(row.$id);
		return row.part === 'own' && source
			? reservationActions(source.delivery, actorId, source.product.projection.deliveries).map(
					(kind) => ({
						product: source.product,
						intent: { kind, delivery: source.delivery }
					})
				)
			: [];
	};
	const text = { kind: 'text', optional: true } as const;
	/** The row whose actions stand at the foot of the sheet. */
	let pickedId = $state<string | null>(null);
	const picked = $derived(rows?.find((row) => row.$id === pickedId) ?? null);
	const act = (row: ImpactRow, kind: ReservationKind) => {
		intent = actionsOf(row).find((action) => action.intent.kind === kind) ?? null;
	};
	const bar = $derived(picked && actionsOf(picked).length > 0 ? pickedBar : null);
	watch(
		() => bar,
		(shown) => {
			on_bar?.(shown);
			return () => on_bar?.(null);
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
{#snippet rowActions(row: ImpactRow)}
	{#if pickedId !== row.$id}
		<DeliveryActions
			{ctx}
			kinds={actionsOf(row).map(({ intent }) => intent.kind)}
			on_act={(kind) => act(row, kind)}
		/>
	{/if}
{/snippet}
{#snippet pickedBar()}
	{#if picked}
		{@const row = picked}
		<DeliveryActions
			{ctx}
			name={[row.name, row.product].join(' · ')}
			kinds={actionsOf(row).map(({ intent }) => intent.kind)}
			on_act={(kind) => act(row, kind)}
		/>
	{/if}
{/snippet}
<Table
	{ctx}
	of={rows ?? []}
	key="order_impact"
	{columns}
	{...impact.saved
		? {
				on_open: (row: ImpactRow) => {
					if (actionsOf(row).length > 0) pickedId = pickedId === row.$id ? null : row.$id;
				},
				row_class: (row: ImpactRow) => (row.$id === pickedId ? PICKED_ROW : undefined),
				row_trailing: rowActions
			}
		: {}}
	toolbar={{ title: impact.outcome, description: ctx.t('cover.impact.live'), new: false }}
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
							: 'cover.impact.empty'
			)}
		/>
	{/snippet}
</Table>
{#if bar && !on_bar}<div class="border-t border-border pt-2">{@render bar()}</div>{/if}
{#if intent}
	{@const opened = intent}
	{#await reservationDialog() then { default: ReservationDialog }}
		<ReservationDialog
			{ctx}
			product={opened.product}
			intent={opened.intent}
			on_close={() => (intent = null)}
		/>
	{:catch failure}
		<OverlayFailure
			{ctx}
			title={ctx.t(`cover.dialog.${opened.intent.kind}_title`)}
			{failure}
			on_close={() => (intent = null)}
		/>
	{/await}
{/if}
