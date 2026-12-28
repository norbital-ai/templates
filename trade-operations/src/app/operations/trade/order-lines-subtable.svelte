<script lang="ts" module>
	import { id_of, PlainDate } from '@norbital-ai/fuselage';
	import { BigDecimal, Option, Schema } from 'effect';
	import LineLink from '../../../lib/ui/line-link.svelte';
	import { computeOpenQty } from '../../../lib/quantities.js';

	const InlinePackaging = Schema.NullOr(
		Schema.Struct({
			name: Schema.String
		})
	);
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
		purchase_order_no: Schema.optional(Schema.NullOr(Schema.String))
	});
	type InlineLine = Schema.Schema.Type<typeof InlineOrderLine>;
	const InlineOrderLines = Schema.Array(InlineOrderLine);
	const InlineDelivery = Schema.Struct({
		items: Schema.optional(
			Schema.NullOr(
				Schema.Array(
					Schema.Struct({
						order_line_id: Schema.String,
						product_name: Schema.optional(Schema.String),
						unit: Schema.String,
						quantity: Schema.String
					})
				)
			)
		)
	});
	const InlineDeliveries = Schema.Array(InlineDelivery);

	const decodeLines = Schema.decodeUnknownOption(InlineOrderLines);
	const decodeDeliveries = Schema.decodeUnknownOption(InlineDeliveries);

	export const inlineLinesOf = (row: { readonly [key: string]: unknown }): readonly InlineLine[] =>
		Option.getOrElse(decodeLines(row['lines']), () => []);

	/** A batch's date has passed with goods still to move. */
	export const isLateOrder = (row: { readonly [key: string]: unknown }, today: string): boolean =>
		row['active'] === true &&
		inlineLinesOf(row).some(
			(line) =>
				line.group &&
				line.group.estimated_delivery_date < today &&
				BigDecimal.isPositive(
					computeOpenQty({
						quantity: line.quantity,
						shipped_quantity: line.shipped_quantity ?? null,
						line_closed: line.line_closed ?? null
					})
				)
		);
</script>

<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		format,
		label,
		NestedTable,
		open_record,
		type NestedTableColumn,
		type Row
	} from '@norbital-ai/ui';
	import { evaluateSalesLineFloor, floorsFor } from '../../../lib/commercial.js';
	import { orderFloors } from '../../../lib/order-floors.svelte.js';
	import { purchaseOrderOf, purchaseOrdersNamed } from '../../../lib/purchase-orders.js';
	import { deliveredByLine, fulfillmentLine } from '../../../data/model/orders/order-delivery.js';
	import { isCurrency } from '../../../data/model/orders/order-line-book.svelte';
	import {
		displayUnit,
		isKgUnit,
		priceToDisplay,
		qtyToDisplay
	} from '../../../lib/unit-display.js';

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
		commercial
	}: {
		ctx: PageContext;
		order: Row;
		direction: 'sales' | 'purchasing';
		commercial: boolean;
	} = $props();

	const orderId = $derived(isOrderId(order['id']) ? order['id'] : null);
	const lines = $derived(inlineLinesOf(order));
	const delivered = $derived(
		deliveredByLine(
			Option.getOrElse(decodeDeliveries(order['transactions']), () => []).map((tx) => ({
				items: (tx.items ?? []).map((item) => ({
					...item,
					product_name: item.product_name ?? ''
				}))
			}))
		)
	);
	const isSales = $derived(direction === 'sales');
	const purchases = $derived(
		purchaseOrdersNamed(ctx, isSales ? lines.map((line) => line.purchase_order_no) : [])
	);
	const showFloors = $derived(commercial && isSales && Boolean(ctx.catalog?.pricing_floors));
	const ended = $derived(
		Boolean(order['archived']) ||
			(isKingdeeEnded(order['kingdee']) &&
				(order['kingdee'].status === 'void' || order['kingdee'].closed === true))
	);
	const day = ctx.clock('day');
	const orderedOn = $derived(
		(typeof order['ordered_on'] === 'string' ? PlainDate.parse(order['ordered_on']) : undefined) ??
			day.today
	);
	const orderCurrency = $derived(isCurrency(order['currency']) ? order['currency'] : null);
	const taxInclusive = $derived(Boolean(order['tax_inclusive']));
	const priceBook = orderFloors(ctx, () =>
		showFloors
			? {
					warehouse: isWarehouseId(order['warehouse']) ? order['warehouse'] : null,
					currency: orderCurrency,
					on: orderedOn,
					products: lines.map((line) => line.product)
				}
			: null
	);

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
		const { book, group_code: groupCode } = priceBook;
		if (!book) return null;
		if (!groupCode) return { status: 'no_warehouse' as const };
		if (!currency) return { status: 'no_currency' as const };
		const known = floorsFor(book, groupCode, line.product);
		if (!known) return null;
		const evaluation = evaluateSalesLineFloor({
			order: {
				direction: 'sales',
				currency,
				ordered_on: orderedOn,
				tax_inclusive: taxInclusive
			},
			groupCode,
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
			delivered.get(`${line.id}/${line.unit}`),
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
					}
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
					},
					{
						key: 'total',
						label: label(ctx, 'order_lines', 'total'),
						width: 148,
						align: 'end' as const,
						cell: totalCell
					}
				]
			: []),
		{
			key: 'packaging',
			label: label(ctx, 'order_lines', 'packaging'),
			width: 104,
			cell: packagingCell
		},
		...(commercial && isSales
			? [
					{
						key: 'purchase_order_no',
						label: label(ctx, 'order_lines', 'purchase_order_no'),
						width: 134,
						mono: true as const,
						cell: poNoCell
					}
				]
			: [])
	]);
