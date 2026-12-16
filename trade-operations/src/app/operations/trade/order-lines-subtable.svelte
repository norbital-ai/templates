<script lang="ts" module>
	import { id_of } from '@norbital-ai/fuselage';
	import { Option, Schema } from 'effect';

	const InlinePackaging = Schema.NullOr(
		Schema.Struct({
			name: Schema.String
		})
	);
	export const InlineOrderLine = Schema.Struct({
		id: id_of('order_lines'),
		product: id_of('products'),
		product_name: Schema.optional(Schema.NullOr(Schema.String)),
		quantity: Schema.String,
		unit: Schema.String,
		shipped_quantity: Schema.optional(Schema.NullOr(Schema.String)),
		line_closed: Schema.optional(Schema.NullOr(Schema.Boolean)),
		unit_price: Schema.optional(Schema.NullOr(Schema.String)),
		discount_pct: Schema.optional(Schema.NullOr(Schema.String)),
		tax_rate: Schema.optional(Schema.NullOr(Schema.String)),
		total: Schema.optional(Schema.NullOr(Schema.String)),
		currency: Schema.optional(Schema.NullOr(Schema.String)),
		packaging: Schema.optional(InlinePackaging),
		purchase_order_no: Schema.optional(Schema.NullOr(Schema.String))
	});
	export type InlineLine = Schema.Schema.Type<typeof InlineOrderLine>;
	const InlineOrderLines = Schema.Array(InlineOrderLine);
	const InlineWarehouse = Schema.Struct({
		group_code: Schema.optional(Schema.NullOr(Schema.String))
	});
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
	const decodeWarehouse = Schema.decodeUnknownOption(InlineWarehouse);
	const decodeDeliveries = Schema.decodeUnknownOption(InlineDeliveries);

	export const inlineLinesOf = (row: { readonly [key: string]: unknown }): readonly InlineLine[] =>
		Option.getOrElse(decodeLines(row['lines']), () => []);

	export const inlineGroupCodeOf = (row: { readonly [key: string]: unknown }): string | null =>
		Option.match(decodeWarehouse(row['warehouse']), {
			onNone: () => null,
			onSome: (w) => (w.group_code && w.group_code.trim() !== '' ? w.group_code : null)
		});
</script>

