<script lang="ts" module>
	/** How many days before today the axis starts with. */
	export const PAST_DAYS = 14;
</script>

<script lang="ts">
	// Every product on one axis of days that runs through today: before it what Kingdee's stock was, from it on what the
	// projection leaves, and under each figure what was or is planned for that day. One column a day, all of one width;
	// a product or one of its days opens its sheet.
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Button,
		CustomView,
		Icon,
		TimeRangeInput,
		cn,
		format,
		virtual_grid,
		type Col
	} from '@norbital-ai/ui';
	import { PersistedState } from '@norbital-ai/ui/behaviors';
	import { Cluster, Inline, Scroll, Stack } from '@norbital-ai/ui/layout';
	import { BigDecimal, Schema } from 'effect';
	import { shownQty, shownText, shownUnit } from '../../../lib/cover.js';
	import { closingOn, leftBy } from '../../../lib/projection.js';
	import {
		knownThrough,
		plannedByDay,
		plannedOn,
		type PastLine,
		type PlanState
	} from '../../../lib/past-orders.js';
	import { addDays } from '../../../lib/quantities.js';
	import type { ProductStock } from '../../../lib/stock-availability.js';
	import ListState from '../../../lib/ui/list-state.svelte';
	import { downloadXlsx } from '../../../lib/xlsx.js';

	let {
		ctx,
		products,
		past,
		turned = $bindable(),
		failure,
		on_open
	}: {
		ctx: PageContext;
		/** `null` while they are read. */
		products: readonly ProductStock[] | null;
		/** The lines planned on the past days shown. */
		past: readonly PastLine[];
		/** The first day the reader turned to; `null` starts where `PAST_DAYS` before today does. */
		turned: PlainDate | null;
		failure: string | null;
		on_open: (product: string, day: string | null) => void;
	} = $props();

	const LONGEST = 92;
	const ROW_REM = 2.75;
	const DAY_REM = 5.25;
	const BAND_REM = 1.5;
	const day = ctx.clock('day');
	const narrow = typeof window !== 'undefined' && window.innerWidth < 640;
	const productRem = narrow ? 9 : 15;
	/** How many of the days before today are in sight when the axis opens. */
	const inSight = narrow ? 1 : 3;

	// ── the past: what was in stock at the end of each day, recorded on the days it changed ──
	const historyRead = $derived(
		ctx.catalog?.stock_balance_history
			? ctx.query({
					stock_balance_history: {
						where: { on_date: { lt: day.today } },
						fields: ['product', 'region_key', 'on_date', 'closing_on_hand', 'unit'],
						order_by: { on_date: 'desc' },
						limit: 10_000
					}
				})
			: null
	);
	const history = $derived(historyRead?.current?.stock_balance_history.rows ?? []);
	const historyOf = $derived(Map.groupBy(history, (row): string => row.product));
	/** The first day there is anything to show of. */
	const earliest = $derived(history.at(-1)?.on_date ?? day.today);

	// ── the days shown, on either side of today, or from the day the viewer turned to; how many stays with the viewer ──
	const length = new PersistedState<number>('trade:plan-days', PAST_DAYS + 28, {
		schema: Schema.Number
	});
	const within = (date: PlainDate) => (date < earliest ? earliest : date);
	const from = $derived(within(turned ?? addDays(day.today, -PAST_DAYS)));
	const count = $derived(Math.min(Math.max(Math.trunc(length.current), 1), LONGEST));
	const dates = $derived(Array.from({ length: count }, (_, offset) => addDays(from, offset)));
	const Range = Schema.Struct({ from: Schema.String, to: Schema.NullOr(Schema.String) });
	const daysFrom = (start: string, end: string) =>
		Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) + 1;
	function pick(next: unknown) {
		if (!Schema.is(Range)(next)) return;
		const start = PlainDate.parse(next.from);
		if (!start) return;
		turned = start;
		// a range that began before the first recorded day keeps its end
		if (next.to) length.current = Math.max(daysFrom(within(start), next.to), 1);
	}

	// ── each product's days ──
	const planned = $derived(
		new Map(
			products?.map((product) => [
				String(product.$id),
				plannedByDay(product.projection, pastOf.get(product.$id) ?? [], product.parts.unit)
			])
		)
	);
	const inUnit = ({ parts: { unit } }: ProductStock, value: BigDecimal.BigDecimal | null) =>
		`${shownText(ctx, value, unit) ?? '—'} ${shownUnit(ctx, unit)}`;
	const pastOf = $derived(
		Map.groupBy(
			past.filter((line) => (plannedOn(line) ?? '') >= from),
			(line): string => line.product
		)
	);
	/** Products that run short come first, the soonest first; then what is planned ahead; then what past days were about. */
	const urgency = (product: ProductStock) =>
		product.short_from ?? (product.planned ? '9998' : '9999');
	// the plan is of what is bought and sold: a product nothing is planned for is on the Stock tab
	const rows = $derived(
		(products ?? [])
			.filter((product) => product.planned || pastOf.has(product.$id))
			.sort((a, b) => urgency(a).localeCompare(urgency(b)) || a.product.localeCompare(b.product))
			.map((product) => ({
				id: product.$id,
				product: product.product,
				code: product.code,
				stock: inUnit(product, product.parts.stock ? product.projection.stock : null),
				reserved: BigDecimal.isPositive(product.projection.reserved)
					? inUnit(product, product.projection.reserved)
					: null
			}))
	);
	type PlanPart = {
		readonly side: 'out' | 'in';
		readonly text: string;
		readonly quantity: string;
		readonly state: PlanState;
	};
	type StockDay = {
		readonly text: string;
		readonly short: boolean;
		readonly moved: boolean;
		readonly plan: readonly PlanPart[];
	};
	const byId = $derived(
		new Map<string, ProductStock>(products?.map((product) => [product.$id, product]))
	);
	const heldOn = (product: ProductStock, date: PlainDate) =>
		date < day.today
			? closingOn(historyOf.get(product.$id) ?? [], date, {
					unit: product.parts.unit,
					known_through: knownThrough(product.parts.days_read_at, ctx.tz)
				})
			: leftBy(product.projection, date);
	/** Only the days on screen are worked out. */
	const dayOf = (id: string, date: PlainDate): StockDay => {
		const product = byId.get(id);
		const left = product ? heldOn(product, date) : null;
		const due = planned.get(id)?.get(date);
		const plan = (['out', 'in'] as const).flatMap((side): PlanPart[] => {
			const goods = due?.[side];
			return product && goods && BigDecimal.isPositive(goods.quantity)
				? [
						{
							side,
							text: `${side === 'out' ? '−' : '+'}${shownText(ctx, goods.quantity, product.parts.unit)}`,
							quantity: inUnit(product, goods.quantity),
							state: goods.state
						}
					]
				: [];
		});
		if (!product || left === null) return { text: '—', short: false, moved: false, plan };
		// today starts the projection from the stock: that is no change of its own
		const before = date === day.today ? null : heldOn(product, addDays(date, -1));
		return {
			text: shownText(ctx, left, product.parts.unit) ?? '—',
			short: BigDecimal.isNegative(left),
			moved: before !== null && !BigDecimal.equals(before, left),
			plan
		};
	};

	let shownRows = $state.raw<readonly (typeof rows)[number][]>([]);
	const take = (next: readonly (typeof rows)[number][]) => () => {
		shownRows = next;
	};
	const remPx =
		typeof document === 'undefined'
			? 16
			: parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
	const grid = virtual_grid({
		rows: {
			count: () => shownRows.length,
			key: (index) => shownRows[index]?.id ?? String(index),
			size: () => remPx * ROW_REM,
			threshold: 30,
			overscan: 8
		},
		cols: {
			count: () => dates.length,
			key: (index) => dates[index] ?? String(index),
			size: () => remPx * DAY_REM,
			threshold: 20,
			overscan: 4,
			max_overscan: 8
		}
	});
	const visible = $derived(grid.cols.slice(dates));
	/** How many of the columns drawn lie before today: the two halves of the axis are named above them. */
	const before = $derived(visible.filter((date) => date < day.today).length);
	/** The axis opens on today, with the last days before it in sight; a day turned to opens on itself. */
	const opensOn = (shown: PlainDate | null, first: PlainDate) => (table: HTMLElement) => {
		const days = shown === null ? Math.max(daysFrom(first, day.today) - 1 - inSight, 0) : 0;
		const scroller = table.closest('[data-layout="scroll"]');
		if (scroller) scroller.scrollLeft = days * DAY_REM * remPx;
	};
	const span = $derived(
		1 + (grid.cols.on ? 1 : 0) + visible.length + (grid.cols.on && grid.cols.after > 0 ? 1 : 0)
	);
	const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
	const weekend = (date: string) => [0, 6].includes(weekday(date));
	const utc = (date: string, options: Intl.DateTimeFormatOptions) =>
		new Date(`${date}T00:00:00Z`).toLocaleDateString(ctx.locale, { ...options, timeZone: 'UTC' });
	/** The month is named where it begins, and in the first column. */
	const numbered = (date: string) =>
		date === dates[0] || date.endsWith('-01')
			? utc(date, { day: 'numeric', month: 'short' })
			: String(Number(date.slice(8)));

	/** What a day's plan says in words: what goes out or comes in, and what came of it. */
	const partText = ({ side, quantity, state }: PlanPart) =>
		ctx.t(`stock.timeline.${side}_${state}`, { quantity });
	const partTone = ({ side, state }: PlanPart) =>
		state === 'missed'
			? 'text-destructive underline underline-offset-2'
			: state === 'closed'
				? 'text-muted-foreground line-through'
				: side === 'in'
					? 'text-success'
					: 'text-foreground';

	function exportDays() {
		const sheet = rows.map((row) => ({
			...row,
			...Object.fromEntries(
				dates.map((date) => {
					const product = byId.get(row.id);
					return [date, product ? shownQty(heldOn(product, date), product.parts.unit) : null];
				})
			)
		}));
		const columns: readonly Col<Record<string, string | null>>[] = [
			{ field: 'code', label: ctx.t('models.products.fields.source_number') },
			{ field: 'product', label: ctx.t('cover.column.product') },
			...dates.map((date) => ({
				field: date,
				label: date,
				kind: { kind: 'decimal', scale: 3, optional: true } as const
			}))
		];
		return downloadXlsx('stock-by-day', day.today, columns, sheet);
	}
