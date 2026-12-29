<script lang="ts">
	// One product on a day that has passed: every line planned for it, with what came of it and when its goods last moved.
	// The lines of orders the reader may not open are one row each way, by how many they are and what came of them.
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { Snippet } from 'svelte';
	import { DECIMAL_ZERO, addDecimal } from '@norbital-ai/fuselage/pure';
	import { Badge, Table, format, open_record, type Col } from '@norbital-ai/ui';
	import { Stack } from '@norbital-ai/ui/layout';
	import {
		orderInAll,
		orderTotalsFor,
		othersName,
		pastLinesFor,
		pastOthersFor
	} from '../../../lib/cover.js';
	import { dayFigures, type Books } from '../../../service/delivery_board/+service.js';
	import { lastMovedOn, outcomeOf, pastOthersOf } from '../../../service/past_orders/+service.js';
	import { formatQty, regionKeyOf } from '../../../service/quantities/+service.js';
	import type { ProductStock } from '../../../service/stock_availability/+service.js';
	import ListState from '../../../lib/ui/list-state.svelte';
	import Quantity from '../../../lib/ui/quantity.svelte';
	import { displayUnit, qtyToDisplay } from '../../../service/quantities/+service.js';
	import DayTotals from './day-totals.svelte';

	let {
		ctx,
		product,
		on,
		books,
		controls,
		on_leave
	}: {
		ctx: PageContext;
		product: ProductStock;
		on: PlainDate;
		/** What its days are read from. */
		books: Books;
		/** The picked day, which lets go of it. */
		controls: Snippet;
		/** Before an order opens. */
		on_leave: () => void;
	} = $props();

	const day = ctx.clock('day');
	const read = $derived(
		pastLinesFor(ctx, day.today, { from: on, until: PlainDate.addDays(on, 1) }, product.$id)
	);
	const sums = $derived(
		pastOthersFor(ctx, day.today, { from: on, until: PlainDate.addDays(on, 1) }, product.$id)
	);
	// the papers name prices, so whoever reads no prices sees what became of a line without the day
	const dated = $derived(ctx.catalog?.transactions?.fields?.items !== undefined);
	const orders = $derived([...new Set(read.current?.rows.flatMap(({ order }) => order?.id ?? []))]);
	const moved = $derived.by(() => {
		if (!dated || orders.length === 0) return null;
		// fuselage-check:allow page-read-waterfall -- the papers are of the orders the day's lines name, under the reader's own grants: the lines' query carries none
		return ctx.query.transactions({
			name: 'row',
			where: {
				kind: { eq: 'delivery' },
				status: { eq: 'issued' },
				order: { in: orders }
			},
			order_by: { issued_on: 'desc' },
			// fuselage-check:allow page-read-limit -- every delivery of the day's orders: a line's last move is the newest paper that carries it
			limit: 1000
		});
	});
	// fuselage-check:allow page-read-waterfall -- the totals are of the orders the day's lines name, under the reader's own grants: the lines' query carries none
	const totals = $derived(orderTotalsFor(ctx, orders));
	const totalOf = $derived(new Map(totals?.current?.rows.map((order) => [order.id, order])));
	const tones = {
		fulfilled: 'success',
		part: 'destructive',
		none: 'destructive',
		closed: 'outline'
	} as const;
	const rows = $derived.by(() => {
		if (!read.current || !sums.current || (moved && !moved.current)) return null;
		const movedOn = lastMovedOn(moved?.current?.rows ?? []);
		const matchesWarehouse = (warehouse: string | null | undefined) =>
			books.regionKey === undefined ||
			(warehouse ? regionKeyOf({ id: warehouse }) : null) === books.regionKey;
		const lines = read.current.rows;
		const own = lines.flatMap((line) => {
			const { group, order, unit } = line;
			if (!order || !matchesWarehouse(order.warehouse)) return [];
			const outcome = outcomeOf(line, day.today);
			return [
				{
					$id: line.id,
					order: order.id,
					name: [order.number, group ? `B${group.sequence}` : ''].join(' ').trim(),
					tone: tones[outcome],
					status: ctx.t(`cover.past.${outcome}`),
					moved_on: movedOn.get(line.id) ?? null,
					sign: order.direction === 'sales' ? '−' : '+',
					quantity: qtyToDisplay(line.quantity, unit) ?? line.quantity,
					moved: qtyToDisplay(line.shipped_quantity ?? '0', unit) ?? line.shipped_quantity,
					unit: displayUnit(unit, ctx.locale) || unit,
					...orderInAll(ctx, totalOf.get(order.id)),
					owner: order.owner_name ?? null,
					/** How many of its lines were not fulfilled by their day: of an order, it or none; of others, how many. */
					unfulfilled: outcome === 'none' || outcome === 'part' ? 1 : 0
				}
			];
		});
		// of the orders the reader may not open, one row each way: how many, of how much, and what came of them
		const others = [
			...Map.groupBy(
				pastOthersOf(sums.current.rows, lines, day.today).filter((entry) =>
					matchesWarehouse(entry.warehouse)
				),
				({ direction, unit }) => `${direction}:${unit}`
			).values()
		].flatMap((alike) => {
			const [first] = alike;
			if (!first) return [];
			const count = (...outcomes: readonly string[]) =>
				alike.reduce((sum, one) => sum + (outcomes.includes(one.outcome) ? one.lines : 0), 0);
			const told = {
				fulfilled: count('fulfilled'),
				open: count('none', 'part'),
				closed: count('closed')
			};
			const all = (figure: 'quantity' | 'shipped') =>
				formatQty(alike.map((one) => one[figure]).reduce(addDecimal, DECIMAL_ZERO));
			return [
				{
					$id: `others:${first.direction}:${first.unit}`,
					order: null,
					name: othersName(
						ctx,
						first.direction,
						alike.reduce((sum, one) => sum + one.lines, 0)
					),
					tone: told.open > 0 ? tones.none : told.fulfilled > 0 ? tones.fulfilled : tones.closed,
					status: ctx.t(
						told.closed > 0 ? 'cover.others.outcome_closed' : 'cover.others.outcome',
						told
					),
					moved_on: null,
					sign: first.direction === 'sales' ? '−' : '+',
					quantity: qtyToDisplay(all('quantity'), first.unit) ?? all('quantity'),
					moved: qtyToDisplay(all('shipped'), first.unit) ?? all('shipped'),
					unit: displayUnit(first.unit, ctx.locale) || first.unit,
					order_total: null,
					order_items: null,
					owner: null,
					unfulfilled: told.open
				}
			];
		});
		return [...own, ...others];
	});
	type PastRow = NonNullable<typeof rows>[number];
	const words = { kind: 'text', optional: true } as const;
	const amount = { kind: 'decimal', scale: 3, optional: true } as const;
	const columns = $derived<readonly Col<PastRow>[]>([
		{ field: 'name', label: ctx.t('cover.column.order'), kind: words, cell: nameCell },
		{
			field: 'status',
			card_label: ctx.t('cover.answer.label'),
			label: ctx.t('cover.answer.label'),
			kind: words,
			cell: statusCell
		},
		{
			field: 'quantity',
			label: ctx.t('cover.column.quantity'),
			kind: amount,
			align: 'end',
			cell: plannedCell
		},
		{
			field: 'order_total',
			label: ctx.t('plan.day.order_total'),
			kind: words,
			align: 'end',
			width: 150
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

{#snippet nameCell({ row }: { row: PastRow })}
	{row.name}
	{#if row.order_items}
		{' '}<span class="text-xs text-muted-foreground">{row.order_items}</span>
	{/if}
{/snippet}
{#snippet statusCell({ row }: { row: PastRow })}
	<Badge inline variant={row.tone}>{row.status}</Badge>
{/snippet}
{#snippet plannedCell({ row }: { row: PastRow })}
	<span class={row.sign === '+' ? 'text-success' : ''}>
		{row.sign}<Quantity {ctx} value={row.quantity} unit={row.unit} />
	</span>
{/snippet}
{#snippet movedCell({ row }: { row: PastRow })}
	<Quantity {ctx} value={row.moved} unit={row.unit} />
{/snippet}
{#snippet pastDaySummary()}
	<DayTotals
		{ctx}
		unit={product.parts.unit}
		day={dayFigures(books, day.today, on)}
		affected={rows &&
			new Set(rows.flatMap(({ order, unfulfilled }) => (order && unfulfilled ? [order] : [])))
				.size + rows.reduce((sum, { order, unfulfilled }) => sum + (order ? 0 : unfulfilled), 0)}
	/>
{/snippet}
<Stack size="fill" gap="sm">
	<Table
		{ctx}
		of={rows ?? []}
		key="product_past_day"
		{columns}
		on_open={(row) => {
			// the orders of others do not open
			if (row.order === null) return;
			on_leave();
			open_record('orders', row.order);
		}}
		summary={pastDaySummary}
		toolbar={{
			title: format({ kind: 'date' }, on, { locale: ctx.locale }),
			new: false,
			export: true,
			controls
		}}
	>
		{#snippet empty()}
			<ListState
				{ctx}
				failure={read.error?.message ?? sums.error?.message ?? moved?.error?.message ?? null}
				loading={!rows}
				title={ctx.t('cover.past.empty')}
			/>
		{/snippet}
	</Table>
</Stack>
