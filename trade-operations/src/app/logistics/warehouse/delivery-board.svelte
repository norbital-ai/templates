<script lang="ts" module>
	/** How many days before today the board starts with. */
	export const PAST_DAYS = 14;
</script>

<script lang="ts">
	// Unified Virtual Warehouse / Delivery plan board: replaces the flat Stock table and merges Reserved as a filter.
	// Every live (Product, Warehouse) row shows current Available/Stock/Reserved + earliest reservation expiry on the
	// pinned left column, and exact daily closing balance + planned orders across every date column. Hovering any date
	// cell lists every planned order (policy-safe, zero colleague leakage); clicking opens StockForecastDrawer on that date.
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		Checkbox,
		CustomView,
		Icon,
		Label,
		TimeRangeInput,
		cn,
		format,
		virtual_list,
		type Col,
		type ScopeBarItem
	} from '@norbital-ai/ui';
	import { PersistedState } from '@norbital-ai/ui/behaviors';
	import { Inline, Scroll, Stack } from '@norbital-ai/ui/layout';
	import {
		DECIMAL_ZERO,
		addDecimal,
		cmpDecimal,
		type ScaledDecimal
	} from '@norbital-ai/fuselage/pure';
	import { Schema } from 'effect';
	import {
		expiryDisplay,
		knownThrough,
		othersName,
		reservationExpiry,
		shownQty,
		shownText,
		shownUnit,
		signedText
	} from '../../../lib/cover.js';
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
		isLive,
		pastDaysRead,
		scopeOf,
		type ProjectedStock,
		type StockScope
	} from '../../../service/stock_availability/+service.js';
	import { buildReservedGoodsView } from '../../../service/reserved_goods/+service.js';
	import ListState from '../../../lib/ui/list-state.svelte';
	import StockRegionPicker from './stock-region-picker.svelte';
	import ReportScope from '../../../lib/ui/report-scope.svelte';
	import ReportTotals from '../../../lib/ui/report-totals.svelte';
	import { downloadXlsx } from '../../../lib/xlsx.js';

	type PlanFilter = 'all' | 'at_risk' | 'reserved';

	let {
		ctx,
		products,
		region_label,
		past,
		pastOthers,
		risks,
		mine,
		planFilter = 'all',
		scope = $bindable<StockScope>('all'),
		turned = $bindable<PlainDate | null>(null),
		includeUnauditedSales = $bindable(true),
		includeUnauditedPurchases = $bindable(false),
		reservationReleaseDays = null,
		readAt = null,
		leadingScopeItems = [],
		failure,
		on_open
	}: {
		ctx: AppPageContext<'logistics/warehouse', 'stock'>;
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
		/** Active plan filter (`all` | `at_risk` | `reserved`), filtering directly on this unified timeline board. */
		planFilter?: PlanFilter;
		/** Active warehouse scope, shared across All stock / At risk / Reserved modes. */
		scope: StockScope;
		/** The first day the reader turned to; `null` starts where `PAST_DAYS` before today does. */
		turned: PlainDate | null;
		/** Include unlinked / unaudited Sales Orders in projected demand. */
		includeUnauditedSales?: boolean;
		/** Include unlinked / unaudited Purchase Orders in projected arrivals. */
		includeUnauditedPurchases?: boolean;
		/** Workspace auto-release threshold (days before due date at 08:00 if no Kingdee DO). */
		reservationReleaseDays?: number | null;
		/** Timestamp of the oldest live stock snapshot. */
		readAt?: string | null;
		/** Leading filter items (e.g., unified Delivery plan view switcher) placed ahead of warehouse and dates. */
		leadingScopeItems?: readonly ScopeBarItem[];
		failure: string | null;
		/** A product + warehouse row, with all its orders, one day's, or those with no date. */
		on_open: (opened: {
			readonly product: string;
			readonly scope: StockScope;
			readonly showing: Showing;
			readonly openOn?: 'overview' | 'movements';
		}) => void;
	} = $props();

	const LONGEST = 92;
	const ROW_REM = 3;
	const BAND_REM = 1.5;
	const day = ctx.clock('day');
	const narrow = typeof window !== 'undefined' && window.innerWidth < 640;
	const productRem = narrow ? 9.5 : 17.5;
	const DAY_REM = narrow ? 6 : 7;

	/** The first day Kingdee's books are shown for. */
	const earliest = $derived(PlainDate.addDays(day.today, -BOOK_DAYS));

	// ── the days shown, on either side of today, or from the day the viewer turned to ──
	const length = new PersistedState<number>('trade:plan-days', PAST_DAYS + 28, {
		schema: Schema.Number
	});
	const within = (date: PlainDate) => (date < earliest ? earliest : date);
	const from = $derived(within(turned ?? PlainDate.addDays(day.today, -PAST_DAYS)));
	const count = $derived(Math.min(Math.max(Math.trunc(length.current), 1), LONGEST));
	const dates = $derived(
		Array.from({ length: count }, (_, offset) => PlainDate.addDays(from, offset))
	);

	// ── past daily stock balances ──
	const historyRead = $derived(
		ctx.query.stock_balance_history(pastDaysRead(PlainDate.addDays(earliest, -1), day.today))
	);
	const history = $derived(historyRead.current?.rows ?? []);
	const historyOf = $derived(Map.groupBy(history, (row): string => row.product));
	const pastFailure = $derived(
		historyRead.error?.message ??
			(historyRead.current?.next ? ctx.t('stock.availability.incomplete') : null)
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
		if (next.to) length.current = Math.max(daysFrom(within(start), next.to), 1);
	}

	// ── each product × warehouse row ──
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
	const riskRowId = (productId: string, regionKey: string | null) =>
		`${productId}::${scopeOf({ region_key: regionKey })}`;
	const riskOf = $derived(new Map(risks.map((risk) => [risk.$id, risk])));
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
		knownThrough: historyRead?.current ? knownThrough(product.parts.days_read_at, ctx.tz) : null,
		regionKey
	});
	/** Shortages first, then rows with active reservations/movements nearest today, then stocked SKUs alphabetically. */
	const urgency = (
		short_from: string | null,
		days: ReadonlyMap<PlainDate, unknown>,
		hasReserved: boolean
	) => {
		if (short_from !== null) return `0:${short_from}`;
		if (days.size > 0) {
			const nearest = Math.min(
				...[...days.keys()].map((date) => Math.abs(daysFrom(day.today, date) - 1))
			);
			return `${hasReserved ? '1' : '2'}:${String(nearest).padStart(6, '0')}`;
		}
		return hasReserved ? '1:999999' : '3:999999';
	};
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
		readonly hasReserved: boolean;
		readonly reservedPill: string | null;
		readonly reservedExpiry: string | null;
		readonly reservedHint: string | null;
		readonly held: ProjectedStock | null;
		readonly books: Books | null;
		readonly undated: number;
		readonly urgency: string;
		readonly days: ReadonlyMap<PlainDate, readonly BoardItem[]>;
	};
	const unassignedScope: StockScope = scopeOf({ region_key: null });
	// Unified Virtual Warehouse: strictly per warehouse per SKU, including BOTH planned/reserved rows AND stocked SKUs.
	const all = $derived<readonly BoardRow[]>([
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
			hasReserved: false,
			reservedPill: null,
			reservedExpiry: null,
			reservedHint: null,
			held: null,
			books: null,
			undated: 0,
			urgency: urgency(null, new Map([[day.today, rows]]), false),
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
		...(products ?? []).filter(isLive).flatMap((product) => {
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
						from: from < day.today ? from : day.today
					},
					riskOf,
					product.parts.unit,
					day.today,
					regionKey
				);
				const regionCount = product.projection.regions.find((r) => r.regionKey === regionKey);
				const hasStock =
					regionKey !== null &&
					regionCount !== undefined &&
					(cmpDecimal(regionCount.stock, DECIMAL_ZERO) !== 0 ||
						cmpDecimal(regionCount.reserved, DECIMAL_ZERO) > 0);
				if (days.size === 0 && undated.length === 0 && !hasStock) return [];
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
				const availableValue =
					regionKey === null
						? DECIMAL_ZERO
						: product.projection.known
							? (regionCount?.available ?? DECIMAL_ZERO)
							: null;
				const reservedValue = regionCount?.reserved ?? DECIMAL_ZERO;
				const hasReserved = cmpDecimal(reservedValue, DECIMAL_ZERO) > 0;
				// Earliest reservation expiry date for this (product, warehouse)
				let earliestReservedDue: PlainDate | null = null;
				if (hasReserved) {
					for (const delivery of product.projection.deliveries) {
						if (
							delivery.line.regionKey === regionKey &&
							cmpDecimal(delivery.reserved, DECIMAL_ZERO) > 0 &&
							(earliestReservedDue === null || delivery.day < earliestReservedDue)
						) {
							earliestReservedDue = delivery.day;
						}
					}
				}
				const expShown =
					hasReserved && earliestReservedDue !== null
						? expiryDisplay(
								ctx,
								reservationExpiry(earliestReservedDue, reservationReleaseDays, day.today)
							)
						: null;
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
							warehouse,
							`${ctx.t('stock.availability.available')} ${inUnit(product, availableValue)}`,
							`${ctx.t('stock.availability.stock')} ${inUnit(product, stockValue)}`,
							product.code
						].join(' · '),
						hasReserved,
						reservedPill: hasReserved
							? ctx.t('stock.timeline.reserved', { quantity: inUnit(product, reservedValue) })
							: null,
						reservedExpiry: expShown ? expShown.text : null,
						reservedHint: expShown
							? `${inUnit(product, reservedValue)} · ${expShown.detail}`
							: null,
						held: product,
						books: booksOf(product, regionKey),
						undated: sumDay(undated)?.orders ?? 0,
						urgency: urgency(regionCount?.shortFrom?.from ?? null, days, hasReserved),
						days
					}
				];
			});
		})
	]);
	const pickerRegions = $derived([
		...(products?.flatMap((product) => product.regions) ?? []),
		...all.map((row) => ({
			region_key: row.regionKey,
			region: row.regionKey === null ? null : row.warehouse
		}))
	]);
	const scopedAll = $derived(scope === 'all' ? all : all.filter((row) => row.scope === scope));
	const rows = $derived(
		pastFailure === null
			? scopedAll
					.filter(({ id, productId, hasReserved }) => {
						if (planFilter === 'at_risk') return isRowOwed(id, productId);
						if (planFilter === 'reserved') return hasReserved;
						return true;
					})
					.sort(
						(a, b) =>
							a.urgency.localeCompare(b.urgency) ||
							a.product.localeCompare(b.product) ||
							a.warehouse.localeCompare(b.warehouse)
					)
			: []
	);
	// Compact `Your reserved / Total reserved` KPI strip when `Reserved` filter is active
	const reservedView = $derived(
		planFilter === 'reserved' && products ? buildReservedGoodsView(products, scope) : null
	);
	const fmtReservedQty = (value: ScaledDecimal, unit: string | null) => {
		const text = shownText(ctx, value, unit) ?? '0';
		const u = shownUnit(ctx, unit);
		return u ? `${text} ${u}` : text;
	};
	const hasOtherReserved = $derived(
		Boolean(reservedView?.totalsByUnit.some((u) => cmpDecimal(u.othersReserved, DECIMAL_ZERO) > 0))
	);
	const reservedSummaryLabels = $derived([
		ctx.t('stock.reserved.visible_total'),
		...(hasOtherReserved ? [ctx.t('stock.reserved.others_total')] : []),
		ctx.t('stock.reserved.grand_total')
	]);
	const reservedSummaryRows = $derived(
		reservedView
			? reservedView.totalsByUnit.map((entry) => ({
					key: entry.unit ?? 'unit',
					figures: [
						{
							label: ctx.t('stock.reserved.visible_total'),
							value: `${fmtReservedQty(entry.visibleReserved, entry.unit)} · ${ctx.t('stock.reserved.lines_count', { count: entry.visibleLines })}`
						},
						...(hasOtherReserved
							? [
									{
										label: ctx.t('stock.reserved.others_total'),
										value: `${fmtReservedQty(entry.othersReserved, entry.unit)} · ${ctx.t('stock.reserved.lines_count', { count: entry.othersLines })}`
									}
								]
							: []),
						{
							label: ctx.t('stock.reserved.grand_total'),
							value: fmtReservedQty(entry.totalReserved, entry.unit)
						}
					]
				}))
			: null
	);
	type Row = (typeof rows)[number];
	const dayIndex = $derived(new Map(dates.map((date, index) => [date, index])));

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
		overscan: 3
	});
	// Compute per-day projection balances ONLY for the visible virtualized slice (saves ~80% mount CPU).
	const visibleRows = $derived(list.slice(shownRows));
	const visibleDaysOf = $derived(
		new Map(
			visibleRows.map((row) => [row.id, row.books ? rowDays(row.books, day.today, dates) : []])
		)
	);
	const dayOf = (row: Row, date: PlainDate) =>
		visibleDaysOf.get(row.id)?.[dayIndex.get(date) ?? -1];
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
	let viewWidth = $state(0);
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
	const opensOn = (shown: PlainDate | null, first: PlainDate) => (table: HTMLElement) => {
		const before = Math.min(3, Math.floor((sizes.fit - 1) / 2));
		const days = shown === null ? Math.max(daysFrom(first, day.today) - 1 - before, 0) : 0;
		const scroller = scrollerOf(table);
		if (scroller) scroller.scrollLeft = days * dayPx;
	};
	const weekend = (date: string) => [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
	const utc = (date: string, options: Intl.DateTimeFormatOptions) =>
		new Date(`${date}T00:00:00Z`).toLocaleDateString(ctx.locale, { ...options, timeZone: 'UTC' });
	const numbered = (date: string) =>
		date === dates[0] || date.endsWith('-01')
			? utc(date, { day: 'numeric', month: 'short' })
			: String(Number(date.slice(8)));
	// Precompute per-day calendar labels & weekend flags ONCE per 42 dates (not 1,000+ times per render).
	const dateMetaByDay = $derived(
		new Map(
			dates.map((date) => [
				date,
				{
					isWeekend: weekend(date),
					weekday:
						date === day.today ? ctx.t('stock.forecast.today') : utc(date, { weekday: 'short' }),
					numbered: numbered(date),
					formatted: format({ kind: 'date' }, date, { locale: ctx.locale }),
					expiryText: expiryDisplay(ctx, reservationExpiry(date, reservationReleaseDays, day.today))
						.text
				}
			])
		)
	);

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

	/** Rich policy-safe cell breakdown computed lazily on hover/focus (zero mount cost across 1,000+ cells). */
	const cellDetails = (
		row: Row,
		date: PlainDate,
		cell: { readonly text: string; readonly change: string | null },
		moving: DaySum | null
	) => {
		const meta = dateMetaByDay.get(date);
		const unit = row.books?.unit ?? null;
		const unitLabel = shownUnit(ctx, unit);
		const header = [
			row.product,
			row.warehouse,
			meta?.formatted ?? format({ kind: 'date' }, date, { locale: ctx.locale })
		].join(' · ');
		const balanceLine = [
			`${cell.text}${unitLabel ? ` ${unitLabel}` : ''}`,
			...(cell.change === null ? [] : [`(${cell.change})`]),
			...(moving === null
				? []
				: [ordersText(moving.orders), ctx.t(`plan.board.state.${moving.state}`)])
		].join(' ');
		const items = row.days.get(date) ?? [];
		if (items.length === 0) return `${header}\n${balanceLine}`;
		const expText =
			meta?.expiryText ??
			expiryDisplay(ctx, reservationExpiry(date, reservationReleaseDays, day.today)).text;
		const orderLines = items.slice(0, 6).map((item) => {
			const who =
				item.of.kind === 'order'
					? item.of.number
					: othersName(ctx, item.side === 'out' ? 'sales' : 'purchasing', item.of.lines);
			const totalQty =
				item.quantity !== null && item.reserved !== undefined
					? addDecimal(item.quantity, item.reserved)
					: (item.quantity ?? item.reserved ?? null);
			const qtyStr = totalQty !== null ? (shownText(ctx, totalQty, unit) ?? '') : '';
			const sign = item.side === 'out' ? '−' : '+';
			const resNote =
				item.reserved !== undefined && cmpDecimal(item.reserved, DECIMAL_ZERO) > 0
					? ` (${ctx.t('stock.timeline.reserved', {
							quantity: `${shownText(ctx, item.reserved, unit) ?? ''} ${unitLabel}`.trim()
						})} · ${expText})`
					: '';
			return `• ${who}: ${qtyStr ? `${sign}${qtyStr} ${unitLabel}`.trim() : '—'}${resNote}`;
		});
		if (items.length > 6) orderLines.push(`• +${items.length - 6}…`);
		return [header, balanceLine, ...orderLines].join('\n');
	};

	const open = (row: Row, date: PlainDate) => {
		if (row.productId === null) return;
		on_open({
			product: row.productId,
			scope: row.scope,
			showing: { kind: 'day', day: date },
			openOn: 'movements'
		});
	};

	const boardTitle = $derived(
		products === null
			? ctx.t('plan.board.title')
			: readAt
				? ctx.t('stock.plan.read_at', {
						time: format({ kind: 'instant' }, readAt, { locale: ctx.locale })
					})
				: ctx.t('plan.board.title')
	);

	function exportDays() {
		const sheet = rows.map((row) => {
			const computed = row.books ? rowDays(row.books, day.today, dates) : [];
			return {
				id: row.id,
				product: row.product,
				warehouse: row.warehouse,
				code: row.held?.code ?? '',
				...Object.fromEntries(
					dates.map((date, idx) => [
						date,
						row.books ? shownQty(computed[idx]?.balance ?? null, row.books.unit) : null
					])
				)
			};
		});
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
	<Inline align="center" gap="xs" class="flex-nowrap">
		{#if turned !== null}
			<Button variant="ghost" onclick={() => (turned = null)}>
				{ctx.t('stock.forecast.today')}
			</Button>
		{/if}
		<Inline align="center" gap="xs" class="flex-nowrap">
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
	</Inline>
{/snippet}

{#snippet warehouseFilter()}
	<StockRegionPicker {ctx} regions={pickerRegions} {scope} on_change={(next) => (scope = next)} />
{/snippet}

{#snippet unauditedSalesToggle()}
	<Inline align="center" gap="xs">
		<Checkbox
			id="delivery-board-unaudited-sos"
			checked={includeUnauditedSales}
			on_checked_change={(checked) => (includeUnauditedSales = checked === true)}
		/>
		<Label for="delivery-board-unaudited-sos" class="cursor-pointer whitespace-nowrap text-xs">
			{ctx.t('stock.forecast.include_unaudited_sos')}
		</Label>
	</Inline>
{/snippet}

{#snippet unauditedPurchasesToggle()}
	<Inline align="center" gap="xs">
		<Checkbox
			id="delivery-board-unaudited-pos"
			checked={includeUnauditedPurchases}
			on_checked_change={(checked) => (includeUnauditedPurchases = checked === true)}
		/>
		<Label for="delivery-board-unaudited-pos" class="cursor-pointer whitespace-nowrap text-xs">
			{ctx.t('stock.forecast.include_unaudited_pos')}
		</Label>
	</Inline>
{/snippet}

{#snippet boardScope()}
	<ReportScope
		label={ctx.t('reports.scope.filters')}
		items={[
			...leadingScopeItems,
			{
				key: 'warehouse',
				label: ctx.t('models.orders.fields.warehouse'),
				active: scope !== 'all',
				snippet: warehouseFilter
			},
			{
				key: 'range',
				label: ctx.t('stock.timeline.days'),
				active: turned !== null,
				snippet: range
			},
			{
				key: 'unaudited_sos',
				label: ctx.t('stock.forecast.include_unaudited_sos'),
				active: !includeUnauditedSales,
				snippet: unauditedSalesToggle
			},
			{
				key: 'unaudited_pos',
				label: ctx.t('stock.forecast.include_unaudited_pos'),
				active: includeUnauditedPurchases,
				snippet: unauditedPurchasesToggle
			}
		]}
	/>
{/snippet}
{#snippet dayHead(date: PlainDate)}
	{@const meta = dateMetaByDay.get(date)}
	<th
		scope="col"
		style:top={`${BAND_REM}rem`}
		title={meta?.formatted ?? date}
		class={cn(
			'sticky z-20 h-10 snap-start border-b bg-card px-2 text-right font-medium',
			meta?.isWeekend && 'bg-muted text-muted-foreground',
			date === day.today &&
				'border-l-2 border-l-brand bg-linear-to-b from-brand/10 to-brand/10 text-brand-text'
		)}
	>
		<span class="block text-micro font-normal">
			{meta?.weekday ?? date}
		</span>
		<span class="block tabular-nums">{meta?.numbered ?? date}</span>
	</th>
{/snippet}
{#snippet dayCell(row: Row, date: PlainDate)}
	{@const meta = dateMetaByDay.get(date)}
	{@const cell = cellOf(row, date)}
	{@const moving = sumDay(row.days.get(date))}
	<td
		class={cn(
			'border-b p-0',
			meta?.isWeekend && 'bg-muted/30',
			date === day.today && 'border-l-2 border-l-brand bg-brand/5'
		)}
	>
		<button
			type="button"
			class="flex size-full flex-col items-stretch justify-center px-2 tabular-nums enabled:hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
			aria-label={`${row.product} · ${row.warehouse} · ${meta?.formatted ?? date} · ${cell.text}`}
			disabled={row.held === null}
			onpointerenter={(event) => {
				event.currentTarget.title = cellDetails(row, date, cell, moving);
			}}
			onfocus={(event) => {
				event.currentTarget.title = cellDetails(row, date, cell, moving);
			}}
			onclick={() => open(row, date)}
		>
			<span class={cn('truncate text-right', cell.tone)}>{cell.text}</span>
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

{#snippet reservedBoardSummary()}
	<ReportTotals
		rows={failure === null ? reservedSummaryRows : null}
		labels={reservedSummaryLabels}
	/>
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
	summary={planFilter === 'reserved' ? reservedBoardSummary : undefined}
	toolbar={{
		title: boardTitle,
		description: ctx.t('plan.board.basis'),
		new: false,
		trailing: boardScope,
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
					{#each visibleRows as row (row.id)}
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
								<div class="flex flex-col px-3">
									<button
										type="button"
										class="absolute inset-0 enabled:hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
										aria-label={[
											row.product,
											row.under,
											...(row.reservedHint ? [row.reservedHint] : []),
											...(risk ? [risk.summary] : [])
										].join(' · ')}
										title={[
											`${row.product} · ${row.warehouse}`,
											...(row.reservedHint ? [row.reservedHint] : []),
											...(risk ? [risk.summary] : [])
										].join('\n')}
										disabled={row.held === null || row.productId === null}
										onclick={() =>
											row.productId !== null &&
											on_open({
												product: row.productId,
												scope: row.scope,
												showing: { kind: 'all' },
												...(row.hasReserved || planFilter === 'reserved'
													? { openOn: 'movements' as const }
													: {})
											})}
									></button>
									<span class="pointer-events-none relative flex items-center gap-1.5">
										<span
											class={cn(
												'min-w-0 grow truncate text-sm',
												risk &&
													(risk.grave ? 'font-medium text-destructive' : 'font-medium text-warning')
											)}
											aria-hidden="true"
										>
											{row.product}
										</span>
										{#if row.reservedPill}
											<Badge inline variant="info" class="shrink-0 tabular-nums">
												{row.reservedExpiry
													? `${row.reservedPill} · ${row.reservedExpiry}`
													: row.reservedPill}
											</Badge>
										{/if}
									</span>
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
						: planFilter === 'at_risk'
							? 'plan.board.no_risk'
							: planFilter === 'reserved'
								? 'stock.reserved.empty'
								: 'stock.timeline.empty'
				)}
			/>
		</Stack>
	{/snippet}
</CustomView>