<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { BigDecimal } from 'effect';
	import { format, Icon, label, open_record, type Row } from '@norbital-ai/ui';
	import { evaluateSalesLineFloor } from '../../../lib/commercial.js';
	import { deliveredByLine, fulfillmentLine } from '../../../data/model/orders/order-delivery.js';
	import {
		displayUnit,
		isKgUnit,
		priceToDisplay,
		qtyToDisplay
	} from '../../../lib/unit-display.js';

	type FloorEntry = Parameters<typeof evaluateSalesLineFloor>[0]['floors'][number];
	const isOrderId = Schema.is(id_of('orders'));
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
		floors
	}: {
		ctx: PageContext;
		order: Row;
		direction: 'sales' | 'purchasing';
		commercial: boolean;
		floors: readonly FloorEntry[];
	} = $props();

	const orderId = $derived(isOrderId(order['id']) ? order['id'] : null);
	const lines = $derived(inlineLinesOf(order));
	const groupCode = $derived(inlineGroupCodeOf(order));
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
	const draft = $derived(!order['linked']);
	const isSales = $derived(direction === 'sales');
	const showFloors = $derived(commercial && isSales && Boolean(ctx.catalog?.pricing_floors));
	const ended = $derived(
		Boolean(order['archived']) ||
			(isKingdeeEnded(order['kingdee']) &&
				(order['kingdee'].status === 'void' || order['kingdee'].closed === true))
	);
	const day = ctx.clock('day');
	const orderedOn = $derived(
		typeof order['ordered_on'] === 'string' && order['ordered_on'].trim() !== ''
			? order['ordered_on']
			: day.today
	);
	const orderCurrency = $derived(
		typeof order['currency'] === 'string' && order['currency'] !== '' ? order['currency'] : null
	);
	const taxInclusive = $derived(Boolean(order['tax_inclusive']));

	const formatDisplayQty = (stored: string | null | undefined, unit: string | null): string => {
		const shown = qtyToDisplay(stored, unit);
		if (shown === null) return '0';
		const frac = shown.includes('.') ? Math.min(6, shown.split('.')[1]?.length ?? 0) : 0;
		return format({ kind: 'decimal', scale: frac }, shown, { locale: ctx.locale });
	};
	const roundDisplayDecimal = (value: string | null, unit: string | null): string | null => {
		if (value === null) return null;
		const parsed = BigDecimal.fromString(value.trim());
		if (parsed._tag === 'None') return null;
		const scale = isKgUnit(unit) ? 2 : 4;
		return BigDecimal.format(BigDecimal.scale(BigDecimal.round(parsed.value, { scale }), scale));
	};
	const absDisplayDecimal = (value: string | null, unit: string | null): string | null => {
		if (value === null) return null;
		const parsed = BigDecimal.fromString(value.trim());
		if (parsed._tag === 'None') return null;
		const scale = isKgUnit(unit) ? 2 : 4;
		return BigDecimal.format(
			BigDecimal.scale(BigDecimal.round(BigDecimal.abs(parsed.value), { scale }), scale)
		);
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
		const currency = orderCurrency ?? (typeof line.currency === 'string' ? line.currency : null);
		if (!groupCode || !currency) {
			const deltaSign: 'positive' | 'negative' | 'zero' | null = null;
			return {
				status: !groupCode ? ('no_warehouse' as const) : ('no_currency' as const),
				currency: currency ?? '',
				rowUnit: line.unit,
				displayFloorNet: null,
				displayDeltaAbs: null,
				deltaSign,
				displayFloorUnit: '',
				effectiveOn: null
			};
		}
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
			floors
		});
		const floor = evaluation.status === 'missing' ? undefined : evaluation.floor;
		const floorNet = evaluation.status === 'missing' ? null : evaluation.floorNet;
		const deltaNet =
			evaluation.status === 'below' || evaluation.status === 'met' ? evaluation.deltaNet : null;
		const effectiveOn = evaluation.status === 'missing' ? null : evaluation.effectiveOn;
		const displayFloorNet =
			floorNet !== null
				? roundDisplayDecimal(priceToDisplay(floorNet, line.unit), line.unit)
				: null;
		const displayDeltaAbs =
			deltaNet !== null ? absDisplayDecimal(priceToDisplay(deltaNet, line.unit), line.unit) : null;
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
			displayFloorUnit: displayUnit(line.unit ?? floor?.unit, ctx.locale),
			effectiveOn
		};
	};
</script>

