<script lang="ts" module>
	/** How many days before today the board starts with. */
	export const PAST_DAYS = 14;
</script>

<script lang="ts">
	// The delivery plan on one board: a row for each product, a column for each day, and the same cell everywhere: the
	// balance the day leaves, and beneath it the day's orders and how the day changed the balance, so a row adds up from
	// left to right. What is at risk is marked on the day it is at risk. A cell opens the day's orders. Orders with no date
	// are on no day: the product counts them apart and opens them. Every day shown is drawn, and the days fill the width
	// whole, so scrolling sideways changes nothing on the page.
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Button,
		CustomView,
		Icon,
		TimeRangeInput,
		Tooltip,
		cn,
		format,
		open_record,
		virtual_list,
		type Col
	} from '@norbital-ai/ui';
	import { PersistedState } from '@norbital-ai/ui/behaviors';
	import { Cluster, Inline, Scroll, Stack } from '@norbital-ai/ui/layout';
	import { DECIMAL_ZERO, cmpDecimal, type ScaledDecimal } from '@norbital-ai/fuselage/pure';
	import { Schema } from 'effect';
	import { knownThrough, shownQty, shownText, shownUnit, signedText } from '../../../lib/cover.js';
	import {
		boardDays,
		rowDays,
		sumDay,
		type BoardItem,
		type Books,
		type DaySum,
		type ItemState,
		type Showing
	} from '../../../service/delivery_board/+service.js';
	import type { Risk } from '../../../service/projection/+service.js';
	import {
		plannedOn,
		type PastLine,
		type PastOthers
	} from '../../../service/past_orders/+service.js';
	import { BOOK_DAYS } from '../../../service/projection/+service.js';
	import { regionKeyOf } from '../../../service/quantities/+service.js';
	import {
		pastDaysRead,
		scopeOf,
		type ProjectedStock,
		type StockScope
	} from '../../../service/stock_availability/+service.js';
	import ListState from '../../../lib/ui/list-state.svelte';
	import StockRegionPicker from '../warehouse/stock-region-picker.svelte';
	import { downloadXlsx } from '../../../lib/xlsx.js';

	let {
		ctx,
		products,
		region_label,
		past,
		pastOthers,
		risks,
		mine,
		linked,
		turned = $bindable(),
		failure,
		on_open
	}: {
		ctx: PageContext;
		/** `null` while they are read. */
		products: readonly ProjectedStock[] | null;
		/** Resolves a canonical warehouse key (`warehouse:<id>`) to its display name, including past-only warehouses. */
		region_label?: ((regionKey: string | null) => string | null) | undefined;
		/** The lines planned on the past days shown: those the reader may open, and the others by how many. */
		past: readonly PastLine[];
		pastOthers: readonly PastOthers[];
		/** Everything that might fail. */
		risks: readonly Risk<ProjectedStock>[];
		/** Whether a risk is the reader's to put right. */
		mine: (risk: Risk<ProjectedStock>) => boolean;
		/** A notice of something at risk brought the reader here. */
		linked: boolean;
		/** The first day the reader turned to; `null` starts where `PAST_DAYS` before today does. */
		turned: PlainDate | null;
		failure: string | null;
		/** A product + warehouse row, with all its orders, one day's, or those with no date. */
		on_open: (opened: {
			readonly product: string;
			readonly scope: StockScope;
			readonly showing: Showing;
		}) => void;
	} = $props();

	const LONGEST = 92;
	const ROW_REM = 2.75;
	const BAND_REM = 1.5;
	const day = ctx.clock('day');
	const narrow = typeof window !== 'undefined' && window.innerWidth < 640;
	const productRem = narrow ? 8.5 : 15;
	const DAY_REM = narrow ? 6 : 7;

	/** The first day Kingdee's books are shown for. */
	const earliest = $derived(PlainDate.addDays(day.today, -BOOK_DAYS));

	// ── the days shown, on either side of today, or from the day the viewer turned to; how many stays with the viewer ──
	const length = new PersistedState<number>('trade:plan-days', PAST_DAYS + 28, {
		schema: Schema.Number
	});
	const within = (date: PlainDate) => (date < earliest ? earliest : date);
	const from = $derived(within(turned ?? PlainDate.addDays(day.today, -PAST_DAYS)));
	const count = $derived(Math.min(Math.max(Math.trunc(length.current), 1), LONGEST));
	const dates = $derived(
		Array.from({ length: count }, (_, offset) => PlainDate.addDays(from, offset))
	);

	// ── the past: what was in stock at the end of each day that can be shown, and of the day before the first of them,
	// which its change needs. Read once, from the months those days are in and no further back, so turning the days
	// never shows a day before its rows are there ──
	const historyRead = $derived(
		ctx.catalog?.stock_balance_history
			? ctx.query.stock_balance_history(pastDaysRead(PlainDate.addDays(earliest, -1), day.today))
			: null
	);
	const history = $derived(historyRead?.current?.rows ?? []);
	const historyOf = $derived(Map.groupBy(history, (row): string => row.product));
	/** Why the past days cannot be shown: a read that failed, or one that was cut short and so says too little. */
	const pastFailure = $derived(
		historyRead?.error?.message ??
			(historyRead?.current?.next ? ctx.t('stock.availability.incomplete') : null)
	);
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
	const pastOthersOf = $derived(
		Map.groupBy(
			pastOthers.filter(({ day: on }) => on >= from),
			({ product }): string => product
		)
	);
	let warehouseScope = $state<StockScope>('all');
	const riskRowId = (productId: string, regionKey: string | null) =>
		`${productId}::${scopeOf({ region_key: regionKey })}`;
	const riskOf = $derived(new Map(risks.map((risk) => [risk.$id, risk])));
	/** Risks scoped per (product, warehouse) row; product-wide risks (e.g. unreadable unit) apply to every row of that product. */
	const owedRisks = $derived.by(() => {
		const grouped = new Map<string, Risk<ProjectedStock>[]>();
		const push = (key: string, risk: Risk<ProjectedStock>) => {
			const list = grouped.get(key);
			if (list) list.push(risk);
			else grouped.set(key, [risk]);
		};
		for (const risk of risks) {
			if (!mine(risk)) continue;
			if (risk.product === null) push(risk.productName, risk);
			else if (risk.line !== null) push(riskRowId(risk.product.$id, risk.line.regionKey), risk);
			else push(`${risk.product.$id}::*`, risk);
		}
		return grouped;
	});
	const risksForRow = (rowId: string, productId: string | null) => [
		...(owedRisks.get(rowId) ?? []),
		...(productId === null ? [] : (owedRisks.get(`${productId}::*`) ?? []))
	];
	const isRowOwed = (rowId: string, productId: string | null) =>
		owedRisks.has(rowId) || (productId !== null && owedRisks.has(`${productId}::*`));
	/** Severity and short breakdown for an at-risk (product, warehouse) row. */
	const rowRisk = (rowId: string, productId: string | null) => {
		const items = risksForRow(rowId, productId);
		if (items.length === 0) return null;
		let shortages = 0;
		let overdue = 0;
		let details = 0;
		for (const item of items) {
			const kind = item.reasons[0].kind;
			if (kind === 'shortage') shortages += 1;
			else if (kind === 'overdue_sale' || kind === 'overdue_purchase') overdue += 1;
			else details += 1;
		}
		const parts = [
			...(shortages > 0 ? [ctx.t('plan.board.risk_shortage', { count: shortages })] : []),
			...(overdue > 0 ? [ctx.t('plan.board.risk_overdue', { count: overdue })] : []),
			...(details > 0 ? [ctx.t('plan.board.risk_details', { count: details })] : [])
		];
		return {
			grave: shortages > 0 || overdue > 0,
			summary: parts.join(' · ')
		};
	};
	const inUnit = ({ parts: { unit } }: ProjectedStock, value: ScaledDecimal | null) =>
		`${shownText(ctx, value, unit) ?? '—'} ${shownUnit(ctx, unit)}`;
	const booksOf = (product: ProjectedStock, regionKey: string | null): Books => ({
		projection: product.projection,
		history: historyOf.get(product.$id) ?? [],
		unit: product.parts.unit,
		// until the past is read nothing is known of it: a day with no row would read as nothing held
		knownThrough: historyRead?.current ? knownThrough(product.parts.days_read_at, ctx.tz) : null,
		regionKey
	});
	/** What runs short comes first, the soonest first; then whatever moves nearest to today, before it or after. */
	const urgency = (short_from: string | null, days: ReadonlyMap<PlainDate, unknown>) =>
		short_from ??
		`9999-${String(
			Math.min(...[...days.keys()].map((date) => Math.abs(daysFrom(day.today, date) - 1)))
		).padStart(6, '0')}`;
	const warehouseNameByRegion = $derived.by(() => {
		const labels = new Map<string, string>();
		for (const product of products ?? []) {
			for (const region of product.regions) {
				if (region.region_key !== null && region.region !== null && !labels.has(region.region_key))
					labels.set(region.region_key, region.region);
			}
		}
		return labels;
	});
	type BoardRow = {
		readonly id: string;
		readonly productId: string | null;
		readonly regionKey: string | null;
		readonly scope: StockScope;
		readonly product: string;
		readonly warehouse: string;
		readonly under: string;
		readonly held: ProjectedStock | null;
		readonly books: Books | null;
		readonly undated: number;
		readonly urgency: string;
		readonly days: ReadonlyMap<PlainDate, readonly BoardItem[]>;
	};
	const unassignedScope: StockScope = scopeOf({ region_key: null });
	// Strictly per warehouse per SKU (never merged across warehouses): a SKU with activity in N warehouses shows N rows.
	const all = $derived<readonly BoardRow[]>([
		// what Kingdee holds for a product not known here has no product to open
		...[
			...Map.groupBy(
				risks.filter(({ product }) => product === null),
				({ productName }) => productName
			)
		].map(([name, rows]): BoardRow => ({
			id: name,
			productId: null,
			regionKey: null,
			scope: unassignedScope,
			product: name,
			warehouse: ctx.t('stock.availability.no_region'),
			under: '',
			held: null,
			books: null,
			undated: 0,
			urgency: urgency(null, new Map([[day.today, rows]])),
			days: new Map([
				[
					day.today,
					rows.map(({ $id, name }): BoardItem => ({
						id: $id,
						of: { kind: 'order', id: null, number: name },
						side: 'out',
						quantity: null,
						state: 'incomplete'
					}))
				]
			])
		})),
		...(products ?? []).flatMap((product) => {
			const productPast = pastOf.get(product.$id) ?? [];
			const productPastOthers = pastOthersOf.get(product.$id) ?? [];
			const regionKeys = new Set<string | null>([
				...product.projection.regions.map((region) => region.regionKey),
				...productPast.map((line) =>
					line.order?.warehouse ? regionKeyOf({ id: line.order.warehouse }) : null
				),
				...productPastOthers.map((entry) =>
					entry.warehouse ? regionKeyOf({ id: entry.warehouse }) : null
				)
			]);
			return [...regionKeys].flatMap((regionKey) => {
				const { days, undated } = boardDays(
					product.projection,
					{
						lines: productPast,
						others: productPastOthers,
						// a day before today that is shown is read; one turned to ahead leaves none to read
						from: from < day.today ? from : day.today
					},
					riskOf,
					product.parts.unit,
					day.today,
					regionKey
				);
				if (days.size === 0 && undated.length === 0) return [];
				const regionCount = product.projection.regions.find((r) => r.regionKey === regionKey);
				const regionMeta = product.regions.find((r) => r.region_key === regionKey);
				const warehouse =
					regionMeta?.region ??
					(regionKey !== null
						? (region_label?.(regionKey) ?? warehouseNameByRegion.get(regionKey) ?? regionKey)
						: null) ??
					ctx.t('stock.availability.no_region');
				const stockValue =
					regionKey === null
						? DECIMAL_ZERO
						: product.parts.stock
							? (regionCount?.stock ?? DECIMAL_ZERO)
							: null;
				const reservedValue = regionCount?.reserved ?? DECIMAL_ZERO;
				const rowScope = scopeOf({ region_key: regionKey });
				return [
					{
						id: riskRowId(product.$id, regionKey),
						productId: String(product.$id),
						regionKey,
						scope: rowScope,
						product: product.product,
						warehouse,
						under: [
							product.code,
							warehouse,
							inUnit(product, stockValue),
							...(cmpDecimal(reservedValue, DECIMAL_ZERO) > 0
								? [
										ctx.t('stock.timeline.reserved', {
											quantity: inUnit(product, reservedValue)
										})
									]
								: [])
						].join(' · '),
						held: product,
						books: booksOf(product, regionKey),
						// how many orders have no date: amber, as a detail is missing
						undated: sumDay(undated)?.orders ?? 0,
						urgency: urgency(regionCount?.shortFrom?.from ?? null, days),
						days
					}
				];
			});
		})
	]);
	let atRisk = $state(linked);
	const pickerRegions = $derived([
		...(products?.flatMap((product) => product.regions) ?? []),
		...all.map((row) => ({
			region_key: row.regionKey,
			region: row.regionKey === null ? null : row.warehouse
		}))
	]);
	const scopedAll = $derived(
		warehouseScope === 'all' ? all : all.filter((row) => row.scope === warehouseScope)
	);
	const atRiskRows = $derived(
		scopedAll.filter(({ id, productId }) => isRowOwed(id, productId)).length
	);
	// part of the past is no figure to show: then nothing is listed, and the reason is
	const rows = $derived(
		pastFailure === null
			? scopedAll
					.filter(({ id, productId }) => !atRisk || isRowOwed(id, productId))
					.sort(
						(a, b) =>
							a.urgency.localeCompare(b.urgency) ||
							a.product.localeCompare(b.product) ||
							a.warehouse.localeCompare(b.warehouse)
					)
			: []
	);
	type Row = (typeof rows)[number];
	// each row's shown days worked out once, in one sweep; a cell reads its own day
	const dayIndex = $derived(new Map(dates.map((date, index) => [date, index])));
	const daysOf = $derived(
		new Map(rows.map((row) => [row.id, row.books ? rowDays(row.books, day.today, dates) : []]))
	);
	const dayOf = (row: Row, date: PlainDate) => daysOf.get(row.id)?.[dayIndex.get(date) ?? -1];
	/** A day of a row in words: the balance it leaves, how it changed the balance, and how the balance reads. */
	const cellOf = (row: Row, date: PlainDate) => {
		const { books } = row;
		const shown = dayOf(row, date);
		const left = shown?.balance ?? null;
		if (!books || left === null) return { text: '—', change: null, tone: 'text-muted-foreground' };
		const change = shown?.change ?? null;
		const moved = change !== null && cmpDecimal(change, DECIMAL_ZERO) !== 0;
		return {
			text: shownText(ctx, left, books.unit) ?? '—',
			change: moved ? signedText(ctx, change, books.unit) : null,
			tone:
				cmpDecimal(left, DECIMAL_ZERO) < 0
					? 'font-medium text-destructive'
					: moved
						? 'font-medium'
						: 'text-muted-foreground'
		};
	};

	// the view searches and filters by what a row is called; the board draws the rows it leaves
	const listed = $derived(
		rows.map(({ id, product, warehouse, under }) => ({ id, product, warehouse, under }))
	);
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
	let viewWidth = $state(0);
	/**
	 * The days fill the width whole: as many as fit at about `DAY_REM` each, all of one width in whole pixels. The product
	 * column takes the pixels left over.
	 */
	const sizes = $derived.by(() => {
		const least = productRem * remPx;
		const room = viewWidth - least;
		if (room <= 0) return { product: least, day: DAY_REM * remPx, fit: 1 };
		const fit = Math.max(Math.floor(room / (DAY_REM * remPx)), 1);
		const day = Math.floor(room / fit);
		return { product: viewWidth - day * fit, day, fit };
	});
	const productPx = $derived(sizes.product);
	const dayPx = $derived(sizes.day);
	const scrollerOf = (table: HTMLElement) => {
		const scroller = table.closest('[data-layout="scroll"]');
		return scroller instanceof HTMLElement ? scroller : null;
	};
	const fits = (table: HTMLElement) => {
		const scroller = scrollerOf(table);
		if (!scroller) return;
		const seen = new ResizeObserver(() => {
			viewWidth = scroller.clientWidth;
		});
		seen.observe(scroller);
		return () => seen.disconnect();
	};
	/** The board opens on today, with the last days before it in sight; a day turned to opens on itself. */
	const opensOn = (shown: PlainDate | null, first: PlainDate) => (table: HTMLElement) => {
		// up to three days before today in sight, never so many that today and the day after it are not
		const before = Math.min(3, Math.floor((sizes.fit - 1) / 2));
		const days = shown === null ? Math.max(daysFrom(first, day.today) - 1 - before, 0) : 0;
		const scroller = scrollerOf(table);
		if (scroller) scroller.scrollLeft = days * dayPx;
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
	/** All a cell says, for whoever points at it or hears it read. */
	const said = (
		row: Row,
		date: PlainDate,
		cell: { readonly text: string; readonly change: string | null },
		day: DaySum | null
	) =>
		[
			row.product,
			row.warehouse,
			format({ kind: 'date' }, date, { locale: ctx.locale }),
			cell.text,
			...(cell.change === null ? [] : [cell.change]),
			...(day === null ? [] : [ordersText(day.orders), ctx.t(`plan.board.state.${day.state}`)])
		].join(' · ');
	/** A day opens that product + warehouse on that day, orders or none; the product column opens all of it. */
	const open = (row: Row, date: PlainDate) => {
		if (row.productId === null) return;
		on_open({ product: row.productId, scope: row.scope, showing: { kind: 'day', day: date } });
	};

	function exportDays() {
		const sheet = rows.map((row) => ({
			id: row.id,
			product: row.product,
			warehouse: row.warehouse,
			code: row.held?.code ?? '',
			...Object.fromEntries(
				dates.map((date) => [
					date,
					row.books ? shownQty(dayOf(row, date)?.balance ?? null, row.books.unit) : null
				])
			)
		}));
		const columns: readonly Col<Record<string, string | null>>[] = [
			{ field: 'code', label: ctx.t('models.products.fields.source_number') },
			{ field: 'product', label: ctx.t('cover.column.product') },
			{ field: 'warehouse', label: ctx.t('models.orders.fields.warehouse') },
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
				onclick={() => (turned = PlainDate.addDays(from, -count))}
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
				onclick={() => (turned = PlainDate.addDays(from, count))}
			>
				<Icon name="lucide:chevron-right" class="size-4" />
			</Button>
		</Inline>
	</Cluster>
{/snippet}

{#snippet risky()}
	<Cluster align="center" gap="xs">
		<StockRegionPicker
			{ctx}
			regions={pickerRegions}
			scope={warehouseScope}
			on_change={(next) => (warehouseScope = next)}
		/>
		<Tooltip
			text={ctx.t('plan.board.at_risk_tooltip')}
			side="bottom"
			content_class="max-w-72 whitespace-pre-line"
		>
			{#snippet trigger({ props })}
				{@const { onclick: onTipClick, ...tipProps } = props}
				<Button
					{...tipProps}
					variant={atRisk ? 'default' : 'outline'}
					aria-label={ctx.t('plan.board.at_risk')}
					aria-pressed={atRisk}
					onclick={(event) => {
						if (typeof onTipClick === 'function') onTipClick(event);
						atRisk = !atRisk;
					}}
				>
					<Icon
						name="lucide:alert-triangle"
						class={cn('size-3.5', !atRisk && atRiskRows > 0 && 'text-destructive')}
					/>
					<span class="tabular-nums">{products === null ? '—' : atRiskRows}</span>
				</Button>
			{/snippet}
		</Tooltip>
	</Cluster>
{/snippet}
{#snippet dayHead(date: PlainDate)}
	<th
		scope="col"
		style:top={`${BAND_REM}rem`}
		title={format({ kind: 'date' }, date, { locale: ctx.locale })}
		class={cn(
			'sticky z-20 h-10 snap-start border-b bg-card px-2 text-right font-medium',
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
	{@const cell = cellOf(row, date)}
	{@const moving = sumDay(row.days.get(date))}
	{@const words = said(row, date, cell, moving)}
	<td
		class={cn(
			'border-b p-0',
			weekend(date) && 'bg-muted/30',
			date === day.today && 'border-l-2 border-l-brand bg-brand/5'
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
			<span class={cn('truncate text-right', cell.tone)}>{cell.text}</span>
			<!-- the line keeps its place on a day nothing moves; both lines end at the cell's right edge -->
			<span class="flex h-3.5 items-center justify-end gap-1.5 overflow-hidden text-micro">
				{#if moving}
					<span class={cn('truncate', tones[moving.state])}>{ordersText(moving.orders)}</span>
				{/if}
				{#if cell.change}
					<span class="shrink-0 text-muted-foreground">{cell.change}</span>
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
		{ field: 'warehouse', label: ctx.t('models.orders.fields.warehouse') },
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
			style={`scroll-snap-type: x mandatory; scroll-padding-inline-start: ${productPx}px`}
		>
			<table
				class="table-fixed border-separate border-spacing-0 text-xs"
				style:width={`${productPx + dates.length * dayPx}px`}
				aria-label={ctx.t('plan.board.title')}
				{@attach fits}
				{@attach opensOn(turned, from)}
			>
				<colgroup>
					<col style:width={`${productPx}px`} />
					<col span={dates.length} style:width={`${dayPx}px`} />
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
									<span class="sticky inline-block px-2" style:left={`${productPx}px`}>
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
						{@const risk = rowRisk(row.id, row.productId)}
						<tr style:height={`${ROW_REM}rem`}>
							<th
								scope="row"
								class={cn(
									'sticky left-0 z-10 border-r border-b bg-card p-0 text-left font-normal',
									risk &&
										(risk.grave ? 'border-l-2 border-l-destructive' : 'border-l-2 border-l-warning')
								)}
							>
								<!-- the product opens its Outlook breakdown from the whole cell; undated orders open apart -->
								<div class="flex flex-col px-3">
									<button
										type="button"
										class="absolute inset-0 enabled:hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
										aria-label={[row.product, row.under, ...(risk ? [risk.summary] : [])].join(
											' · '
										)}
										title={risk
											? `${row.product} · ${row.warehouse} · ${risk.summary}`
											: `${row.product} · ${row.warehouse}`}
										disabled={row.held === null || row.productId === null}
										onclick={() =>
											row.productId !== null &&
											on_open({
												product: row.productId,
												scope: row.scope,
												showing: { kind: 'all' }
											})}
									></button>
									<span
										class={cn(
											'pointer-events-none relative truncate text-sm',
											risk &&
												(risk.grave ? 'font-medium text-destructive' : 'font-medium text-warning')
										)}
										aria-hidden="true"
									>
										{row.product}
									</span>
									<!-- the line keeps its place in every row; both lines end where the day cells' lines do -->
									<span
										class="pointer-events-none relative flex h-3.5 items-center gap-1.5 text-micro"
									>
										<span
											class="min-w-0 grow truncate text-muted-foreground tabular-nums"
											aria-hidden="true"
										>
											{row.under}
										</span>
										{#if row.undated > 0}
											{@const words = ctx.t('plan.board.undated_title', { count: row.undated })}
											<button
												type="button"
												class={cn(
													'pointer-events-auto relative shrink-0 tabular-nums after:absolute after:-inset-x-1.5 after:-inset-y-2.5 focus-visible:outline-2 focus-visible:outline-ring',
													tones.incomplete
												)}
												aria-label={words}
												title={words}
												onclick={() =>
													row.productId !== null &&
													on_open({
														product: row.productId,
														scope: row.scope,
														showing: { kind: 'undated' }
													})}
											>
												{ctx.t('plan.board.undated', { count: row.undated })}
											</button>
										{/if}
									</span>
								</div>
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
				failure={failure ?? pastFailure}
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
