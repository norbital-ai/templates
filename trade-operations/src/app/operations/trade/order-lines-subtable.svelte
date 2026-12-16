<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { id_of, type Id } from '@norbital-ai/fuselage';
	import { BigDecimal, Schema } from 'effect';
	import { format, label, open_record, Show, type Row } from '@norbital-ai/ui';
	import { evaluateSalesLineFloor } from '../../../lib/commercial.js';
	import { fulfillmentLine } from '../../../data/model/orders/order-delivery.js';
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

	export type PreviewLine = {
		readonly id: Id<'order_lines'>;
		readonly order: Id<'orders'>;
		readonly product: Id<'products'>;
		readonly quantity: string;
		readonly unit: string;
		readonly shipped_quantity?: string | null;
		readonly line_closed?: boolean | null;
		readonly unit_price?: string | null;
		readonly discount_pct?: string | null;
		readonly tax_rate?: string | null;
		readonly total?: string | null;
		readonly currency?: string | null;
		readonly packaging?: Id<'packagings'> | null;
		readonly purchase_order_no?: string | null;
	};

	let {
		ctx,
		order,
		direction,
		commercial,
		loading,
		lines,
		groupCode,
		floors,
		delivered,
		packagings,
		on_mount
	}: {
		ctx: PageContext;
		order: Row;
		direction: 'sales' | 'purchasing';
		commercial: boolean;
		loading: boolean;
		lines: readonly PreviewLine[];
		groupCode: string | null;
		floors: readonly FloorEntry[];
		delivered: ReadonlyMap<string, BigDecimal.BigDecimal>;
		packagings: ReadonlyMap<Id<'packagings'>, string>;
		on_mount: (id: Id<'orders'>, row: Row) => () => void;
	} = $props();

	const orderId = $derived(isOrderId(order['id']) ? order['id'] : null);
	$effect(() => {
		if (!orderId) return;
		return on_mount(orderId, order);
	});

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
	const floorCheckFor = (line: PreviewLine) => {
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

<div class="py-1.5 pr-3 pl-6">
	<div class="border-l-2 border-border/80 pl-3">
		{#if loading && lines.length === 0}
			<p class="py-1.5 text-xs text-muted-foreground">{ctx.t('dashboard.loading')}</p>
		{:else if lines.length > 0}
			<div class="max-h-52 overflow-auto rounded-sm border border-border/60 bg-card/70">
				<table class="w-full border-collapse text-xs">
					<thead class="sticky top-0 z-10 bg-surface-table-header">
						<tr>
							<th class="h-7! px-2.5! py-0! text-left font-medium text-muted-foreground">
								{label(ctx, 'order_lines', 'product')}
							</th>
							<th class="h-7! px-2.5! py-0! text-right font-medium text-muted-foreground">
								{label(ctx, 'order_lines', 'quantity')}
							</th>
							<th class="h-7! px-2.5! py-0! text-left font-medium text-muted-foreground">
								{label(ctx, 'order_lines', 'unit')}
							</th>
							{#if !draft}
								<th class="h-7! px-2.5! py-0! text-right font-medium text-muted-foreground">
									{ctx.t('component.order_fulfilled')}
								</th>
								<th class="h-7! px-2.5! py-0! text-right font-medium text-muted-foreground">
									{ctx.t('component.order_line_balance')}
								</th>
							{/if}
							{#if commercial}
								<th class="h-7! px-2.5! py-0! text-right font-medium text-muted-foreground">
									{label(ctx, 'order_lines', 'unit_price')}
								</th>
								{#if showFloors}
									<th class="h-7! px-2.5! py-0! text-left font-medium text-muted-foreground">
										{ctx.t('component.pricing_floor_check')}
									</th>
									<th class="h-7! px-2.5! py-0! text-right font-medium text-muted-foreground">
										{ctx.t('component.floor_delta')}
									</th>
								{/if}
								<th class="h-7! px-2.5! py-0! text-right font-medium text-muted-foreground">
									{label(ctx, 'order_lines', 'discount_pct')}
								</th>
								<th class="h-7! px-2.5! py-0! text-right font-medium text-muted-foreground">
									{label(ctx, 'order_lines', 'tax_rate')}
								</th>
								<th class="h-7! px-2.5! py-0! text-right font-medium text-muted-foreground">
									{label(ctx, 'order_lines', 'total')}
								</th>
							{/if}
							<th class="h-7! px-2.5! py-0! text-left font-medium text-muted-foreground">
								{label(ctx, 'order_lines', 'packaging')}
							</th>
							{#if commercial && isSales}
								<th class="h-7! px-2.5! py-0! text-left font-medium text-muted-foreground">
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
								class="cursor-pointer transition-colors hover:bg-muted/40"
								onclick={(event) => {
									if (event.target instanceof Element && event.target.closest('a, button')) return;
									if (orderId) open_record('orders', orderId);
								}}
							>
								<td class="h-8! px-2.5! py-0! whitespace-nowrap">
									<Show
										{ctx}
										kind={{ kind: 'ref', to: 'products' }}
										value={line.product}
										readonly
									/>
								</td>
								<td class="h-8! px-2.5! py-0! text-right tabular-nums whitespace-nowrap">
									{formatDisplayQty(line.quantity, line.unit)}
								</td>
								<td class="h-8! px-2.5! py-0! whitespace-nowrap">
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
									<td class="h-8! px-2.5! py-0! text-right whitespace-nowrap">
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
									<td class="h-8! px-2.5! py-0! text-right whitespace-nowrap">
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
									<td class="h-8! px-2.5! py-0! text-right tabular-nums whitespace-nowrap">
										{formatDisplayPrice(line.unit_price, line.unit, lineCurrency)}
									</td>
									{#if showFloors}
										<td class="h-8! px-2.5! py-0! whitespace-nowrap">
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
										<td class="h-8! px-2.5! py-0! text-right whitespace-nowrap">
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
									<td class="h-8! px-2.5! py-0! text-right tabular-nums whitespace-nowrap">
										{line.discount_pct == null
											? '—'
											: format({ kind: 'decimal', scale: 2 }, line.discount_pct, {
													locale: ctx.locale
												})}
									</td>
									<td class="h-8! px-2.5! py-0! text-right tabular-nums whitespace-nowrap">
										{line.tax_rate == null
											? '—'
											: format({ kind: 'decimal', scale: 2 }, line.tax_rate, {
													locale: ctx.locale
												})}
									</td>
									<td class="h-8! px-2.5! py-0! text-right tabular-nums whitespace-nowrap">
										{line.total == null
											? '—'
											: format({ kind: 'money' }, line.total, {
													locale: ctx.locale,
													...(lineCurrency ? { currency: lineCurrency } : {})
												})}
									</td>
								{/if}
								<td class="h-8! px-2.5! py-0! whitespace-nowrap">
									{line.packaging ? (packagings.get(line.packaging) ?? '—') : '—'}
								</td>
								{#if commercial && isSales}
									<td class="h-8! px-2.5! py-0! whitespace-nowrap">
										{line.purchase_order_no || '—'}
									</td>
								{/if}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</div>
</div>
