<script lang="ts">
	// One product on a day that has passed: every line planned for it, with what came of it and when its goods last moved.
	import type { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { Snippet } from 'svelte';
	import { Badge, Table, open_record, type Col } from '@norbital-ai/ui';
	import { pastLinesFor } from '../../../lib/cover.js';
	import { lastMovedOn, outcomeOf } from '../../../lib/past-orders.js';
	import { addDays } from '../../../lib/quantities.js';
	import type { ProductStock } from '../../../lib/stock-availability.js';
	import ListState from '../../../lib/ui/list-state.svelte';
	import Quantity from '../../../lib/ui/quantity.svelte';
	import { displayUnit, qtyToDisplay } from '../../../lib/unit-display.js';

	let {
		ctx,
		product,
		on,
		controls,
		on_leave
	}: {
		ctx: PageContext;
		product: ProductStock['$id'];
		on: PlainDate;
		/** The picked day, which lets go of it. */
		controls: Snippet;
		/** Before an order opens. */
		on_leave: () => void;
	} = $props();

	const day = ctx.clock('day');
	const read = $derived(pastLinesFor(ctx, day.today, { from: on, until: addDays(on, 1) }, product));
	// the papers name prices, so whoever reads no prices sees what became of a line without the day
	const dated = $derived(ctx.catalog?.transactions?.fields?.items !== undefined);
	const orders = $derived([
		...new Set(read.current?.order_lines.rows.flatMap(({ order }) => order?.id ?? []))
	]);
	const moved = $derived(
		dated && orders.length > 0
			? ctx.query({
					transactions: {
						where: {
							kind: { eq: 'delivery' },
							status: { eq: 'issued' },
							order: { in: orders }
						},
						fields: ['items', 'issued_on'],
						order_by: { issued_on: 'desc' },
						limit: 1000
					}
				})
			: null
	);
	const rows = $derived.by(() => {
		if (!read.current || (moved && !moved.current)) return null;
		const movedOn = lastMovedOn(moved?.current?.transactions.rows ?? []);
		return read.current.order_lines.rows.flatMap((line) => {
			const { group, order, unit } = line;
			if (!order) return [];
			const outcome = outcomeOf(line);
			const sign = order.direction === 'sales' ? '−' : '+';
			return [
				{
					$id: line.id,
					order: order.id,
					name: [order.number, group ? (group.label ?? `B${group.sequence}`) : ''].join(' ').trim(),
					outcome,
					status: ctx.t(`cover.past.${outcome}`),
					moved_on: movedOn.get(line.id) ?? null,
					sign,
					quantity: qtyToDisplay(line.quantity, unit) ?? line.quantity,
					moved: qtyToDisplay(line.shipped_quantity ?? '0', unit) ?? line.shipped_quantity,
					unit: displayUnit(unit, ctx.locale) || unit,
					owner: order.owner_name ?? null
				}
			];
		});
	});
	type PastRow = NonNullable<typeof rows>[number];
	const tones = {
		fulfilled: 'success',
		part: 'destructive',
		none: 'destructive',
		closed: 'outline'
	} as const;
	const words = { kind: 'text', optional: true } as const;
	const amount = { kind: 'decimal', scale: 3, optional: true } as const;
	const columns = $derived<readonly Col<PastRow>[]>([
		{ field: 'name', label: ctx.t('cover.column.order'), kind: words },
		{
			field: 'status',
			card_label: ctx.t('cover.answer.label'),
			label: ctx.t('cover.answer.label'),
			kind: words,
			cell: statusCell
		},
		{
			field: 'quantity',
			label: ctx.t('cover.past.planned'),
			kind: amount,
			align: 'end',
			cell: plannedCell
		},
		{
			field: 'moved',
			label: ctx.t('cover.past.moved'),
			kind: amount,
			align: 'end',
			cell: movedCell
		},
		...(dated
			? [
					{
						field: 'moved_on' as const,
						label: ctx.t('cover.past.moved_on'),
						kind: { kind: 'date', optional: true } as const
					}
				]
			: []),
		{ field: 'owner', hide: 'narrow', label: ctx.t('models.orders.fields.owner'), kind: words }
	]);
</script>

{#snippet statusCell({ row }: { row: PastRow })}
	<Badge inline variant={tones[row.outcome]}>{row.status}</Badge>
{/snippet}
{#snippet plannedCell({ row }: { row: PastRow })}
	<span class={row.sign === '+' ? 'text-success' : ''}>
		{row.sign}<Quantity {ctx} value={row.quantity} unit={row.unit} />
	</span>
{/snippet}
{#snippet movedCell({ row }: { row: PastRow })}
	<Quantity {ctx} value={row.moved} unit={row.unit} />
{/snippet}
<Table
	{ctx}
	of={rows ?? []}
	key="product_past_day"
	{columns}
	on_open={(row) => {
		on_leave();
		open_record('orders', row.order);
	}}
	toolbar={{ title: false, new: false, export: true, controls }}
>
	{#snippet empty()}
		<ListState
			{ctx}
			failure={read.error?.message ?? moved?.error?.message ?? null}
			loading={!rows}
			title={ctx.t('cover.past.empty')}
		/>
	{/snippet}
</Table>