</script>

{#snippet range()}
	<Cluster align="center" justify="end" gap="xs">
		<!-- a phone has no room beside the dates: there it comes once the axis was turned away from today -->
		{#if !narrow || turned !== null}
			<Button variant="ghost" disabled={turned === null} onclick={() => (turned = null)}>
				{ctx.t('stock.forecast.today')}
			</Button>
		{/if}
		<Inline align="center" gap="xs">
			<Button
				variant="ghost"
				size="icon"
				disabled={from <= earliest}
				aria-label={ctx.t('component.period_previous')}
				onclick={() => (turned = addDays(from, -count))}
			>
				<Icon name="lucide:chevron-left" class="size-4" />
			</Button>
			<TimeRangeInput
				{ctx}
				of="date"
				precision="day"
				aria-label={ctx.t('stock.timeline.days')}
				value={{ from: dates[0] ?? null, to: dates.at(-1) ?? null }}
				on_change={pick}
			/>
			<Button
				variant="ghost"
				size="icon"
				aria-label={ctx.t('component.period_next')}
				onclick={() => (turned = addDays(from, count))}
			>
				<Icon name="lucide:chevron-right" class="size-4" />
			</Button>
		</Inline>
	</Cluster>
{/snippet}

<CustomView
	{ctx}
	of={rows}
	fields={[
		{ field: 'product', label: ctx.t('cover.column.product') },
		{ field: 'code', label: ctx.t('models.products.fields.source_number') }
	]}
	key="stock_by_day"
	toolbar={{
		title: ctx.t('stock.timeline.title'),
		description: ctx.t('stock.timeline.basis'),
		new: false,
		trailing: range,
		actions: [
			{
				icon: 'lucide:file-spreadsheet',
				name: ctx.t('component.export_xlsx'),
				run: exportDays,
				disabled: () => (products === null ? ctx.t('component.reports_loading') : null)
			}
		]
	}}
>
	{#snippet children(shown)}
		<div class="contents" {@attach take(shown)}></div>
		<Scroll
			name={ctx.t('plan.timeline.tab')}
			axis="both"
			size="fill"
			fade={false}
			class="rounded-lg border bg-card [overflow-anchor:none]"
		>
			<table
				class="table-fixed border-separate border-spacing-0 text-xs"
				style:width={`${productRem + dates.length * DAY_REM}rem`}
				aria-label={ctx.t('stock.timeline.title')}
				{@attach opensOn(turned, from)}
			>
				<colgroup>
					<col style:width={`${productRem}rem`} />
					{#if grid.cols.on}<col style:width={`${grid.cols.before}px`} />{/if}
					{#each visible as date (date)}<col style:width={`${DAY_REM}rem`} />{/each}
					{#if grid.cols.on && grid.cols.after > 0}
						<col style:width={`${grid.cols.after}px`} />
					{/if}
				</colgroup>
				<thead>
					<tr style:height={`${BAND_REM}rem`}>
						<th
							scope="col"
							rowspan="2"
							class="sticky top-0 left-0 z-30 border-r border-b bg-card px-3 py-1.5 text-left"
						>
							<span class="block font-medium">{ctx.t('cover.column.product')}</span>
							<span class="block font-normal text-micro text-muted-foreground">
								{ctx.t('stock.timeline.under')}
							</span>
						</th>
						{#if grid.cols.on}
							<th
								aria-hidden="true"
								class="border-0! p-0!"
								style:width={`${grid.cols.before}px`}
								{@attach grid.cols.anchor}
							></th>
						{/if}
						{#each [{ name: 'past', of: before }, { name: 'ahead', of: visible.length - before }] as const as half (half.name)}
							{#if half.of > 0}
								<th
									scope="colgroup"
									colspan={half.of}
									class={cn(
										'sticky top-0 z-20 bg-card text-left text-micro font-medium text-muted-foreground',
										half.name === 'ahead' && before > 0 && 'border-l-2 border-l-brand'
									)}
								>
									<span class="sticky inline-block px-2" style:left={`${productRem}rem`}>
										{ctx.t(`stock.timeline.${half.name}`)}
									</span>
								</th>
							{/if}
						{/each}
						{#if grid.cols.on && grid.cols.after > 0}
							<th aria-hidden="true" class="border-0! p-0!"></th>
						{/if}
					</tr>
					<tr>
						{#if grid.cols.on}<th aria-hidden="true" class="border-0! p-0!"></th>{/if}
						{#each visible as date (date)}
							<th
								scope="col"
								style:top={`${BAND_REM}rem`}
								title={format({ kind: 'date' }, date, { locale: ctx.locale })}
								class={cn(
									'sticky z-20 h-10 border-b bg-card px-2 text-right font-medium',
									weekend(date) && 'bg-muted text-muted-foreground',
									// a tint is an image over the solid colour: rows scroll beneath this header
									date === day.today &&
										'border-l-2 border-l-brand bg-linear-to-b from-brand/10 to-brand/10 text-brand-text'
								)}
							>
								<span class="block text-micro font-normal">
									{date === day.today
										? ctx.t('stock.forecast.today')
										: utc(date, { weekday: 'short' })}
								</span>
								<span class="block tabular-nums">{numbered(date)}</span>
							</th>
						{/each}
						{#if grid.cols.on && grid.cols.after > 0}
							<th aria-hidden="true" class="border-0! p-0!" style:width={`${grid.cols.after}px`}
							></th>
						{/if}
					</tr>
				</thead>
				<tbody>
					{#if grid.rows.on}
						<tr aria-hidden="true" {@attach grid.rows.anchor}>
							<td
								colspan={span}
								class="border-0! p-0! leading-none"
								style:height={`${grid.rows.before}px`}
							></td>
						</tr>
					{/if}
					{#each grid.rows.slice(shownRows) as row (row.id)}
						<tr style:height={`${ROW_REM}rem`}>
							<th
								scope="row"
								class="sticky left-0 z-10 border-r border-b bg-card p-0 text-left font-normal"
							>
								<button
									type="button"
									class="block size-full px-3 text-left hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
									onclick={() => on_open(row.id, null)}
								>
									<span class="block truncate text-sm" title={row.product}>{row.product}</span>
									<span class="block truncate text-micro text-muted-foreground tabular-nums">
										{[
											row.code,
											row.stock,
											...(row.reserved === null
												? []
												: [ctx.t('stock.timeline.reserved', { quantity: row.reserved })])
										].join(' · ')}
									</span>
								</button>
							</th>
							{#if grid.cols.on}<td aria-hidden="true" class="border-0! p-0!"></td>{/if}
							{#each visible as date (date)}
								{@const held = dayOf(row.id, date)}
								<td
									class={cn(
										'border-b p-0 text-right tabular-nums',
										weekend(date) && 'bg-muted/30',
										date === day.today && 'border-l-2 border-l-brand',
										held.short && 'bg-destructive/15 text-destructive'
									)}
								>
									<button
										type="button"
										class="flex size-full flex-col items-end justify-center px-2 hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
										aria-label={[row.product, date, held.text, ...held.plan.map(partText)].join(
											' · '
										)}
										title={held.plan.map(partText).join(' · ') || undefined}
										onclick={() => on_open(row.id, held.plan.length > 0 ? date : null)}
									>
										<span
											class={cn(
												'max-w-full truncate',
												held.moved ? 'font-medium' : !held.short && 'text-muted-foreground'
											)}
										>
											{held.text}
										</span>
										<!-- the line keeps its place on a day nothing is planned for -->
										<span class="flex h-3.5 max-w-full gap-1 overflow-hidden text-micro">
											{#each held.plan as part (part.side)}
												<span class={partTone(part)}>
													{part.text}
												</span>
											{/each}
										</span>
									</button>
								</td>
							{/each}
							{#if grid.cols.on && grid.cols.after > 0}
								<td aria-hidden="true" class="border-0! p-0!"></td>
							{/if}
						</tr>
					{/each}
					{#if grid.rows.on && grid.rows.after > 0}
						<tr aria-hidden="true">
							<td
								colspan={span}
								class="border-0! p-0! leading-none"
								style:height={`${grid.rows.after}px`}
							></td>
						</tr>
					{/if}
				</tbody>
			</table>
		</Scroll>
	{/snippet}
	{#snippet empty()}
		<Stack size="fill" min_height="18rem">
			<ListState
				{ctx}
				{failure}
				loading={products === null}
				title={ctx.t(rows.length > 0 ? 'stock.timeline.no_match' : 'stock.timeline.empty')}
			/>
		</Stack>
	{/snippet}
</CustomView>
