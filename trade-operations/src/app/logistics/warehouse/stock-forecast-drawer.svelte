<script lang="ts">
	// One product: what can be reserved in each region, the projection of every delivery over all regions, and where
	// reserved goods are managed.
	import { untrack } from 'svelte';
	import { PlainDate } from '@norbital-ai/fuselage';
	import {
		DECIMAL_ZERO,
		addDecimal,
		cmpDecimal,
		subDecimal,
		type ScaledDecimal
	} from '@norbital-ai/fuselage/pure';
	import {
		Alert,
		Badge,
		Button,
		Chart,
		Checkbox,
		EmptyState,
		Label,
		SegmentedControl,
		Sheet,
		Table,
		format,
		type Col,
		Icon,
		Tabs
	} from '@norbital-ai/ui';
	import { Bound, Inline, Stack, Scroll } from '@norbital-ai/ui/layout';
	import {
		PICKED_ROW,
		expiryDisplay,
		flagText,
		knownThrough,
		orderInAll,
		orderTotalsFor,
		reservableQty,
		reservationActions,
		reservationExpiry,
		shownText,
		shownUnit,
		type ReservationKind,
		type StockViewerCtx
	} from '../../../lib/cover.js';
	import { dayFigures, type Showing } from '../../../service/delivery_board/+service.js';
	import {
		BOOK_DAYS,
		firstShort,
		project,
		supplyPoints,
		type Answer,
		type Delivery,
		type Flag,
		type OpenLine,
		type Uncounted
	} from '../../../service/projection/+service.js';
	import { qtyToDisplay, regionKeyOf, toBaseQty } from '../../../service/quantities/+service.js';
	import {
		pastDaysRead,
		type ProductStock,
		type StockFigures,
		type StockScope
	} from '../../../service/stock_availability/+service.js';
	import CoverAnswer from '../../../lib/ui/cover-answer.svelte';
	import ReservationDialog, {
		type ReservationIntent
	} from '../../../lib/ui/reservation-dialog.svelte';
	import DeliveryActions from '../../../lib/ui/delivery-actions.svelte';
	import DayTotals from './day-totals.svelte';
	import PastDay from './past-day.svelte';
	import Quantity from '../../../lib/ui/quantity.svelte';

	/** Days of past stock left of today. */
	const HISTORY_DAYS = 14;

	let {
		ctx,
		product,
		region_label,
		opens_on = 'overview',
		showing = { kind: 'all' },
		initial_scope = 'all',
		includeUnauditedSales = $bindable(true),
		includeUnauditedPurchases = $bindable(false),
		reservation_release_days = null,
		on_close
	}: {
		ctx: StockViewerCtx;
		product: ProductStock;
		/** Resolves a canonical warehouse key (`warehouse:<id>`) to its display name, including past-only warehouses. */
		region_label?: ((regionKey: string | null) => string | null) | undefined;
		/** Which of its two views it opens on, and which of its orders that lists. */
		opens_on?: 'overview' | 'movements';
		showing?: Showing;
		/** Initial warehouse scope from the Stock tab; defaults to `'all'` (or the sole warehouse when only one exists). */
		initial_scope?: StockScope;
		/** Include unlinked / unaudited Sales Orders in projected demand. */
		includeUnauditedSales?: boolean;
		/** Include unlinked / unaudited Purchase Orders in projected arrivals. */
		includeUnauditedPurchases?: boolean;
		/** Workspace auto-release threshold (days before delivery date at 08:00 if no Kingdee DO). */
		reservation_release_days?: number | null;
		on_close: () => void;
	} = $props();

	const day = ctx.clock('day');
	const today = $derived(day.today);
	let horizon = $state<'14' | '30' | '60' | 'all'>('30');
	let selectedScope = $state<StockScope>(
		untrack(() =>
			initial_scope !== 'all'
				? initial_scope
				: product.regions.length === 1
					? (product.regions[0]?.region_key ?? 'none')
					: 'all'
		)
	);
	const activeRegionKey = $derived<string | null | undefined>(
		selectedScope === 'all' ? undefined : selectedScope === 'none' ? null : selectedScope
	);
	const warehouseLabel = (regionKey: string | null) =>
		product.regions.find((r) => r.region_key === regionKey)?.region ??
		(regionKey !== null ? (region_label?.(regionKey) ?? regionKey) : null) ??
		ctx.t('stock.availability.no_region');
	const matchesScope = (line: OpenLine) =>
		activeRegionKey === undefined || line.regionKey === activeRegionKey;
	let shown = $state<Showing>(untrack(() => showing));
	const selectedDate = $derived(shown.kind === 'day' ? shown.day : null);
	let tab = $state<'overview' | 'movements'>(untrack(() => opens_on));
	let intent = $state<ReservationIntent | null>(null);
	/** A picked day that has passed: it is told from what was planned for it, not from the projection. */
	const pastDay = $derived(
		selectedDate !== null && selectedDate < today ? PlainDate.parse(selectedDate) : undefined
	);

	const unit = $derived(product.parts.unit);

	// every past day a sheet can open on, and the day before the first of them: the product's months, and no further back
	const historyRead = $derived(
		ctx.query.stock_balance_history(
			pastDaysRead(PlainDate.addDays(today, -BOOK_DAYS - 1), today, {
				source: product.source_id,
				product: product.$id
			})
		)
	);
	const history = $derived(historyRead.current?.rows ?? []);
	/** A past that was read in part says too little to show: then no past day is known. */
	const known = $derived(
		historyRead.current && !historyRead.current.next
			? knownThrough(product.parts.days_read_at, ctx.tz)
			: null
	);
	const projection = $derived(
		project({
			today,
			stock: product.parts.stock,
			unit,
			lines: product.parts.lines,
			datedAhead: product.parts.dated_ahead,
			includeUnauditedSales,
			includeUnauditedPurchases
		})
	);

	const unitName = $derived(shownUnit(ctx, unit));
	const fmt = (value: ScaledDecimal | null) => shownText(ctx, value, unit) ?? '—';
	const point = (value: number | null) =>
		value === null ? null : Number(qtyToDisplay(String(value), unit) ?? value);
	const aheadDays = $derived.by(() => {
		if (horizon !== 'all') return Number(horizon);
		const steps =
			activeRegionKey === undefined
				? projection.steps
				: (projection.regions.find((r) => r.regionKey === activeRegionKey)?.steps ?? []);
		const last = steps.at(-1)?.day;
		if (!last || last <= today) return 60;
		return Math.min(Math.max(60, PlainDate.diffDays(last, today)), 365);
	});
	const chartData = $derived(
		supplyPoints(projection, {
			today,
			unit,
			ahead: aheadDays,
			back: HISTORY_DAYS,
			history,
			known_through: known,
			...(activeRegionKey !== undefined ? { regionKey: activeRegionKey } : {})
		}).map(({ date, past, needed, available }) => ({
			date,
			past: point(past),
			needed: point(needed),
			available: point(available)
		}))
	);
	const counted = ['stock', 'reserved', 'due', 'available'] as const;
	/** What can be reserved is each warehouse's own: one row for each, and all of them together where there are several. */
	const figures = $derived.by(() => {
		const row = (id: string, region: string, held: StockFigures) => ({
			$id: id,
			region,
			stock: qtyToDisplay(held.stock, unit),
			reserved: qtyToDisplay(held.reserved, unit),
			due: qtyToDisplay(held.due, unit),
			available: qtyToDisplay(held.available, unit)
		});
		const zero = projection.known ? '0' : null;
		const scopedMissing =
			initial_scope !== 'all' &&
			!product.regions.some((held) => (held.region_key ?? 'none') === initial_scope)
				? [
						row(initial_scope, warehouseLabel(initial_scope === 'none' ? null : initial_scope), {
							stock: projection.stocked ? '0' : null,
							reserved: zero,
							due: zero,
							available: zero
						})
					]
				: [];
		const regions = [
			...product.regions.map((held) =>
				row(held.region_key ?? 'none', held.region ?? ctx.t('stock.availability.no_region'), held)
			),
			...scopedMissing
		];
		return regions.length === 1
			? regions
			: [...regions, row('all', ctx.t('stock.availability.all_regions'), product)];
	});
	const short = $derived(firstShort(projection, activeRegionKey));
	/** How many order lines a line stands for: one, or as many of others' as it counts together. */
	const linesOf = (line: OpenLine) => (line.kind === 'others' ? line.lines : 1);
	/** What is counted on no day, counted by deliveries and purchases. */
	const countUncounted = (why: Uncounted['why']) => {
		const lines = projection.uncounted.filter((one) => one.why === why && matchesScope(one.line));
		const count = (direction: OpenLine['direction']) =>
			lines.reduce((sum, { line }) => sum + (line.direction === direction ? linesOf(line) : 0), 0);
		return { sales: count('sales'), purchases: count('purchasing') };
	};
	/** What the reader must know before the figures, in one notice. */
	const notices = $derived([
		...(projection.stocked && !projection.known ? [ctx.t('stock.forecast.unknown_banner')] : []),
		...(short
			? [
					ctx.t('stock.forecast.short_banner', {
						by: fmt(short.by),
						from: format({ kind: 'date' }, short.from, { locale: ctx.locale }),
						unit: unitName
					})
				]
			: []),
		...(['no_date', 'passed'] as const).flatMap((why) => {
			const uncounted = countUncounted(why);
			return uncounted.sales + uncounted.purchases > 0
				? [ctx.t(`stock.forecast.uncounted.${why}`, uncounted)]
				: [];
		})
	]);

	const storedRead = $derived(
		ctx.query.order_lines({
			name: 'flow',
			where: {
				product: { eq: product.$id },
				open_qty: { gt: '0' },
				order: { is: { active: { eq: true }, direction: { eq: 'sales' } } }
			},
			aggregate: { by: ['unit', 'order.warehouse'], sum: ['open_qty'] },
			limit: 500
		})
	);
	/** What requests waiting for approval want beyond the approved lines: no figure here counts it. */
	const waiting = $derived.by(() => {
		if (!storedRead.current || !unit) return null;
		const total = (lines: readonly { readonly openQty: string; readonly unit: string }[]) =>
			lines
				.flatMap((line) => toBaseQty(line.openQty, line.unit, unit) ?? [])
				.reduce(addDecimal, DECIMAL_ZERO);
		const more = subDecimal(
			total(
				storedRead.current.rows
					.filter(({ key }) => {
						if (activeRegionKey === undefined) return true;
						const wh = key['order.warehouse'];
						return (wh ? regionKeyOf({ id: wh }) : null) === activeRegionKey;
					})
					.map(({ key, sum }) => ({
						openQty: sum?.open_qty ?? '0',
						unit: key.unit
					}))
			),
			total(
				product.parts.lines.filter(
					(line) =>
						line.direction === 'sales' &&
						(line.kind === 'others' || line.orderId !== null) &&
						matchesScope(line)
				)
			)
		);
		return cmpDecimal(more, DECIMAL_ZERO) > 0 ? more : null;
	});

	const actorId = $derived(ctx.actor?.kind === 'member' ? ctx.actor.id : null);
	/** A row of an order opens it: the reader reads the order whole, as they read its line. The lines of others never do. */
	const canOpen = (row: SheetRow) => row.orderId !== null;

	/**
	 * The list as it is walked: what is not counted, then reserved goods, then what arrives and what is wanted, day by day.
	 * The lines of orders the reader may not read are one row a day, by how many they are, where they stand last.
	 */
	const sheet = $derived.by(() => {
		const until = horizon === 'all' ? null : PlainDate.addDays(today, Number(horizon));
		type Entry = {
			readonly $id: string;
			/** Its own, or what it shares with the lines of others told with it on one row. */
			readonly key: string;
			readonly day: PlainDate | null;
			readonly arrival: boolean;
			/** What is reserved for its deliveries, rather than what they still want. */
			readonly held: boolean;
			readonly line: OpenLine;
			readonly lines: number;
			/** The deliveries it tells, in the order they were walked: its answer and its buttons. */
			readonly deliveries: readonly Delivery[];
			readonly quantity: ScaledDecimal | null;
			readonly left: ScaledDecimal | null;
			readonly flags: readonly Flag[];
		};
		const entry = (
			part: string,
			line: OpenLine,
			told: Omit<Entry, 'key' | 'line' | 'lines'>
		): Entry => ({
			...told,
			line,
			lines: linesOf(line),
			key:
				line.kind === 'order'
					? told.$id
					: [part, told.day, line.direction, line.linked, line.regionKey ?? ''].join(':')
		});
		const ofDelivery = (delivery: Delivery, held: boolean) =>
			entry(held ? 'held' : 'walked', delivery.line, {
				$id: `${delivery.line.lineId}:${held ? 'reserved' : 'open'}`,
				day: delivery.day,
				arrival: false,
				held,
				deliveries: [delivery],
				quantity: held ? delivery.reserved : delivery.rest,
				left: held ? null : delivery.left,
				// a reservation may itself wait for an approval
				flags: delivery.flags.filter((flag) => !held || flag === 'held')
			});
		const walked = [
			...projection.arrivals.map((arrival) =>
				entry('walked', arrival.line, {
					$id: arrival.line.lineId,
					day: arrival.day,
					arrival: true,
					held: false,
					deliveries: [],
					quantity: arrival.quantity,
					left: null,
					flags: [
						...(arrival.line.regionKey === null &&
						(arrival.line.kind === 'others' || arrival.line.orderId !== null)
							? (['no_warehouse'] as const)
							: []),
						...(arrival.line.unaudited ? (['unaudited'] as const) : [])
					]
				})
			),
			...projection.deliveries
				.filter(
					({ rest, answer }) => cmpDecimal(rest, DECIMAL_ZERO) > 0 || answer.kind === 'unknown'
				)
				.map((delivery) => ofDelivery(delivery, false))
		]
			// what arrives on a day can go out that day; deliveries keep the order they were walked in
			.map((one, index) => ({ one, index }))
			.sort(
				(a, b) =>
					(a.one.day ?? '').localeCompare(b.one.day ?? '') ||
					Number(b.one.arrival) - Number(a.one.arrival) ||
					a.index - b.index
			)
			.map(({ one }) => one);
		// what is not counted comes first, what has no date before what is late: each counts for nothing until it has a
		// date, and what is late stays on its own day, as on the board
		const uncounted = [
			...projection.uncounted.filter(({ why }) => why === 'no_date'),
			...projection.uncounted.filter(({ why }) => why === 'passed')
		].map(({ line, why }) =>
			entry(why, line, {
				$id: line.lineId,
				day: line.date,
				arrival: line.direction === 'purchasing',
				held: false,
				deliveries: [],
				quantity: unit ? toBaseQty(line.openQty, line.unit, unit) : null,
				left: null,
				flags: []
			})
		);
		// what is reserved is always listed: whoever asks for goods looks for who holds them
		const held = projection.deliveries
			.filter(({ reserved }) => cmpDecimal(reserved, DECIMAL_ZERO) > 0)
			.map((delivery) => ofDelivery(delivery, true));
		const listed = [
			...uncounted,
			...held,
			// a day picked on the timeline may lie further ahead; "All" shows every future delivery
			...walked.filter((one) => selectedDate !== null || until === null || (one.day ?? '') <= until)
		].filter(
			(one) =>
				matchesScope(one.line) &&
				(shown.kind === 'all'
					? true
					: shown.kind === 'day'
						? one.day === shown.day
						: one.day === null)
		);
		// the lines of others of one day are one row, where the last of them stands
		const merged = new Map<string, Entry>();
		for (const one of listed) {
			const was = merged.get(one.key);
			merged.delete(one.key);
			merged.set(
				one.key,
				was
					? {
							...one,
							$id: was.$id,
							lines: was.lines + one.lines,
							deliveries: [...was.deliveries, ...one.deliveries],
							quantity:
								was.quantity && one.quantity ? addDecimal(was.quantity, one.quantity) : null,
							flags: [...new Set([...was.flags, ...one.flags])]
						}
					: one
			);
		}
		const told = new Map<string, Pick<Entry, 'deliveries' | 'held'>>();
		const rows = [];
		let othersSalesQty: ScaledDecimal = DECIMAL_ZERO;
		let othersSalesLines = 0;
		let othersPurchaseQty: ScaledDecimal = DECIMAL_ZERO;
		let othersPurchaseLines = 0;
		for (const one of merged.values()) {
			const { line } = one;
			if (line.kind === 'others') {
				if (line.direction === 'sales') {
					othersSalesLines += one.lines;
					if (one.quantity) othersSalesQty = addDecimal(othersSalesQty, one.quantity);
				} else {
					othersPurchaseLines += one.lines;
					if (one.quantity) othersPurchaseQty = addDecimal(othersPurchaseQty, one.quantity);
				}
				continue;
			}
			told.set(one.$id, one);
			rows.push({
				$id: one.$id,
				day: one.day,
				arrival: one.arrival,
				held: one.held,
				date: line.date,
				orderId: line.orderId,
				orderNumber: line.orderNumber,
				batchLabel: line.batchLabel,
				ownerName: line.ownerName,
				direction: line.direction,
				linked: line.linked,
				warehouseName:
					activeRegionKey === undefined && product.regions.length > 1
						? warehouseLabel(line.regionKey)
						: null,
				quantity: `${line.direction === 'sales' ? '−' : '+'}${fmt(one.quantity)}`,
				partialReserved:
					one.deliveries.length === 1 &&
					one.deliveries[0] &&
					cmpDecimal(one.deliveries[0].reserved, DECIMAL_ZERO) > 0 &&
					cmpDecimal(one.deliveries[0].rest, DECIMAL_ZERO) > 0
						? `${fmt(one.deliveries[0].reserved)} / ${fmt(one.deliveries[0].open)} ${unitName}`
						: null,
				left: one.left === null ? '—' : fmt(one.left),
				short: one.left !== null && cmpDecimal(one.left, DECIMAL_ZERO) < 0,
				flags: one.flags
			});
		}
		return {
			rows,
			told,
			othersSummary:
				othersSalesLines > 0 || othersPurchaseLines > 0
					? {
							salesQty: othersSalesQty,
							salesLines: othersSalesLines,
							purchaseQty: othersPurchaseQty,
							purchaseLines: othersPurchaseLines
						}
					: null
		};
	});
	const rows = $derived(sheet.rows);
	const othersSummary = $derived(sheet.othersSummary);
	/** The answer of a row: what is reserved, or how its deliveries stand, short by all they are short of. */
	const answerOf = (row: SheetRow): Answer | null => {
		const found = sheet.told.get(row.$id);
		const last = found?.deliveries.at(-1);
		if (!found || !last) return null;
		if (found.held) return { kind: 'reserved' };
		const short = found.deliveries.flatMap(({ answer }) =>
			answer.kind === 'short' ? [answer] : []
		);
		return short.length === 0
			? last.answer
			: {
					kind: 'short',
					by: short.map(({ by }) => by).reduce(addDecimal, DECIMAL_ZERO),
					until: short.at(-1)?.until ?? null
				};
	};
	const canTransfer = $derived(ctx.for('manager') !== null);
	const actionsOf = (row: SheetRow) => {
		const found = sheet.told.get(row.$id);
		const [delivery] = found?.deliveries ?? [];
		return found && delivery
			? reservationActions(delivery, actorId, canTransfer)
					.filter((kind) => (found.held ? kind !== 'reserve' : kind === 'reserve'))
					.map((kind) => ({ kind, delivery }))
			: [];
	};
	const disabledActionsOf = (row: SheetRow): Readonly<Partial<Record<ReservationKind, string>>> => {
		const reserveAction = actionsOf(row).find((a) => a.kind === 'reserve');
		if (!reserveAction) return {};
		if (!product.stock_fresh) return { reserve: ctx.t('orders.create.reserve_stale') };
		const region = projection.regions.find(
			(r) => r.regionKey === reserveAction.delivery.line.regionKey
		);
		if (cmpDecimal(reservableQty(reserveAction.delivery, region, today), DECIMAL_ZERO) <= 0) {
			return {
				reserve: ctx.t('orders.fulfillment.reserve_unavailable_hint', {
					unit: unitName,
					warehouse: warehouseLabel(reserveAction.delivery.line.regionKey)
				})
			};
		}
		return {};
	};
	type SheetRow = (typeof rows)[number];
	const totals = $derived(
		orderTotalsFor(ctx, [...new Set(rows.flatMap(({ orderId }) => orderId ?? []))])
	);
	const totalOf = $derived(new Map(totals?.current?.rows.map((order) => [order.id, order])));
	const shownRows = $derived(
		rows.map((row) => ({
			...row,
			...orderInAll(ctx, row.orderId === null ? undefined : totalOf.get(row.orderId))
		}))
	);
	const books = $derived({
		projection,
		history,
		unit,
		knownThrough: known,
		...(activeRegionKey !== undefined ? { regionKey: activeRegionKey } : {})
	});
	/** A picked day from today on. */
	const nextDay = $derived(
		selectedDate !== null && selectedDate >= today ? PlainDate.parse(selectedDate) : undefined
	);

	/** The row whose actions stand at the foot of the sheet. */
	let pickedId = $state<string | null>(null);
	const picked = $derived(rows.find((row) => row.$id === pickedId) ?? null);
	const act = (row: SheetRow, kind: ReservationKind) => {
		intent = actionsOf(row).find((action) => action.kind === kind) ?? null;
	};
	const openOrder = (row: SheetRow) => {
		on_close();
		if (row.orderId) ctx.open('orders', row.orderId);
	};
	const inUnit = (text: string) => (unitName ? `${text} (${unitName})` : text);
	const columns = $derived<readonly Col<(typeof shownRows)[number]>[]>([
		{ field: 'orderNumber', label: ctx.t('stock.forecast.col_order'), cell: orderCell },
		{
			field: 'held',
			card_label: ctx.t('cover.answer.label'),
			label: ctx.t('cover.answer.label'),
			cell: answerCell,
			width: 212
		},
		{
			field: 'quantity',
			label: inUnit(ctx.t('cover.column.quantity')),
			align: 'end',
			cell: deltaCell
		},
		{
			field: 'order_total',
			label: ctx.t('plan.day.order_total'),
			width: 150,
			kind: { kind: 'text', optional: true },
			align: 'end'
		},
		{ field: 'date', label: ctx.t('stock.forecast.col_date'), cell: dateCell },
		{
			field: 'left',
			hide: 'narrow',
			label: inUnit(ctx.t('stock.forecast.col_left')),
			align: 'end',
			cell: leftCell
		}
	]);
