<script lang="ts" module>
	import { id_of, PlainDate, type Id } from '@norbital-ai/fuselage';
	import { BigDecimal, Option, Schema } from 'effect';
	import LineLink from './line-link.svelte';
	import {
		DECIMAL_ZERO,
		cmpDecimal,
		formatDecimalPlain,
		parseDecimalUnsafe
	} from '@norbital-ai/fuselage/pure';
	import { computeOpenQty } from '../../service/quantities/+service.js';

	const InlinePackaging = Schema.NullOr(
		Schema.Struct({
			name: Schema.String
		})
	);
	const InlinePoLine = Schema.Struct({
		product: id_of('products'),
		unit_price: Schema.String,
		currency: Schema.String,
		unit: Schema.String
	});
	const InlinePlainDate = Schema.declare(
		(value): value is PlainDate => typeof value === 'string' && PlainDate.parse(value) === value
	);
	const InlinePurchaseOrder = Schema.NullOr(
		Schema.Struct({
			id: id_of('orders'),
			number: Schema.String,
			ordered_on: InlinePlainDate,
			currency: Schema.String,
			kingdee: Schema.optional(
				Schema.NullOr(Schema.Struct({ reference: Schema.optional(Schema.NullOr(Schema.String)) }))
			),
			lines: Schema.optional(Schema.NullOr(Schema.Array(InlinePoLine)))
		})
	);
	const InlinePurchaseLink = Schema.Struct({
		id: Schema.optional(id_of('order_line_purchase_links')),
		purchase_order: Schema.optional(InlinePurchaseOrder),
		purchase_order_line: Schema.optional(Schema.NullOr(InlinePoLine)),
		external_po_no: Schema.optional(Schema.NullOr(Schema.String)),
		allocated_qty: Schema.optional(Schema.NullOr(Schema.String))
	});
	const InlineOrderLine = Schema.Struct({
		id: id_of('order_lines'),
		product: id_of('products'),
		product_name: Schema.optional(Schema.NullOr(Schema.String)),
		product_spec: Schema.optional(Schema.NullOr(Schema.String)),
		quantity: Schema.String,
		unit: Schema.String,
		shipped_quantity: Schema.optional(Schema.NullOr(Schema.String)),
		line_closed: Schema.optional(Schema.NullOr(Schema.Boolean)),
		reserved: Schema.optional(Schema.NullOr(Schema.String)),
		unit_price: Schema.optional(Schema.NullOr(Schema.String)),
		discount_pct: Schema.optional(Schema.NullOr(Schema.String)),
		tax_rate: Schema.optional(Schema.NullOr(Schema.String)),
		total: Schema.optional(Schema.NullOr(Schema.String)),
		currency: Schema.optional(Schema.NullOr(Schema.String)),
		packaging: Schema.optional(InlinePackaging),
		group: Schema.optional(
			Schema.NullOr(Schema.Struct({ estimated_delivery_date: Schema.String }))
		),
		purchase_order: Schema.optional(InlinePurchaseOrder),
		purchase_order_line: Schema.optional(Schema.NullOr(InlinePoLine)),
		purchase_order_no: Schema.optional(Schema.NullOr(Schema.String)),
		purchase_links: Schema.optional(Schema.NullOr(Schema.Array(InlinePurchaseLink)))
	});
	type InlineLine = Schema.Schema.Type<typeof InlineOrderLine>;
	const InlineOrderLines = Schema.Array(InlineOrderLine);
	const decodeLines = Schema.decodeUnknownOption(InlineOrderLines);
	const linesCache = new WeakMap<object, readonly InlineLine[]>();

	export const inlineLinesOf = (row: {
		readonly [key: string]: unknown;
	}): readonly InlineLine[] => {
		const cached = linesCache.get(row);
		if (cached !== undefined) return cached;
		const parsed = Option.getOrElse(decodeLines(row['lines']), () => []);
		linesCache.set(row, parsed);
		return parsed;
	};

	/** A batch's (or ungrouped order's) date has passed with goods still to move. */
	export const isLateOrder = (row: { readonly [key: string]: unknown }, today: string): boolean => {
		const orderDate =
			typeof row['estimated_delivery_date'] === 'string' ? row['estimated_delivery_date'] : null;
		return (
			row['active'] === true &&
			inlineLinesOf(row).some((line) => {
				const dueDate = line.group?.estimated_delivery_date ?? orderDate;
				return (
					dueDate !== null &&
					dueDate < today &&
					cmpDecimal(
						computeOpenQty({
							quantity: line.quantity,
							shipped_quantity: line.shipped_quantity ?? null,
							line_closed: line.line_closed ?? null
						}),
						DECIMAL_ZERO
					) > 0
				);
			})
		);
	};