{#if lines.length > 0}
	<div class="py-1.5 pr-3 pl-6">
		<div class="border-l-2 border-border/70 pl-3">
			<div class="max-h-52 overflow-auto rounded-sm border border-border/50 bg-background/40">
				<table
					class="w-max min-w-full border-separate border-spacing-0 text-xs [&_tbody>tr:last-child>td]:border-b-0!"
				>
					<thead class="sticky top-0 z-10">
						<tr>
							<th
								class="h-7! border-b! border-border/50! bg-muted/45! px-3! py-0! text-left text-xs! font-medium whitespace-nowrap text-muted-foreground/85!"
							>
								{label(ctx, 'order_lines', 'product')}
							</th>
							<th
								class="h-7! border-b! border-border/50! bg-muted/45! px-3! py-0! text-right text-xs! font-medium whitespace-nowrap text-muted-foreground/85!"
							>
								{label(ctx, 'order_lines', 'quantity')}
							</th>
							<th
								class="h-7! border-b! border-border/50! bg-muted/45! px-3! py-0! text-left text-xs! font-medium whitespace-nowrap text-muted-foreground/85!"
							>
								{label(ctx, 'order_lines', 'unit')}
							</th>
							{#if !draft}
								<th
									class="h-7! border-b! border-border/50! bg-muted/45! px-3! py-0! text-right text-xs! font-medium whitespace-nowrap text-muted-foreground/85!"
								>
									{ctx.t('component.order_fulfilled')}
								</th>
								<th
									class="h-7! border-b! border-border/50! bg-muted/45! px-3! py-0! text-right text-xs! font-medium whitespace-nowrap text-muted-foreground/85!"
								>
									{ctx.t('component.order_line_balance')}
								</th>
							{/if}
							{#if commercial}
								<th
									class="h-7! border-b! border-border/50! bg-muted/45! px-3! py-0! text-right text-xs! font-medium whitespace-nowrap text-muted-foreground/85!"
								>
									{label(ctx, 'order_lines', 'unit_price')}
								</th>
								{#if showFloors}
									<th
										class="h-7! border-b! border-border/50! bg-muted/45! px-3! py-0! text-left text-xs! font-medium whitespace-nowrap text-muted-foreground/85!"
									>
										{ctx.t('component.pricing_floor_check')}
									</th>
									<th
										class="h-7! border-b! border-border/50! bg-muted/45! px-3! py-0! text-right text-xs! font-medium whitespace-nowrap text-muted-foreground/85!"
									>
										{ctx.t('component.floor_delta')}
									</th>
								{/if}
								<th
									class="h-7! border-b! border-border/50! bg-muted/45! px-3! py-0! text-right text-xs! font-medium whitespace-nowrap text-muted-foreground/85!"
								>
									{label(ctx, 'order_lines', 'discount_pct')}
								</th>
								<th
									class="h-7! border-b! border-border/50! bg-muted/45! px-3! py-0! text-right text-xs! font-medium whitespace-nowrap text-muted-foreground/85!"
								>
									{label(ctx, 'order_lines', 'tax_rate')}
								</th>
								<th
									class="h-7! border-b! border-border/50! bg-muted/45! px-3! py-0! text-right text-xs! font-medium whitespace-nowrap text-muted-foreground/85!"
								>
									{label(ctx, 'order_lines', 'total')}
								</th>
							{/if}
							<th
								class="h-7! border-b! border-border/50! bg-muted/45! px-3! py-0! text-left text-xs! font-medium whitespace-nowrap text-muted-foreground/85!"
							>
								{label(ctx, 'order_lines', 'packaging')}
							</th>
							{#if commercial && isSales}
								<th
									class="h-7! border-b! border-border/50! bg-muted/45! px-3! py-0! text-left text-xs! font-medium whitespace-nowrap text-muted-foreground/85!"
								>
									{label(ctx, 'order_lines', 'purchase_order_no')}
								</th>
							{/if}
						</tr>
					</thead>
					<tbody>
						{#each lines as line (line.id)}
							{@const unitText = displayUnit(line.unit, ctx.locale)}
							{@const stock = !draft
								? fulfillmentLine(
										line.quantity,
										line.shipped_quantity,
										delivered.get(`${line.id}/${line.unit}`),
										ended || line.line_closed === true
									)
								: null}
							{@const floor = floorCheckFor(line)}
							{@const lineCurrency = orderCurrency ?? line.currency ?? null}
							<tr
								class="cursor-pointer transition-colors hover:bg-muted/35"
								onclick={(event) => {
									if (event.target instanceof Element && event.target.closest('a, button')) return;
									if (orderId) open_record('orders', orderId);
								}}
							>
								<td class="h-8! border-b! border-border/40! px-3! py-0! whitespace-nowrap">
									<button
										type="button"
										class="inline-flex cursor-pointer items-center gap-1.5 text-left text-xs text-foreground hover:underline"
										onclick={(event) => {
											event.stopPropagation();
											open_record('products', line.product);
										}}
									>
										<Icon name="lucide:link-2" class="size-3 shrink-0 text-muted-foreground" />
										<span>{line.product_name || '—'}</span>
									</button>
								</td>
								<td
									class="h-8! border-b! border-border/40! px-3! py-0! text-right tabular-nums whitespace-nowrap"
								>
									{formatDisplayQty(line.quantity, line.unit)}
								</td>
								<td class="h-8! border-b! border-border/40! px-3! py-0! whitespace-nowrap">
									{unitText || '—'}
								</td>
								{#if !draft && stock}
									{@const partial = BigDecimal.isPositive(stock.delivered) && !stock.complete}
									{@const shownDel = formatDisplayQty(
										BigDecimal.format(stock.delivered),
										line.unit
									)}
									{@const shownAgr = formatDisplayQty(line.quantity, line.unit)}
									{@const open = BigDecimal.isPositive(stock.remaining)}
									{@const shownBal = formatDisplayQty(
										BigDecimal.format(stock.remaining),
										line.unit
									)}
									<td
										class="h-8! border-b! border-border/40! px-3! py-0! text-right whitespace-nowrap"
									>
										<span
											class={stock.over
												? 'font-medium tabular-nums text-warning'
												: stock.complete
													? 'font-medium tabular-nums text-success'
													: partial
														? 'font-medium tabular-nums'
														: 'tabular-nums text-muted-foreground'}
										>
											{unitText
												? `${shownDel} / ${shownAgr} ${unitText}`
												: `${shownDel} / ${shownAgr}`}
										</span>
									</td>
									<td
										class="h-8! border-b! border-border/40! px-3! py-0! text-right whitespace-nowrap"
									>
										<span
											class={open
												? 'font-medium tabular-nums'
												: 'tabular-nums text-muted-foreground'}
										>
											{unitText ? `${shownBal} ${unitText}` : shownBal}
										</span>
									</td>
								{/if}
								{#if commercial}
									<td
										class="h-8! border-b! border-border/40! px-3! py-0! text-right tabular-nums whitespace-nowrap"
									>
										{formatDisplayPrice(line.unit_price, line.unit, lineCurrency)}
									</td>
									{#if showFloors}
										<td class="h-8! border-b! border-border/40! px-3! py-0! whitespace-nowrap">
											{#if !floor}
												<span class="text-muted-foreground">—</span>
											{:else if floor.status === 'no_currency'}
												<span class="text-muted-foreground">
													{ctx.t('component.floor_select_currency')}
												</span>
											{:else if floor.status === 'no_warehouse'}
												<span class="text-muted-foreground">
													{ctx.t('component.floor_select_warehouse')}
												</span>
											{:else if floor.status === 'missing'}
												<span class="font-medium text-destructive">
													{ctx.t('component.floor_status_missing')}
												</span>
											{:else if floor.displayFloorNet !== null}
												<span class="tabular-nums text-muted-foreground">
													{floor.currency}
													{format(
														{ kind: 'decimal', scale: isKgUnit(floor.rowUnit) ? 2 : 4 },
														floor.displayFloorNet,
														{ locale: ctx.locale }
													)}/{floor.displayFloorUnit}{#if floor.effectiveOn}
														· {floor.effectiveOn}{/if}
												</span>
											{:else}
												<span class="text-muted-foreground">—</span>
											{/if}
										</td>
										<td
											class="h-8! border-b! border-border/40! px-3! py-0! text-right whitespace-nowrap"
										>
											{#if floor && (floor.status === 'met' || floor.status === 'below') && floor.displayDeltaAbs !== null && floor.deltaSign !== null}
												<span
													class={floor.deltaSign === 'negative'
														? 'font-medium tabular-nums text-destructive'
														: 'font-medium tabular-nums text-success'}
												>
													{floor.deltaSign === 'negative'
														? '-'
														: floor.deltaSign === 'positive'
															? '+'
															: ''}{floor.currency}
													{format(
														{ kind: 'decimal', scale: isKgUnit(floor.rowUnit) ? 2 : 4 },
														floor.displayDeltaAbs,
														{ locale: ctx.locale }
													)}/{floor.displayFloorUnit}
												</span>
											{:else}
												<span class="text-muted-foreground">—</span>
											{/if}
										</td>
									{/if}
									<td
										class="h-8! border-b! border-border/40! px-3! py-0! text-right tabular-nums whitespace-nowrap"
									>
										{line.discount_pct == null
											? '—'
											: format({ kind: 'decimal', scale: 2 }, line.discount_pct, {
													locale: ctx.locale
												})}
									</td>
									<td
										class="h-8! border-b! border-border/40! px-3! py-0! text-right tabular-nums whitespace-nowrap"
									>
										{line.tax_rate == null
											? '—'
											: format({ kind: 'decimal', scale: 2 }, line.tax_rate, {
													locale: ctx.locale
												})}
									</td>
									<td
										class="h-8! border-b! border-border/40! px-3! py-0! text-right tabular-nums whitespace-nowrap"
									>
										{line.total == null
											? '—'
											: format({ kind: 'money' }, line.total, {
													locale: ctx.locale,
													...(lineCurrency ? { currency: lineCurrency } : {})
												})}
									</td>
								{/if}
								<td class="h-8! border-b! border-border/40! px-3! py-0! whitespace-nowrap">
									{line.packaging?.name || '—'}
								</td>
								{#if commercial && isSales}
									<td class="h-8! border-b! border-border/40! px-3! py-0! whitespace-nowrap">
										{line.purchase_order_no || '—'}
									</td>
								{/if}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</div>
	</div>
{/if}
