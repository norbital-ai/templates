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
		Tooltip,
		cn,
		format,
		virtual_list,
		type Col,
		type ScopeBarItem
	} from '@norbital-ai/ui';
	import { PersistedState } from '@norbital-ai/ui/behaviors';
	import { Cluster, Inline, Scroll, Stack } from '@norbital-ai/ui/layout';
	import { DECIMAL_ZERO, cmpDecimal, type ScaledDecimal } from '@norbital-ai/fuselage/pure';
	import { Schema } from 'effect';
	import {
		expiryDisplay,
		knownThrough,
		reservationExpiry,
		shownQty,
		shownText,
		shownUnit,
		signedText
	} from '../../../lib/cover.js';
	import {
		balanceOn,
		boardDays,
		changeOn,
		rowDays,
		sumDay,
		type BoardItem,
		type Books,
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
	let boardWidth = $state(0);
	const narrow = $derived(boardWidth > 0 && boardWidth < 640);
	const productRem = $derived(narrow ? 9.5 : 17.5);
	const dayRem = $derived(narrow ? 6 : 7);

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
		const width = viewWidth || boardWidth;
		const least = productRem * remPx;
		const room = width - least;
		if (room <= 0) return { product: least, day: dayRem * remPx, fit: 1 };
		const fit = Math.max(Math.floor(room / (dayRem * remPx)), 1);
		const day = Math.floor(room / fit);
		return { product: width - day * fit, day, fit };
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

	// Mobile day-strip state (`< @xl` = 36rem = 576px container width)
	let mobileDay = $state<PlainDate | null>(null);
	const activeDayIndex = $derived.by(() => {
		if (dates.length === 0) return -1;
		if (mobileDay !== null) {
			const picked = dates.indexOf(mobileDay);
			if (picked >= 0) return picked;
		}
		const todayIndex = dates.indexOf(day.today);
		return todayIndex >= 0 ? todayIndex : 0;
	});
	const activeDate = $derived(activeDayIndex >= 0 ? (dates[activeDayIndex] ?? null) : null);
	const revealDay = (node: HTMLElement) => {
		node.scrollIntoView({ inline: 'center', block: 'nearest' });
	};
	const mobileCellByRow = $derived.by(() => {
		const map = new Map<
			string,
			{ readonly text: string; readonly change: string | null; readonly tone: string }
		>();
		if (activeDate === null || (boardWidth > 0 && boardWidth >= 576)) return map;
		for (const row of shownRows) {
			const { books } = row;
			const left = books ? balanceOn(books, day.today, activeDate) : null;
			if (!books || left === null) {
				map.set(row.id, { text: '—', change: null, tone: 'text-muted-foreground' });
				continue;
			}
			const change = changeOn(books, day.today, activeDate);
			const moved = change !== null && cmpDecimal(change, DECIMAL_ZERO) !== 0;
			map.set(row.id, {
				text: shownText(ctx, left, books.unit) ?? '—',
				change: moved ? signedText(ctx, change, books.unit) : null,
				tone:
					cmpDecimal(left, DECIMAL_ZERO) < 0
						? 'font-medium text-destructive'
						: moved
							? 'font-medium'
							: 'text-muted-foreground'
			});
		}
		return map;
	});
	const dayAlertTone = $derived.by(() => {
		const map = new Map<PlainDate, 'destructive' | 'warning' | 'active'>();
		if (boardWidth > 0 && boardWidth >= 576) return map;
		for (const date of dates) {
			let worst: 'destructive' | 'warning' | 'active' | null = null;
			for (const row of shownRows) {
				const moving = sumDay(row.days.get(date));
				if (!moving) continue;
				if (moving.state === 'short' || moving.state === 'late') {
					worst = 'destructive';
					break;
				}
				if (moving.state === 'incomplete') worst = 'warning';
				else if (worst === null) worst = 'active';
			}
			if (worst !== null) map.set(date, worst);
		}
		return map;
	});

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
	<Cluster align="center" gap="xs">
		{#if turned !== null}
			<Button variant="ghost" onclick={() => (turned = null)}>
				{ctx.t('stock.forecast.today')}
			</Button>
		{/if}
		<Cluster align="center" gap="xs">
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
		</Cluster>
	</Cluster>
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
		<Label for="delivery-board-unaudited-sos" class="cursor-pointer text-xs">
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
		<Label for="delivery-board-unaudited-pos" class="cursor-pointer text-xs">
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
		aria-label={meta?.formatted ?? date}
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
			class="flex size-full flex-col items-stretch justify-center px-2 tabular-nums transition-colors enabled:hover:bg-surface-hover enabled:active:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
			aria-label={[
				row.product,
				row.warehouse,
				meta?.formatted ?? date,
				cell.text,
				...(moving ? [ordersText(moving.orders), ctx.t(`plan.board.state.${moving.state}`)] : [])
			].join(' · ')}
			disabled={row.held === null}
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
		<div class="@container flex min-h-0 flex-1 flex-col gap-2" bind:clientWidth={boardWidth}>
			<!-- Mobile Container (< @xl): Day-strip switcher over product rows -->
			<div class="flex min-h-0 flex-1 flex-col gap-1.5 @xl:hidden" data-board-mobile>
				{#if dates.length > 0 && activeDate !== null}
					<div class="flex shrink-0 items-center gap-1 rounded-lg border bg-card px-1.5 py-1">
						<Button
							type="button"
							variant="ghost"
							size="icon"
							disabled={activeDayIndex <= 0}
							aria-label={ctx.t('component.period_previous')}
							onclick={() => {
								const prev = dates[activeDayIndex - 1];
								if (prev !== undefined) mobileDay = prev;
							}}
						>
							<Icon name="lucide:chevron-left" class="size-4" />
						</Button>
						<div class="min-w-0 flex-1">
							<Scroll
								axis="x"
								layout="inline"
								gap="xs"
								snap="proximity"
								fade={false}
								name={ctx.t('stock.timeline.days')}
							>
								{#each dates as date, di (date)}
									{@const meta = dateMetaByDay.get(date)}
									{@const alert = dayAlertTone.get(date)}
									<button
										type="button"
										aria-pressed={di === activeDayIndex}
										aria-label={meta?.formatted ?? date}
										{@attach di === activeDayIndex ? revealDay : undefined}
										onclick={() => (mobileDay = date)}
										class={cn(
											'relative isolate flex min-h-10 shrink-0 flex-col items-center justify-center rounded-control px-2.5 py-1 text-xs transition-colors active:bg-accent focus-visible:outline-2 focus-visible:outline-ring',
											di === activeDayIndex
												? 'bg-brand/10 font-medium text-brand-text'
												: date === day.today
													? 'font-medium text-brand-text'
													: meta?.isWeekend
														? 'text-muted-foreground/80'
														: 'text-muted-foreground'
										)}
									>
										<span class="text-micro">{meta?.weekday ?? date}</span>
										<span class="tabular-nums">{meta?.numbered ?? date}</span>
										<span class="flex h-1.5 items-center justify-center" aria-hidden="true">
											{#if alert === 'destructive'}
												<span class="size-1.5 rounded-full bg-destructive"></span>
											{:else if alert === 'warning'}
												<span class="size-1.5 rounded-full bg-warning"></span>
											{:else if alert === 'active'}
												<span class="size-1.5 rounded-full bg-brand/60"></span>
											{/if}
										</span>
									</button>
								{/each}
							</Scroll>
						</div>
						<Button
							type="button"
							variant="ghost"
							size="icon"
							disabled={activeDayIndex >= dates.length - 1}
							aria-label={ctx.t('component.period_next')}
							onclick={() => {
								const next = dates[activeDayIndex + 1];
								if (next !== undefined) mobileDay = next;
							}}
						>
							<Icon name="lucide:chevron-right" class="size-4" />
						</Button>
					</div>

					<Scroll
						name={ctx.t('plan.board.title')}
						axis="y"
						size="fill"
						class="rounded-lg border bg-card"
					>
						<ul class="divide-y divide-border">
							{#each shownRows as row (row.id)}
								{@const risk = rowRisk(row.id, row.productId)}
								{@const cell = mobileCellByRow.get(row.id) ?? {
									text: '—',
									change: null,
									tone: 'text-muted-foreground'
								}}
								{@const moving = sumDay(row.days.get(activeDate))}
								{@const unitLabel = shownUnit(ctx, row.books?.unit ?? null)}
								<li
									class={cn(
										'flex items-stretch gap-2 px-3 py-2',
										risk &&
											(risk.grave
												? 'border-l-2 border-l-destructive'
												: 'border-l-2 border-l-warning')
									)}
								>
									<button
										type="button"
										disabled={row.held === null || row.productId === null}
										class="flex min-w-0 flex-1 items-start justify-between gap-3 rounded-sm text-left transition-colors enabled:active:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
										onclick={() => open(row, activeDate)}
									>
										<div class="flex min-w-0 flex-1 flex-col gap-0.5">
											<span
												class={cn(
													'break-words text-sm font-medium',
													risk && (risk.grave ? 'text-destructive' : 'text-warning')
												)}
											>
												{row.product}
											</span>
											<span class="break-words text-xs text-muted-foreground tabular-nums">
												{row.under}
											</span>
											{#if row.reservedPill || risk}
												<Cluster gap="xs" align="center" class="pt-0.5">
													{#if row.reservedPill}
														<Badge inline variant="info" class="tabular-nums">
															{row.reservedExpiry
																? `${row.reservedPill} · ${row.reservedExpiry}`
																: row.reservedPill}
														</Badge>
													{/if}
													{#if risk}
														<span
															class={cn(
																'text-xs font-medium',
																risk.grave ? 'text-destructive' : 'text-warning'
															)}
														>
															{risk.summary}
														</span>
													{/if}
												</Cluster>
											{/if}
										</div>
										<div class="flex shrink-0 flex-col items-end gap-0.5 text-right tabular-nums">
											<span class={cn('text-sm', cell.tone)}>
												{cell.text}{#if unitLabel && cell.text !== '—'}{' '}{unitLabel}{/if}
											</span>
											{#if cell.change}
												<span class="text-xs text-muted-foreground">{cell.change}</span>
											{/if}
											{#if moving}
												<span class={cn('text-xs', tones[moving.state])}>
													{ordersText(moving.orders)}
												</span>
												{#if moving.state !== 'planned'}
													<span class="text-micro text-muted-foreground">
														{ctx.t(`plan.board.state.${moving.state}`)}
													</span>
												{/if}
											{/if}
										</div>
									</button>
									{#if row.undated > 0}
										<div class="flex shrink-0 items-center">
											<Button
												type="button"
												variant="ghost"
												class={cn('px-2 text-xs tabular-nums', tones.incomplete)}
												aria-label={ctx.t('plan.board.undated_title', { count: row.undated })}
												onclick={() =>
													row.productId !== null &&
													on_open({
														product: row.productId,
														scope: row.scope,
														showing: { kind: 'undated' }
													})}
											>
												{ctx.t('plan.board.undated', { count: row.undated })}
											</Button>
										</div>
									{/if}
								</li>
							{/each}
						</ul>
					</Scroll>
				{/if}
			</div>

			<!-- Desktop Container (>= @xl): Full Entity x Date grid -->
			<div class="hidden min-h-0 flex-1 flex-col @xl:flex">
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
											'sticky left-0 z-10 border-r border-b bg-card px-2 py-0.5 text-left font-normal',
											risk &&
												(risk.grave
													? 'border-l-2 border-l-destructive'
													: 'border-l-2 border-l-warning')
										)}
									>
										<div class="flex h-full min-w-0 items-center gap-1.5">
											<button
												type="button"
												class="flex min-w-0 flex-1 flex-col justify-center rounded-sm px-1 py-0.5 text-left transition-colors enabled:hover:bg-surface-hover enabled:active:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
												aria-label={[
													row.product,
													row.under,
													...(row.reservedHint ? [row.reservedHint] : []),
													...(risk ? [risk.summary] : [])
												].join(' · ')}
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
											>
												<span
													class={cn(
														'truncate text-sm',
														risk &&
															(risk.grave
																? 'font-medium text-destructive'
																: 'font-medium text-warning')
													)}
												>
													{row.product}
												</span>
												<span class="truncate text-micro text-muted-foreground tabular-nums">
													{row.under}
												</span>
											</button>
											{#if row.reservedPill}
												<Tooltip
													text={row.reservedHint ?? undefined}
													side="top"
													content_class="max-w-72 whitespace-normal"
												>
													{#snippet trigger({ props })}
														<Badge
															{...props}
															inline
															variant="info"
															tabindex={row.reservedHint ? 0 : undefined}
															class={cn('shrink-0 tabular-nums', row.reservedHint && 'cursor-help')}
														>
															{row.reservedExpiry
																? `${row.reservedPill} · ${row.reservedExpiry}`
																: row.reservedPill}
														</Badge>
													{/snippet}
												</Tooltip>
											{/if}
											{#if risk}
												<Tooltip
													text={risk.summary}
													side="top"
													content_class="max-w-72 whitespace-normal"
												>
													{#snippet trigger({ props })}
														<button
															{...props}
															type="button"
															aria-label={risk.summary}
															class={cn(
																'hit-expand inline-flex size-6 shrink-0 items-center justify-center rounded-sm transition-colors hover:bg-surface-hover active:bg-accent focus-visible:outline-2 focus-visible:outline-ring',
																risk.grave ? 'text-destructive' : 'text-warning'
															)}
														>
															<Icon name="lucide:triangle-alert" class="size-3.5" />
														</button>
													{/snippet}
												</Tooltip>
											{/if}
											{#if row.undated > 0}
												{@const words = ctx.t('plan.board.undated_title', { count: row.undated })}
												<Tooltip
													text={words}
													side="top"
													touch_popover={false}
													content_class="max-w-72 whitespace-normal"
												>
													{#snippet trigger({ props })}
														{@const { onclick: onTipClick, ...tipProps } = props as {
															onclick?: (event: MouseEvent) => void;
														} & Record<string, unknown>}
														<button
															{...tipProps}
															type="button"
															class={cn(
																'hit-expand shrink-0 rounded-sm px-1.5 py-1 text-micro tabular-nums transition-colors hover:bg-surface-hover active:bg-accent focus-visible:outline-2 focus-visible:outline-ring',
																tones.incomplete
															)}
															aria-label={words}
															onclick={(event) => {
																onTipClick?.(event);
																if (row.productId !== null)
																	on_open({
																		product: row.productId,
																		scope: row.scope,
																		showing: { kind: 'undated' }
																	});
															}}
														>
															{ctx.t('plan.board.undated', { count: row.undated })}
														</button>
													{/snippet}
												</Tooltip>
											{/if}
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
			</div>
		</div>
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