</script>

{#snippet dateCell({ row }: { row: SheetRow })}
	{#if row.date}
		{format({ kind: 'date' }, row.date, { locale: ctx.locale })}
	{:else}
		<span class="text-muted-foreground">—</span>
	{/if}
{/snippet}

{#snippet deltaCell({ row }: { row: SheetRow })}
	<span
		class={row.arrival
			? 'font-medium tabular-nums text-success'
			: 'font-medium tabular-nums text-foreground'}
	>
		{row.quantity}
	</span>
{/snippet}

{#snippet leftCell({ row }: { row: SheetRow })}
	<span class={row.short ? 'font-medium tabular-nums text-destructive' : 'tabular-nums'}>
		{row.left}
	</span>
{/snippet}

{#snippet orderCell({ row }: { row: (typeof shownRows)[number] })}
	<span class="font-medium tabular-nums">{row.orderNumber}</span>
	{#if row.batchLabel}
		{' '}<span class="text-xs text-muted-foreground">({row.batchLabel})</span>
	{/if}
	{#if row.order_items}
		{' '}<span class="text-xs text-muted-foreground">{row.order_items}</span>
	{/if}
	{#if row.ownerName}
		{' '}<span class="text-xs text-muted-foreground">{row.ownerName}</span>
	{/if}
	{#if row.warehouseName}
		<Badge inline variant="outline">{row.warehouseName}</Badge>
	{/if}
	{#if row.partialReserved}
		<Badge inline variant="info">
			{ctx.t('cover.partial_reserved', { progress: row.partialReserved })}
		</Badge>
	{/if}
	{#each row.flags as flag (flag)}
		<Badge inline variant="outline">{flagText(ctx, flag)}</Badge>
	{/each}
{/snippet}

{#snippet answerCell({ row }: { row: SheetRow })}
	{@const answer = answerOf(row)}
	{#if answer}
		<Inline align="center" gap="xs">
			<CoverAnswer {ctx} {answer} {unit} />
			{#if row.held && row.date}
				{@const exp = expiryDisplay(
					ctx,
					reservationExpiry(row.date, reservation_release_days, today)
				)}
				<span class="inline-flex" title={exp.detail}>
					<Badge inline variant={exp.tone}>{exp.text}</Badge>
				</span>
			{/if}
		</Inline>
	{:else if row.date === null}
		<Badge inline variant="warning">{ctx.t('stock.forecast.undated')}</Badge>
	{:else if row.arrival && !row.linked}
		<!-- a purchase not in Kingdee yet cannot be late -->
		<Badge inline variant="outline">{ctx.t('stock.forecast.status_draft_po')}</Badge>
	{:else if row.date < today}
		<Badge inline variant="destructive">
			{ctx.t(row.arrival ? 'plan.risk.overdue_purchase' : 'plan.risk.overdue_sale')}
		</Badge>
	{:else if row.arrival}
		<Badge inline variant="info">{ctx.t('stock.forecast.status_arriving')}</Badge>
	{/if}
{/snippet}

{#snippet horizonControl()}
	<span class="text-xs text-muted-foreground">{ctx.t('stock.forecast.horizon')}</span>
	<SegmentedControl
		label={ctx.t('stock.forecast.horizon')}
		value={horizon}
		on_change={(next) => {
			if (next === '14' || next === '30' || next === '60' || next === 'all') horizon = next;
		}}
		options={[
			{ value: '14', label: ctx.t('stock.forecast.horizon_days', { days: 14 }) },
			{ value: '30', label: ctx.t('stock.forecast.horizon_days', { days: 30 }) },
			{ value: '60', label: ctx.t('stock.forecast.horizon_days', { days: 60 }) },
			{ value: 'all', label: ctx.t('stock.forecast.horizon_all') }
		]}
	/>
{/snippet}
{#snippet overview()}
	<Scroll name={ctx.t('stock.forecast.tab_overview')} size="fill" inset>
		<Stack gap="md">
			{#if notices.length > 0}
				<Alert.Root variant={short ? 'destructive' : 'warning'} size="sm">
					<Alert.Description>
						{#each notices as notice (notice)}<p>{notice}</p>{/each}
					</Alert.Description>
				</Alert.Root>
			{/if}

			<table class="w-full text-sm">
				<thead class="text-xs text-muted-foreground">
					<tr>
						<th class="pb-1 text-start font-normal">
							{ctx.t('models.orders.fields.warehouse')}
						</th>
						{#each counted as field (field)}
							<th class="pb-1 ps-3 text-end font-normal">{ctx.t(`stock.availability.${field}`)}</th>
						{/each}
					</tr>
				</thead>
				<tbody>
					{#each figures as held (held.$id)}
						<tr
							class={[
								figures.length > 1 && 'cursor-pointer transition-colors hover:bg-muted/50',
								figures.length > 1 && selectedScope === held.$id && 'bg-brand/10 font-medium'
							]}
							onclick={() => {
								if (figures.length > 1) selectedScope = held.$id;
							}}
						>
							<td class="py-1">{held.region}</td>
							{#each counted as field (field)}
								<td class="py-1 ps-3 text-end">
									<Quantity {ctx} value={held[field]} unit={unitName} />
								</td>
							{/each}
						</tr>
					{/each}
				</tbody>
			</table>
			{#if waiting}
				<p class="text-xs text-muted-foreground">
					{ctx.t('stock.forecast.waiting', { quantity: fmt(waiting), unit: unitName })}
				</p>
			{/if}

			<Inline align="center" justify="end" gap="sm">{@render horizonControl()}</Inline>
			<Bound height="18rem">
				{#if projection.known}
					<Chart
						{ctx}
						kind="line"
						interpolation="step"
						of={chartData}
						x="date"
						y={['past', 'available', 'needed']}
						bucket_buttons={false}
						selected={selectedDate}
						reference_lines={[
							{
								axis: 'x',
								value: today,
								label: ctx.t('stock.forecast.today'),
								tone: 'muted',
								dashed: true
							}
						]}
						series_styles={{
							past: { label: ctx.t('stock.forecast.past'), color: 'var(--chart-1)' },
							available: {
								label: ctx.t('stock.forecast.col_there'),
								color: 'var(--chart-3)'
							},
							needed: {
								label: ctx.t('stock.forecast.col_wanted'),
								color: 'var(--destructive)',
								dashed: true
							}
						}}
						on_select={(bucket) => {
							shown = { kind: 'day', day: bucket.x };
							tab = 'movements';
						}}
					/>
				{:else}
					<EmptyState size="fill" title={ctx.t('stock.forecast.no_chart_data')} />
				{/if}
			</Bound>
		</Stack>
	</Scroll>
{/snippet}
{#snippet pickedDay()}
	{#if shown.kind !== 'all'}
		<Button variant="outline" onclick={() => (shown = { kind: 'all' })}>
			{shown.kind === 'day'
				? ctx.t('stock.forecast.filtered_day', {
						date: format({ kind: 'date' }, shown.day, { locale: ctx.locale })
					})
				: ctx.t('stock.forecast.filtered_undated')}
			<Icon name="lucide:x" class="size-3.5" />
		</Button>
	{/if}
{/snippet}
{#snippet movementControls()}
	{@render pickedDay()}
	<Inline align="center" gap="sm" class="flex-wrap ps-1">
		<Inline align="center" gap="xs">
			<Checkbox
				id="stock-unaudited-sales"
				checked={includeUnauditedSales}
				on_checked_change={(checked) => (includeUnauditedSales = checked === true)}
			/>
			<Label for="stock-unaudited-sales" class="cursor-pointer whitespace-nowrap">
				{ctx.t('stock.forecast.include_unaudited_sos')}
			</Label>
		</Inline>
		<Inline align="center" gap="xs">
			<Checkbox
				id="stock-unaudited-purchases"
				checked={includeUnauditedPurchases}
				on_checked_change={(checked) => (includeUnauditedPurchases = checked === true)}
			/>
			<Label for="stock-unaudited-purchases" class="cursor-pointer whitespace-nowrap">
				{ctx.t('stock.forecast.include_unaudited_pos')}
			</Label>
		</Inline>
	</Inline>
{/snippet}
{#snippet rowActions(row: SheetRow)}
	{#if picked?.$id !== row.$id}
		<DeliveryActions
			{ctx}
			kinds={actionsOf(row).map(({ kind }) => kind)}
			disabled={disabledActionsOf(row)}
			on_act={(kind) => act(row, kind)}
			on_open={canOpen(row) ? () => openOrder(row) : undefined}
		/>
	{/if}
{/snippet}
{#snippet movements()}
	{#if pastDay}
		<PastDay {ctx} {product} on={pastDay} {books} controls={pickedDay} on_leave={on_close} />
	{:else}
		{@render planned()}
	{/if}
{/snippet}
{#snippet nextDaySummary()}
	{#if nextDay}
		<DayTotals
			{ctx}
			{unit}
			day={dayFigures(books, today, nextDay)}
			affected={projection.deliveries.reduce(
				(sum, { day: on, answer, line }) =>
					sum +
					(on >= nextDay && answer.kind === 'short' && matchesScope(line) ? linesOf(line) : 0),
				0
			)}
		/>
	{/if}
{/snippet}
{#snippet planned()}
	<Stack size="fill" gap="xs">
		{#if othersSummary}
			<Alert.Root variant="info" size="sm">
				<Alert.Description>
					{ctx.t('stock.forecast.others_summary', {
						parts: [
							...(othersSummary.salesLines > 0
								? [
										ctx.t('stock.forecast.others_sales_part', {
											qty: fmt(othersSummary.salesQty),
											unit: unitName,
											count: othersSummary.salesLines
										})
									]
								: []),
							...(othersSummary.purchaseLines > 0
								? [
										ctx.t('stock.forecast.others_purchases_part', {
											qty: fmt(othersSummary.purchaseQty),
											unit: unitName,
											count: othersSummary.purchaseLines
										})
									]
								: [])
						].join(' · ')
					})}
				</Alert.Description>
			</Alert.Root>
		{/if}
		<Bound size="fill" min_height="12rem">
			<Table
				{ctx}
				of={shownRows}
				key="stock_forecast_movements"
				{columns}
				on_open={(row) => {
					if (canOpen(row) || actionsOf(row).length > 0)
						pickedId = pickedId === row.$id ? null : row.$id;
				}}
				row_class={(row) => (row.$id === pickedId ? PICKED_ROW : undefined)}
				row_trailing={rowActions}
				summary={nextDay ? nextDaySummary : undefined}
				toolbar={{
					title: nextDay
						? format({ kind: 'date' }, nextDay, { locale: ctx.locale })
						: ctx.t('stock.forecast.tab_movements'),
					new: false,
					export: true,
					controls: movementControls,
					trailing: horizonControl
				}}
			>
				{#snippet empty()}
					<EmptyState title={ctx.t('stock.forecast.movements_empty')} />
				{/snippet}
			</Table>
		</Bound>
	</Stack>
{/snippet}
{#snippet pickedBar()}
	{#if picked}
		{@const row = picked}
		<DeliveryActions
			{ctx}
			name={[row.orderNumber, row.batchLabel, row.ownerName].filter(Boolean).join(' · ')}
			kinds={actionsOf(row).map(({ kind }) => kind)}
			disabled={disabledActionsOf(row)}
			on_act={(kind) => act(row, kind)}
			on_open={canOpen(row) ? () => openOrder(row) : undefined}
		/>
	{/if}
{/snippet}

{#snippet drawerHeader()}
	<Stack gap="xs">
		<span class="text-sm font-medium text-foreground">{product.product}</span>
		<span class="text-xs text-muted-foreground">
			{product.code} · {product.stock_as_of
				? ctx.t('stock.availability.read_at', {
						time: format({ kind: 'instant' }, product.stock_as_of, { locale: ctx.locale })
					})
				: ctx.t('stock.availability.unconfirmed')}
		</span>
	</Stack>
{/snippet}

<Sheet
	open
	side="right"
	class="[--sheet-w:64rem]"
	memory="stock-forecast"
	header={drawerHeader}
	footer={picked && tab === 'movements' ? pickedBar : undefined}
	on_open_change={(open) => {
		if (!open) on_close();
	}}
>
	<Tabs
		value={tab}
		on_value_change={(next) => (tab = next === 'movements' ? 'movements' : 'overview')}
		tabs={[
			{ name: 'overview', title: ctx.t('stock.forecast.tab_overview'), body: overview },
			{ name: 'movements', title: ctx.t('stock.forecast.tab_movements'), body: movements }
		]}
	/>
</Sheet>
{#if intent}
	<ReservationDialog {ctx} {product} {intent} on_close={() => (intent = null)} />
{/if}