</script>

<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		format,
		label,
		NestedTable,
		Tooltip,
		type NestedTableColumn,
		type Row
	} from '@norbital-ai/ui';
	import {
		evaluateSalesLineFloor,
		floorsFor,
		type FloorBook
	} from '../../service/commercial/+service.js';
	import type { Delivery } from '../../service/projection/+service.js';
	import { shownText, shownUnit, type StockViewerCtx } from '../cover.js';
	import CoverAnswer from './cover-answer.svelte';
	import { resolvePurchaseLinkInfo } from '../../service/purchase_link/+service.js';
	import { fulfillmentLine } from '../../service/order_fulfillment/+service.js';
	import type { ScaledDecimal } from '@norbital-ai/fuselage/pure';
	import { isCurrency } from '../../data/model/orders/order-line-book.svelte';
	import {
		displayUnit,
		isKgUnit,
		priceToDisplay,
		qtyToDisplay
	} from '../../service/quantities/+service.js';

	const isOrderId = Schema.is(id_of('orders'));
	const isWarehouseId = Schema.is(id_of('warehouses'));
	const KingdeeEnded = Schema.Struct({
		status: Schema.optional(Schema.String),
		closed: Schema.optional(Schema.Boolean)
	});
	const isKingdeeEnded = Schema.is(KingdeeEnded);

	let {
		ctx,
		order,
		direction,
		commercial,
		today,
		floor_book = null,
		warehouse_group_code = null,
		purchase_order_of,
		delivered,
		delivery_of
	}: {
		ctx: StockViewerCtx;
		order: Row;
		direction: 'sales' | 'purchasing';
		commercial: boolean;
		today: PlainDate;
		floor_book?: FloorBook | null | undefined;
		warehouse_group_code?: string | null | undefined;
		purchase_order_of?:
			((number: string | null | undefined) => Id<'orders'> | undefined) | undefined;
		delivered?: ReadonlyMap<string, ScaledDecimal> | undefined;
		delivery_of?:
			| ((
					lineId: Id<'order_lines'>
			  ) => { readonly delivery: Delivery; readonly unit: string | null } | null)
			| undefined;
	} = $props();

	const orderId = $derived(isOrderId(order['id']) ? order['id'] : null);
	const lines = $derived(inlineLinesOf(order));
	const isSales = $derived(direction === 'sales');
	const showPurchaseLinkDetails = $derived(
		commercial && isSales && ctx.with({ query: { source_purchase_orders: 'row' } }) !== null
	);
	const showFloors = $derived(
		commercial && isSales && ctx.with({ query: { pricing_floors: 'book' } }) !== null
	);
	const ended = $derived(
		Boolean(order['archived']) ||
			(isKingdeeEnded(order['kingdee']) &&
				(order['kingdee'].status === 'void' || order['kingdee'].closed === true))
	);
	const orderedOn = $derived(
		(typeof order['ordered_on'] === 'string' ? PlainDate.parse(order['ordered_on']) : undefined) ??
			today
	);
	const orderCurrency = $derived(isCurrency(order['currency']) ? order['currency'] : null);
	const taxInclusive = $derived(Boolean(order['tax_inclusive']));

	const formatDisplayQty = (stored: string | null | undefined, unit: string | null): string => {
		const shown = qtyToDisplay(stored, unit);
		if (shown === null) return '0';
		const frac = shown.includes('.') ? Math.min(6, shown.split('.')[1]?.length ?? 0) : 0;
		return format({ kind: 'decimal', scale: frac }, shown, { locale: ctx.locale });
	};
	const roundDisplayDecimal = (
		value: string | null,
		unit: string | null,
		abs = false
	): string | null => {
		if (value === null) return null;
		const parsed = BigDecimal.fromString(value.trim());
		if (parsed._tag === 'None') return null;
		const scale = isKgUnit(unit) ? 2 : 4;
		const shown = abs ? BigDecimal.abs(parsed.value) : parsed.value;
		return BigDecimal.format(BigDecimal.scale(BigDecimal.round(shown, { scale }), scale));
	};
	const formatDisplayPrice = (
		stored: string | null | undefined,
		unit: string | null,
		currency: string | null
	): string => {
		const shown = roundDisplayDecimal(priceToDisplay(stored, unit), unit);
		if (shown === null) return '—';
		const scale = isKgUnit(unit) ? 2 : 4;
		const num = format({ kind: 'decimal', scale }, shown, { locale: ctx.locale });
		return currency ? `${currency} ${num}` : num;
	};
	const floorCheckFor = (line: InlineLine) => {
		if (!showFloors) return null;
		const currency = orderCurrency ?? line.currency ?? null;
		if (!floor_book) return null;
		if (!warehouse_group_code) return { status: 'no_warehouse' as const };
		if (!currency) return { status: 'no_currency' as const };
		const known = floorsFor(floor_book, warehouse_group_code, line.product);
		if (!known) return null;
		const evaluation = evaluateSalesLineFloor({
			order: {
				direction: 'sales',
				currency,
				ordered_on: orderedOn,
				tax_inclusive: taxInclusive
			},
			groupCode: warehouse_group_code,
			product: line.product,
			unit: line.unit,
			unitPrice: line.unit_price ?? null,
			discountPct: line.discount_pct ?? null,
			taxRate: line.tax_rate ?? null,
			floors: known
		});
		const floorNet = evaluation.status === 'missing' ? null : evaluation.floorNet;
		const deltaNet =
			evaluation.status === 'below' || evaluation.status === 'met' ? evaluation.deltaNet : null;
		const effectiveOn = evaluation.status === 'missing' ? null : evaluation.effectiveOn;
		const displayFloorNet =
			floorNet !== null
				? roundDisplayDecimal(priceToDisplay(floorNet, line.unit), line.unit)
				: null;
		const displayDeltaAbs =
			deltaNet !== null
				? roundDisplayDecimal(priceToDisplay(deltaNet, line.unit), line.unit, true)
				: null;
		const parsedDelta = deltaNet !== null ? BigDecimal.fromString(deltaNet.trim()) : null;
		const deltaSign: 'positive' | 'negative' | 'zero' | null =
			parsedDelta && parsedDelta._tag === 'Some'
				? BigDecimal.isNegative(parsedDelta.value)
					? 'negative'
					: BigDecimal.isPositive(parsedDelta.value)
						? 'positive'
						: 'zero'
				: null;
		return {
			status: evaluation.status,
			currency,
			rowUnit: line.unit,
			displayFloorNet,
			displayDeltaAbs,
			deltaSign,
			displayFloorUnit: displayUnit(line.unit, ctx.locale),
			effectiveOn
		};
	};
	// a draft has posted nothing yet: its lines read as every other order's, nothing out of what was agreed
	const stockFor = (line: InlineLine) =>
		fulfillmentLine(
			line.quantity,
			line.shipped_quantity,
			delivered?.get(`${line.id}/${line.unit}`),
			ended || line.line_closed === true
		);

	// every width is fixed: no line table is measured and drawn again, so nothing moves as the orders open
	const columns = $derived<readonly NestedTableColumn<InlineLine>[]>([
		{
			key: 'product',
			label: label(ctx, 'order_lines', 'product'),
			width: 210,
			cell: productCell
		},
		// what has been posted reads out of what was agreed, so the agreed quantity needs no column of its own
		{
			key: 'shipped_quantity',
			label: ctx.t('component.order_fulfilled'),
			width: 160,
			align: 'end',
			cell: fulfilledCell
		},
		{
			key: 'packaging',
			label: label(ctx, 'order_lines', 'packaging'),
			width: 104,
			cell: packagingCell
		},
		{
			key: 'balance',
			label: ctx.t('component.order_line_balance'),
			width: 112,
			align: 'end',
			cell: balanceCell
		},
		...(isSales
			? [
					{
						key: 'reserved',
						label: label(ctx, 'order_lines', 'reserved'),
						width: 136,
						align: 'end' as const,
						cell: reservedCell
					},
					...(delivery_of && order['active'] === true
						? [
								{
									key: 'fulfillment',
									label: ctx.t('orders.fulfillment.column'),
									width: 196,
									cell: fulfillmentCell
								}
							]
						: [])
				]
			: []),
		...(commercial
			? [
					{
						key: 'unit_price',
						label: label(ctx, 'order_lines', 'unit_price'),
						width: 124,
						align: 'end' as const,
						cell: unitPriceCell
					},
					{
						key: 'total',
						label: label(ctx, 'order_lines', 'total'),
						width: 148,
						align: 'end' as const,
						cell: totalCell
					},
					...(showFloors
						? [
								{
									key: 'floor_net',
									label: ctx.t('component.pricing_floor_check'),
									width: 150,
									cell: floorCell
								},
								{
									key: 'floor_delta',
									label: ctx.t('component.floor_delta'),
									width: 140,
									align: 'end' as const,
									cell: floorDeltaCell
								}
							]
						: []),
					{
						key: 'discount_pct',
						label: label(ctx, 'order_lines', 'discount_pct'),
						width: 92,
						align: 'end' as const,
						cell: discountCell
					},
					{
						key: 'tax_rate',
						label: label(ctx, 'order_lines', 'tax_rate'),
						width: 76,
						align: 'end' as const,
						cell: taxRateCell
					}
				]
			: []),
		...(commercial && isSales
			? [
					{
						key: 'purchase_order_no',
						label: label(ctx, 'order_lines', 'purchase_order_no'),
						width: 134,
						mono: true as const,
						cell: poNoCell
					},
					...(showPurchaseLinkDetails
						? [
								{
									key: 'purchase_unit_price',
									label: ctx.t('orders.po_link.unit_price'),
									width: 124,
									align: 'end' as const,
									cell: poPriceCell
								},
								{
									key: 'purchase_date',
									label: ctx.t('orders.po_link.date'),
									width: 108,
									cell: poDateCell
								}
							]
						: [])
				]
			: [])
	]);
