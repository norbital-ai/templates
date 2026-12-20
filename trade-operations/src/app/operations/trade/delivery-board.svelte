<script lang="ts" module>
	/** How many days before today the board starts with. */
	export const PAST_DAYS = 14;
</script>

<script lang="ts">
	// The delivery plan on one board: a row for each product, a column for each day, and the same cell everywhere: the
	// balance the day leaves, and beneath it how many orders move that day and how much. A cell opens the day's orders.
	// Every day shown is drawn, so scrolling sideways changes nothing on the page.
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Button,
		CustomView,
		Icon,
		TimeRangeInput,
		cn,
		format,
		open_record,
		virtual_list,
		type Col
	} from '@norbital-ai/ui';
	import { PersistedState } from '@norbital-ai/ui/behaviors';
	import { Cluster, Inline, Scroll, Stack } from '@norbital-ai/ui/layout';
	import { BigDecimal, Schema } from 'effect';
	import { shownQty, shownText, shownUnit } from '../../../lib/cover.js';
	import { boardDays, sumDay, type DaySum, type ItemState } from '../../../lib/delivery-board.js';
	import type { Risk } from '../../../lib/delivery-risks.js';
	import { knownThrough, plannedOn, type PastLine } from '../../../lib/past-orders.js';
	import { closingOn, leftBy } from '../../../lib/projection.js';
	import { addDays } from '../../../lib/quantities.js';
	import type { ProductStock } from '../../../lib/stock-availability.js';
	import ListState from '../../../lib/ui/list-state.svelte';
	import { downloadXlsx } from '../../../lib/xlsx.js';

	let {
		ctx,
		products,
		past,
		risks,
		mine,
		linked,
		turned = $bindable(),
		failure,
		on_open
	}: {
		ctx: PageContext;
		/** `null` while they are read. */
		products: readonly ProductStock[] | null;
		/** The lines planned on the past days shown. */
		past: readonly PastLine[];
		/** Everything that might fail. */
		risks: readonly Risk<ProductStock>[];
		/** Whether a risk is the reader's to put right. */
		mine: (risk: Risk<ProductStock>) => boolean;
		/** A notice of something at risk brought the reader here. */
		linked: boolean;
		/** The first day the reader turned to; `null` starts where `PAST_DAYS` before today does. */
		turned: PlainDate | null;
		failure: string | null;
		/** A product's day, or with none the product itself. */
		on_open: (opened: { readonly product: string; readonly day: string | null }) => void;
	} = $props();

	const LONGEST = 92;
	const ROW_REM = 2.75;
	const BAND_REM = 1.5;
	const day = ctx.clock('day');
	const narrow = typeof window !== 'undefined' && window.innerWidth < 640;
	const productRem = narrow ? 8.5 : 15;
	const DAY_REM = narrow ? 6 : 7;
	/** How many of the days before today are in sight when the board opens. */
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
	const halves = $derived([
		{ name: 'past', dates: dates.filter((date) => date < day.today) },
		{ name: 'ahead', dates: dates.filter((date) => date >= day.today) }
	] as const);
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

	// ── each product's row ──
	const pastOf = $derived(
		Map.groupBy(
			past.filter((line) => (plannedOn(line) ?? '') >= from),
			(line): string => line.product
		)
	);
	const riskOf = $derived(new Map(risks.map((risk) => [risk.$id, risk])));
	/** How many of a row's risks are the reader's; a row no product is known for goes by its name. */
	const owed = $derived(
		Map.groupBy(risks.filter(mine), (risk): string => risk.product?.$id ?? risk.productName)
	);
	const inUnit = ({ parts: { unit } }: ProductStock, value: BigDecimal.BigDecimal | null) =>
		`${shownText(ctx, value, unit) ?? '—'} ${shownUnit(ctx, unit)}`;
	const heldOn = (product: ProductStock, date: PlainDate) =>
		date < day.today
			? closingOn(historyOf.get(product.$id) ?? [], date, {
					unit: product.parts.unit,
					known_through: knownThrough(product.parts.days_read_at, ctx.tz)
				})
			: leftBy(product.projection, date);
	/** What runs short comes first, the soonest first; then whatever moves nearest to today, before it or after. */
	const urgency = (short_from: string | null, days: ReadonlyMap<PlainDate, unknown>) =>
		short_from ??
		`9999-${String(
			Math.min(...[...days.keys()].map((date) => Math.abs(daysFrom(day.today, date) - 1)))
		).padStart(6, '0')}`;
	// the plan is of what is bought and sold: a product nothing is planned for is on the Stock tab
	const all = $derived([
		// what Kingdee holds for a product not known here has no product to open
		...[
			...Map.groupBy(
				risks.filter(({ product }) => product === null),
				({ productName }) => productName
			)
		].map(([name, rows]) => ({
			id: name,
			product: name,
			under: '',
			held: null,
			urgency: urgency(null, new Map([[day.today, rows]])),
			days: new Map([
				[
					day.today,
					rows.map(({ $id, name: orderNumber }) => ({
						id: $id,
						orderNumber,
						orderId: null,
						side: 'out' as const,
						quantity: null,
						state: 'incomplete' as const
					}))
				]
			])
		})),
		...(products ?? []).flatMap((product) => {
			const days = boardDays(
				product.projection,
				pastOf.get(product.$id) ?? [],
				riskOf,
				product.parts.unit,
				day.today
			);
			return days.size === 0
				? []
				: [
						{
							id: String(product.$id),
							product: product.product,
							under: [
								product.code,
								inUnit(product, product.parts.stock ? product.projection.stock : null),
								...(BigDecimal.isPositive(product.projection.reserved)
									? [
											ctx.t('stock.timeline.reserved', {
												quantity: inUnit(product, product.projection.reserved)
											})
										]
									: [])
							].join(' · '),
							held: product,
							urgency: urgency(product.short_from, days),
							days
						}
					];
		})
	]);
	let atRisk = $state(linked);
	const rows = $derived(
		all
			.filter(({ id }) => !atRisk || owed.has(id))
			.sort((a, b) => a.urgency.localeCompare(b.urgency) || a.product.localeCompare(b.product))
	);
	type Row = (typeof rows)[number];
	/** A day's balance in words, and whether it is below zero or another than the day before. */
	const balance = ({ held }: Row, date: PlainDate) => {
		const left = held && heldOn(held, date);
		if (!held || left === null) return { text: '—', tone: 'text-muted-foreground' };
		// today starts the projection from the stock: that is no change of its own
		const before = date === day.today ? null : heldOn(held, addDays(date, -1));
		return {
			text: shownText(ctx, left, held.parts.unit) ?? '—',
			tone: BigDecimal.isNegative(left)
				? 'font-medium text-destructive'
				: before !== null && !BigDecimal.equals(before, left)
					? 'font-medium'
					: 'text-muted-foreground'
		};
	};

	// the view searches and filters by what a row is called; the board draws the rows it leaves
	const listed = $derived(rows.map(({ id, product, under }) => ({ id, product, under })));
	const byId = $derived(new Map(rows.map((row) => [row.id, row])));
	let shownIds = $state.raw<readonly string[]>([]);
	const take = (next: readonly { readonly id: string }[]) => () => {
		shownIds = next.map(({ id }) => id);
	};
	const shownRows = $derived(shownIds.flatMap((id) => byId.get(id) ?? []));
	const remPx =
		typeof document === 'undefined'
			? 16
			: parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
	const list = virtual_list({
		count: () => shownRows.length,
		key: (index) => shownRows[index]?.id ?? String(index),
		size: () => remPx * ROW_REM,
		threshold: 30,
		overscan: 8
	});
	/** The board opens on today, with the last days before it in sight; a day turned to opens on itself. */
	const opensOn = (shown: PlainDate | null, first: PlainDate) => (table: HTMLElement) => {
		const days = shown === null ? Math.max(daysFrom(first, day.today) - 1 - inSight, 0) : 0;
		const scroller = table.closest('[data-layout="scroll"]');
		if (scroller) scroller.scrollLeft = days * DAY_REM * remPx;
	};
	const weekend = (date: string) => [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
	const utc = (date: string, options: Intl.DateTimeFormatOptions) =>
		new Date(`${date}T00:00:00Z`).toLocaleDateString(ctx.locale, { ...options, timeZone: 'UTC' });
	/** The month is named where it begins, and in the first column. */
	const numbered = (date: string) =>
		date === dates[0] || date.endsWith('-01')
			? utc(date, { day: 'numeric', month: 'short' })
			: String(Number(date.slice(8)));

	// ── a day's orders, in one line ──
	const tones: Readonly<Record<ItemState, string>> = {
		short: 'text-destructive underline underline-offset-2',
		late: 'text-destructive underline underline-offset-2',
		incomplete: 'text-warning underline underline-offset-2',
		planned: 'text-foreground',
		closed: 'text-muted-foreground line-through',
		done: 'text-muted-foreground'
	};
	const ordersText = (count: number) =>
		count === 1 ? ctx.t('plan.board.order') : ctx.t('plan.board.orders', { count });
	const moves = ({ held }: Row, day: DaySum) =>
		held === null
			? []
			: (['out', 'in'] as const).flatMap((side) =>
					BigDecimal.isPositive(day[side])
						? [
								{
									side,
									text: `${side === 'out' ? '−' : '+'}${shownText(ctx, day[side], held.parts.unit)}`
								}
							]
						: []
				);
	/** All a cell says, for whoever points at it or hears it read. */
	const said = (row: Row, date: PlainDate, left: string, day: DaySum | null) =>
		[
			row.product,
			format({ kind: 'date' }, date, { locale: ctx.locale }),
			left,
			...(day === null
				? []
				: [
						ordersText(day.orders),
						...moves(row, day).map(({ text }) => text),
						ctx.t(`plan.board.state.${day.state}`)
					])
		].join(' · ');
	const open = (row: Row, date: PlainDate) => {
		on_open({ product: row.id, day: row.days.has(date) ? date : null });
	};

	function exportDays() {
		const sheet = rows.map((row) => ({
			id: row.id,
			product: row.product,
			code: row.held?.code ?? '',
			...Object.fromEntries(
				dates.map((date) => [
					date,
					row.held ? shownQty(heldOn(row.held, date), row.held.parts.unit) : null
				])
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
		return downloadXlsx('delivery-plan', day.today, columns, sheet);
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

{#snippet risky()}
	<Button
		variant={atRisk ? 'default' : 'outline'}
		aria-pressed={atRisk}
		onclick={() => (atRisk = !atRisk)}
	>
		{ctx.t('plan.board.at_risk')}
		<span class="tabular-nums">{products === null ? '—' : risks.filter(mine).length}</span>
	</Button>
{/snippet}
{#snippet dayHead(date: PlainDate)}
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
			{date === day.today ? ctx.t('stock.forecast.today') : utc(date, { weekday: 'short' })}
		</span>
		<span class="block tabular-nums">{numbered(date)}</span>
	</th>
{/snippet}
{#snippet dayCell(row: Row, date: PlainDate)}
	{@const left = balance(row, date)}
	{@const moving = sumDay(row.days.get(date))}
	{@const words = said(row, date, left.text, moving)}
	<td
		class={cn(
			'border-b p-0',
			weekend(date) && 'bg-muted/30',
			date === day.today && 'border-l-2 border-l-brand'
		)}
	>
		<button
			type="button"
			class="flex size-full flex-col items-stretch justify-center px-2 tabular-nums enabled:hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
			aria-label={words}
			title={words}
			disabled={row.held === null}
			onclick={() => open(row, date)}
		>
			<span class={cn('truncate text-right', left.tone)}>{left.text}</span>
			<!-- the line keeps its place on a day nothing moves -->
			<span class="flex h-3.5 items-center justify-between gap-1 overflow-hidden text-micro">
				{#if moving}
					<span class={cn('truncate', tones[moving.state])}>
						{ordersText(moving.orders)}
					</span>
					<span class="flex shrink-0 gap-1">
						{#each moves(row, moving) as { side, text } (side)}
							<span
								class={side === 'in' && moving.state === 'planned'
									? 'text-success'
									: tones[moving.state]}
							>
								{text}
							</span>
						{/each}
					</span>
				{/if}
			</span>
		</button>
	</td>
{/snippet}

<CustomView
	{ctx}
	of={listed}
	fields={[
		{ field: 'product', label: ctx.t('cover.column.product') },
		{ field: 'under', label: ctx.t('models.products.fields.source_number') }
	]}
	key="delivery_board"
	toolbar={{
		title: ctx.t('plan.board.title'),
		description: ctx.t('plan.board.basis'),
		new: false,
		controls: risky,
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
			name={ctx.t('plan.board.title')}
			axis="both"
			size="fill"
			fade={false}
			class="rounded-lg border bg-card [overflow-anchor:none]"
		>
			<table
				class="table-fixed border-separate border-spacing-0 text-xs"
				style:width={`${productRem + dates.length * DAY_REM}rem`}
				aria-label={ctx.t('plan.board.title')}
				{@attach opensOn(turned, from)}
			>
				<colgroup>
					<col style:width={`${productRem}rem`} />
					<col span={dates.length} style:width={`${DAY_REM}rem`} />
				</colgroup>
				<thead>
					<tr style:height={`${BAND_REM}rem`}>
						<th
							scope="col"
							rowspan="2"
							class="sticky top-0 left-0 z-30 border-r border-b bg-card px-3 py-1.5 text-left"
						>
							<span class="block font-medium">{ctx.t('cover.column.product')}</span>
							<span class="block text-micro font-normal text-muted-foreground">
								{ctx.t('stock.timeline.under')}
							</span>
						</th>
						{#each halves as half (half.name)}
							{#if half.dates.length > 0}
								<th
									scope="colgroup"
									colspan={half.dates.length}
									class={cn(
										'sticky top-0 z-20 bg-card text-left text-micro font-medium text-muted-foreground',
										half.name === 'ahead' && 'border-l-2 border-l-brand'
									)}
								>
									<span class="sticky inline-block px-2" style:left={`${productRem}rem`}>
										{ctx.t(`stock.timeline.${half.name}`)}
									</span>
								</th>
							{/if}
						{/each}
					</tr>
					<tr>
						{#each dates as date (date)}{@render dayHead(date)}{/each}
					</tr>
				</thead>
				<tbody>
					{#if list.on}
						<tr aria-hidden="true" {@attach list.anchor}>
							<td
								colspan={dates.length + 1}
								class="border-0! p-0! leading-none"
								style:height={`${list.before}px`}
							></td>
						</tr>
					{/if}
					{#each list.slice(shownRows) as row (row.id)}
						{@const wrong = owed.get(row.id)?.length ?? 0}
						<tr style:height={`${ROW_REM}rem`}>
							<th
								scope="row"
								class="sticky left-0 z-10 border-r border-b bg-card p-0 text-left font-normal"
							>
								<button
									type="button"
									class="block size-full px-3 text-left enabled:hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
									disabled={row.held === null}
									onclick={() => on_open({ product: row.id, day: null })}
								>
									<span class="block truncate text-sm" title={row.product}>{row.product}</span>
									<span class="block truncate text-micro text-muted-foreground tabular-nums">
										{#if wrong > 0}
											<span class="text-destructive">
												{ctx.t('plan.board.row_risks', { count: wrong })}
											</span>
											{row.under && '·'}
										{/if}
										{row.under}
									</span>
								</button>
							</th>
							{#each dates as date (date)}{@render dayCell(row, date)}{/each}
						</tr>
					{/each}
					{#if list.on && list.after > 0}
						<tr aria-hidden="true">
							<td
								colspan={dates.length + 1}
								class="border-0! p-0! leading-none"
								style:height={`${list.after}px`}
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
				title={ctx.t(
					rows.length > 0
						? 'stock.timeline.no_match'
						: atRisk
							? 'plan.board.no_risk'
							: 'stock.timeline.empty'
				)}
			/>
		</Stack>
	{/snippet}
</CustomView>