</script>

{#snippet productCell({ row: line }: { readonly row: InlineLine; readonly index: number })}
	<LineLink to={{ model: 'products', id: line.product }} name={line.product_name} />
{/snippet}

{#snippet fulfilledCell({ row: line }: { readonly row: InlineLine; readonly index: number })}
	{@const stock = stockFor(line)}
	{@const unitText = displayUnit(line.unit, ctx.locale)}
	{@const partial = BigDecimal.isPositive(stock.delivered) && !stock.complete}
	{@const shownDel = formatDisplayQty(BigDecimal.format(stock.delivered), line.unit)}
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
	{@const shownBal = formatDisplayQty(BigDecimal.format(stock.remaining), line.unit)}
	<span class={BigDecimal.isPositive(stock.remaining) ? 'font-medium' : 'text-muted-foreground'}>
		{unitText ? `${shownBal} ${unitText}` : shownBal}
	</span>
{/snippet}

{#snippet reservedCell({ row: line }: { readonly row: InlineLine; readonly index: number })}
	{@const stock = stockFor(line)}
	{@const resBd = BigDecimal.fromStringUnsafe(line.reserved ?? '0')}
	{@const unitText = displayUnit(line.unit, ctx.locale)}
	{#if BigDecimal.isPositive(resBd)}
		{@const full = BigDecimal.isGreaterThanOrEqualTo(resBd, stock.remaining)}
		{@const shownRes = formatDisplayQty(line.reserved, line.unit)}
		{@const shownOpen = formatDisplayQty(BigDecimal.format(stock.remaining), line.unit)}
		<span
			class={full ? 'font-medium text-success tabular-nums' : 'font-medium text-brand tabular-nums'}
		>
			{unitText ? `${shownRes} / ${shownOpen} ${unitText}` : `${shownRes} / ${shownOpen}`}
		</span>
	{:else}
		<span class="text-muted-foreground">—</span>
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
		<span class="text-muted-foreground" title={ctx.t('component.floor_select_currency')}> — </span>
	{:else if floor.status === 'no_warehouse'}
		<span class="text-muted-foreground" title={ctx.t('component.floor_select_warehouse')}> — </span>
	{:else if floor.status === 'missing'}
		<span class="text-destructive font-medium">
			{ctx.t('component.floor_status_missing')}
		</span>
	{:else if floor.displayFloorNet !== null}
		<span class="text-muted-foreground font-mono tabular-nums" title={floor.effectiveOn}>
			{floor.currency}
			{format({ kind: 'decimal', scale: isKgUnit(floor.rowUnit) ? 2 : 4 }, floor.displayFloorNet, {
				locale: ctx.locale
			})}/{floor.displayFloorUnit}
		</span>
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
	{@const purchase = purchaseOrderOf(purchases, line.purchase_order_no)}
	{#if purchase}
		<LineLink to={{ model: 'orders', id: purchase }} name={line.purchase_order_no} />
	{:else if line.purchase_order_no}
		{line.purchase_order_no}
	{:else}
		<span class="text-muted-foreground">—</span>
	{/if}
{/snippet}

{#if lines.length > 0}
	<NestedTable
		{columns}
		rows={lines}
		on_row_click={() => {
			if (orderId) open_record('orders', orderId);
		}}
	/>
{/if}