</script>

{#snippet productCell({ row: line }: { readonly row: InlineLine; readonly index: number })}
	<LineLink {ctx} to={{ model: 'products', id: line.product }} name={line.product_name} />
{/snippet}

{#snippet fulfilledCell({ row: line }: { readonly row: InlineLine; readonly index: number })}
	{@const stock = stockFor(line)}
	{@const unitText = displayUnit(line.unit, ctx.locale)}
	{@const partial = cmpDecimal(stock.delivered, DECIMAL_ZERO) > 0 && !stock.complete}
	{@const shownDel = formatDisplayQty(formatDecimalPlain(stock.delivered), line.unit)}
	{@const shownAgr = formatDisplayQty(line.quantity, line.unit)}
	<span
		class={stock.over
			? 'text-warning font-medium'
			: stock.complete
				? 'text-success font-medium'
				: partial
					? 'font-medium'
					: 'text-muted-foreground'}
	>
		{unitText ? `${shownDel} / ${shownAgr} ${unitText}` : `${shownDel} / ${shownAgr}`}
	</span>
{/snippet}

{#snippet balanceCell({ row: line }: { readonly row: InlineLine; readonly index: number })}
	{@const stock = stockFor(line)}
	{@const unitText = displayUnit(line.unit, ctx.locale)}
	{@const shownBal = formatDisplayQty(formatDecimalPlain(stock.remaining), line.unit)}
	<span
		class={cmpDecimal(stock.remaining, DECIMAL_ZERO) > 0 ? 'font-medium' : 'text-muted-foreground'}
	>
		{unitText ? `${shownBal} ${unitText}` : shownBal}
	</span>
{/snippet}

{#snippet reservedCell({ row: line }: { readonly row: InlineLine; readonly index: number })}
	{@const stock = stockFor(line)}
	{@const resDec = parseDecimalUnsafe(line.reserved ?? '0')}
	{@const unitText = displayUnit(line.unit, ctx.locale)}
	{#if cmpDecimal(resDec, DECIMAL_ZERO) > 0}
		{@const full = cmpDecimal(resDec, stock.remaining) >= 0}
		{@const shownRes = formatDisplayQty(line.reserved, line.unit)}
		{@const shownOpen = formatDisplayQty(formatDecimalPlain(stock.remaining), line.unit)}
		<span
			class={full ? 'font-medium text-success tabular-nums' : 'font-medium text-brand tabular-nums'}
		>
			{unitText ? `${shownRes} / ${shownOpen} ${unitText}` : `${shownRes} / ${shownOpen}`}
		</span>
	{:else}
		<span class="text-muted-foreground">—</span>
	{/if}
{/snippet}

{#snippet fulfillmentCell({ row: line }: { readonly row: InlineLine; readonly index: number })}
	{@const stock = stockFor(line)}
	{#if cmpDecimal(stock.remaining, DECIMAL_ZERO) <= 0}
		<span class="text-xs text-muted-foreground">{ctx.t('orders.fulfillment.fulfilled')}</span>
	{:else}
		{@const info = delivery_of?.(line.id) ?? null}
		{#if info}
			{@const leftText = shownText(ctx, info.delivery.left, info.unit)}
			{@const u = shownUnit(ctx, info.unit)}
			<div class="flex flex-col items-start gap-0.5">
				<CoverAnswer {ctx} answer={info.delivery.answer} unit={info.unit} />
				{#if leftText !== null}
					<span
						class={[
							'text-xs tabular-nums',
							info.delivery.answer.kind === 'short' ? 'text-destructive' : 'text-muted-foreground'
						]}
					>
						{ctx.t('orders.fulfillment.balance', { left: leftText, unit: u })}
					</span>
				{/if}
			</div>
		{:else}
			{@const lineDate =
				line.group?.estimated_delivery_date ??
				(typeof order['estimated_delivery_date'] === 'string'
					? order['estimated_delivery_date']
					: null)}
			{#if !lineDate}
				<Badge inline variant="warning">{ctx.t('orders.fulfillment.no_date')}</Badge>
			{:else if lineDate < today}
				<Badge inline variant="destructive">{ctx.t('orders.fulfillment.overdue')}</Badge>
			{:else if !isWarehouseId(order['warehouse'])}
				<Badge inline variant="destructive">{ctx.t('orders.fulfillment.no_warehouse')}</Badge>
			{:else}
				<span class="text-muted-foreground">—</span>
			{/if}
		{/if}
	{/if}
{/snippet}

{#snippet unitPriceCell({ row: line }: { readonly row: InlineLine; readonly index: number })}
	{@const lineCurrency = orderCurrency ?? line.currency ?? null}
	{formatDisplayPrice(line.unit_price, line.unit, lineCurrency)}
{/snippet}

{#snippet floorCell({ row: line }: { readonly row: InlineLine; readonly index: number })}
	{@const floor = floorCheckFor(line)}
	{#if !floor}
		<span class="text-muted-foreground">—</span>
	{:else if floor.status === 'no_currency'}
		<Tooltip
			text={ctx.t('component.floor_select_currency')}
			side="top"
			content_class="max-w-72 whitespace-normal"
		>
			{#snippet trigger({ props })}
				{@const { onclick: onTipClick, ...tipProps } = props as {
					onclick?: (event: MouseEvent) => void;
				} & Record<string, unknown>}
				<button
					{...tipProps}
					type="button"
					class="cursor-help text-muted-foreground underline decoration-dotted underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
					onclick={(event) => {
						event.stopPropagation();
						onTipClick?.(event);
					}}
				>
					—
				</button>
			{/snippet}
		</Tooltip>
	{:else if floor.status === 'no_warehouse'}
		<Tooltip
			text={ctx.t('component.floor_select_warehouse')}
			side="top"
			content_class="max-w-72 whitespace-normal"
		>
			{#snippet trigger({ props })}
				{@const { onclick: onTipClick, ...tipProps } = props as {
					onclick?: (event: MouseEvent) => void;
				} & Record<string, unknown>}
				<button
					{...tipProps}
					type="button"
					class="cursor-help text-muted-foreground underline decoration-dotted underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
					onclick={(event) => {
						event.stopPropagation();
						onTipClick?.(event);
					}}
				>
					—
				</button>
			{/snippet}
		</Tooltip>
	{:else if floor.status === 'missing'}
		<span class="text-destructive font-medium">
			{ctx.t('component.floor_status_missing')}
		</span>
	{:else if floor.displayFloorNet !== null}
		{@const effectiveTip = floor.effectiveOn
			? `${ctx.t('models.pricing_floors.fields.effective_on')}: ${format({ kind: 'date' }, floor.effectiveOn, { locale: ctx.locale })}`
			: undefined}
		{#if effectiveTip}
			<Tooltip text={effectiveTip} side="top" content_class="max-w-72 whitespace-normal">
				{#snippet trigger({ props })}
					{@const { onclick: onTipClick, ...tipProps } = props as {
						onclick?: (event: MouseEvent) => void;
					} & Record<string, unknown>}
					<button
						{...tipProps}
						type="button"
						class="cursor-help font-mono text-muted-foreground tabular-nums focus-visible:outline-2 focus-visible:outline-ring"
						onclick={(event) => {
							event.stopPropagation();
							onTipClick?.(event);
						}}
					>
						{floor.currency}
						{format(
							{ kind: 'decimal', scale: isKgUnit(floor.rowUnit) ? 2 : 4 },
							floor.displayFloorNet,
							{
								locale: ctx.locale
							}
						)}/{floor.displayFloorUnit}
					</button>
				{/snippet}
			</Tooltip>
		{:else}
			<span class="font-mono text-muted-foreground tabular-nums">
				{floor.currency}
				{format(
					{ kind: 'decimal', scale: isKgUnit(floor.rowUnit) ? 2 : 4 },
					floor.displayFloorNet,
					{
						locale: ctx.locale
					}
				)}/{floor.displayFloorUnit}
			</span>
		{/if}
	{:else}
		<span class="text-muted-foreground">—</span>
	{/if}
{/snippet}

{#snippet floorDeltaCell({ row: line }: { readonly row: InlineLine; readonly index: number })}
	{@const floor = floorCheckFor(line)}
	{#if floor && (floor.status === 'met' || floor.status === 'below') && floor.displayDeltaAbs !== null && floor.deltaSign !== null}
		<span
			class={floor.deltaSign === 'negative'
				? 'text-destructive font-medium'
				: 'text-success font-medium'}
		>
			{floor.deltaSign === 'negative'
				? '-'
				: floor.deltaSign === 'positive'
					? '+'
					: ''}{floor.currency}
			{format({ kind: 'decimal', scale: isKgUnit(floor.rowUnit) ? 2 : 4 }, floor.displayDeltaAbs, {
				locale: ctx.locale
			})}/{floor.displayFloorUnit}
		</span>
	{:else}
		<span class="text-muted-foreground">—</span>
	{/if}
{/snippet}

{#snippet discountCell({ row: line }: { readonly row: InlineLine; readonly index: number })}
	{#if line.discount_pct == null}
		<span class="text-muted-foreground">—</span>
	{:else}
		{format({ kind: 'decimal', scale: 2 }, line.discount_pct, { locale: ctx.locale })}
	{/if}
{/snippet}

{#snippet taxRateCell({ row: line }: { readonly row: InlineLine; readonly index: number })}
	{#if line.tax_rate == null}
		<span class="text-muted-foreground">—</span>
	{:else}
		{format({ kind: 'decimal', scale: 2 }, line.tax_rate, { locale: ctx.locale })}
	{/if}
{/snippet}

{#snippet totalCell({ row: line }: { readonly row: InlineLine; readonly index: number })}
	{@const lineCurrency = orderCurrency ?? line.currency ?? null}
	{#if line.total == null}
		<span class="text-muted-foreground">—</span>
	{:else}
		{format({ kind: 'money' }, line.total, {
			locale: ctx.locale,
			...(lineCurrency ? { currency: lineCurrency } : {})
		})}
	{/if}
{/snippet}

{#snippet packagingCell({ row: line }: { readonly row: InlineLine; readonly index: number })}
	{#if line.packaging?.name}
		{line.packaging.name}
	{:else}
		<span class="text-muted-foreground">—</span>
	{/if}
{/snippet}

{#snippet poNoCell({ row: line }: { readonly row: InlineLine; readonly index: number })}
	{@const info = resolvePurchaseLinkInfo(line)}
	{#if info.links.length > 1}
		<span class="inline-flex flex-wrap items-center gap-1">
			{#each info.links as link, idx (`${link.poNumber}:${idx}`)}
				{@const purchase = link.poId ?? purchase_order_of?.(link.poNumber)}
				{#if idx > 0}<span class="text-muted-foreground">&amp;</span>{/if}
				{#if purchase}
					<LineLink {ctx} to={{ model: 'orders', id: purchase }} name={link.poNumber} />
				{:else}
					<span>{link.poNumber}</span>
				{/if}
			{/each}
		</span>
	{:else}
		{@const purchase = info.poId ?? purchase_order_of?.(info.poNumber)}
		{#if purchase && info.poNumber}
			<LineLink {ctx} to={{ model: 'orders', id: purchase }} name={info.poNumber} />
		{:else if info.poNumber}
			{info.poNumber}
		{:else}
			<span class="text-muted-foreground">—</span>
		{/if}
	{/if}
{/snippet}

{#snippet poPriceCell({ row: line }: { readonly row: InlineLine; readonly index: number })}
	{@const info = resolvePurchaseLinkInfo(line)}
	{#if info.multiplePrices}
		{@const distinct = [
			...new Set(
				info.links
					.filter((l) => l.poUnitPrice !== null)
					.map((l) => formatDisplayPrice(l.poUnitPrice, l.poUnit ?? line.unit, l.poCurrency))
			)
		]}
		<span class="tabular-nums">{distinct.join(' / ')}</span>
	{:else if info.poUnitPrice !== null}
		{formatDisplayPrice(info.poUnitPrice, info.poUnit ?? line.unit, info.poCurrency)}
	{:else}
		<span class="text-muted-foreground">—</span>
	{/if}
{/snippet}

{#snippet poDateCell({ row: line }: { readonly row: InlineLine; readonly index: number })}
	{@const info = resolvePurchaseLinkInfo(line)}
	{@const dates = [...new Set(info.links.flatMap((l) => (l.poDate ? [l.poDate] : [])))]}
	{#if dates.length > 1}
		<span class="tabular-nums">
			{dates.map((d) => format({ kind: 'date' }, d, { locale: ctx.locale })).join(', ')}
		</span>
	{:else if info.poDate}
		{format({ kind: 'date' }, info.poDate, { locale: ctx.locale })}
	{:else}
		<span class="text-muted-foreground">—</span>
	{/if}
{/snippet}

{#if lines.length > 0}
	<NestedTable
		{columns}
		rows={lines}
		on_row_click={() => {
			if (orderId) ctx.open('orders', orderId);
		}}
	/>
{/if}
