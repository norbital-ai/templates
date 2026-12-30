<script lang="ts">
	import { Decimal, PlainDate } from '@norbital-ai/fuselage';
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { BigDecimal } from 'effect';
	import { Chart, EmptyState, Field, RecordForm, Section } from '@norbital-ai/ui';
	import { Bound, Grid, Scroll, Stack } from '@norbital-ai/ui/layout';
	import { displayUnit, shownPrice } from '../../../service/quantities/+service.js';
	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'products'>;
		ctx: ModelPageContext<'products'>;
	} = $props();
	const id = $derived(view.mode !== 'create' ? view.record.id : null);
	const day = ctx.clock('day');
	const salesLinesCtx = $derived(
		ctx.for(
			'manager',
			'finance',
			'sales',
			'sales_all_orders',
			'procurement_all_orders',
			'$approval'
		)
	);
	const floorsCtx = $derived(ctx.with({ query: { pricing_floors: 'prices', warehouses: 'row' } }));
	// what it was sold at in the last year, order by order, against the floor of its day
	const sales = $derived(
		id && salesLinesCtx !== null
			? salesLinesCtx.query.order_lines({
					name: 'default',
					as_of: 'approved',
					where: {
						product: { eq: id },
						order: {
							is: {
								direction: { eq: 'sales' },
								linked: { eq: true },
								voided: { eq: false },
								ordered_on: { gte: PlainDate.addDays(day.today, -365) }
							}
						}
					},
					// fuselage-check:allow page-read-limit -- the chart plots each sale of the year at its own price; a sum would hide them
					limit: 1000,
					omit: ['product', 'group']
				})
			: null
	);
	const rows = $derived(
		(sales?.current?.rows ?? [])
			.flatMap(({ order, net, quantity, unit, currency, floor_net }) => {
				const goods = BigDecimal.fromStringUnsafe(quantity);
				return order && !BigDecimal.isZero(goods)
					? [
							{
								on: order.ordered_on,
								currency,
								display_unit: displayUnit(unit, ctx.locale),
								sold_price: shownPrice(
									Decimal.text(BigDecimal.divideUnsafe(BigDecimal.fromStringUnsafe(net), goods), 8),
									unit,
									currency
								),
								floor_net: shownPrice(floor_net, unit, currency)
							}
						]
					: [];
			})
			.sort((a, b) => a.on.localeCompare(b.on))
	);
	const floorsRead = $derived(
		id && floorsCtx !== null
			? floorsCtx.query.pricing_floors({
					name: 'prices',
					where: { product: { eq: id } },
					order_by: { effective_on: 'desc' },
					limit: 200
				})
			: null
	);
	// each region's name, once
	const regionsRead = $derived(
		id && floorsCtx !== null
			? floorsCtx.query.warehouses({ name: 'row', aggregate: { by: ['group_code', 'group_name'] } })
			: null
	);
	const floorsError = $derived(floorsRead?.error ?? regionsRead?.error);
	const regionNames = $derived.by(() => {
		const map = new Map<string, string>();
		for (const { key } of regionsRead?.current?.rows ?? []) {
			if (key.group_code && key.group_name?.trim()) map.set(key.group_code, key.group_name.trim());
		}
		return map;
	});
	const rates = $derived(
		(regionsRead?.current ? (floorsRead?.current?.rows ?? []) : [])
			.map((floor) => {
				const net = floor.tax_inclusive
					? BigDecimal.format(
							BigDecimal.scale(
								BigDecimal.round(
									BigDecimal.divideUnsafe(
										BigDecimal.fromStringUnsafe(floor.floor_price),
										BigDecimal.sum(
											BigDecimal.fromBigInt(1n),
											BigDecimal.scale(
												BigDecimal.round(
													BigDecimal.divideUnsafe(
														BigDecimal.fromStringUnsafe(floor.tax_rate),
														BigDecimal.fromBigInt(100n)
													),
													{ scale: 8 }
												),
												8
											)
										)
									),
									{ scale: 8 }
								),
								8
							)
						)
					: floor.floor_price;
				return {
					on: floor.effective_on,
					currency: floor.currency,
					unit: displayUnit(floor.unit, ctx.locale),
					group: regionNames.get(floor.group_code) ?? floor.group_code,
					price: shownPrice(net, floor.unit, floor.currency) ?? net
				};
			})
			.reverse()
	);
	const groups = $derived([...new Set(rows.map((r) => `${r.currency}/${r.display_unit}`))]);
	/** One multi-series step chart per currency/unit, plotting each warehouse region as its own line. */
	const floorCharts = $derived.by(() => {
		const byUnit = new Map<string, typeof rates>();
		for (const rate of rates) {
			const key = `${rate.currency}/${rate.unit}`;
			const bucket = byUnit.get(key) ?? [];
			bucket.push(rate);
			byUnit.set(key, bucket);
		}
		return [...byUnit.entries()].map(([unitKey, entries]) => {
			const regions = [...new Set(entries.map((e) => e.group))].sort();
			const dates = [...new Set(entries.map((e) => e.on))].sort();
			const byDayRegion = new Map(entries.map((e) => [`${e.on}|${e.group}`, e.price]));
			const carried = new Map<string, string>();
			const points = dates.map((on) => {
				const point: Record<string, string | null> = { on };
				for (const region of regions) {
					const fresh = byDayRegion.get(`${on}|${region}`);
					if (fresh !== undefined) carried.set(region, fresh);
					point[region] = carried.get(region) ?? null;
				}
				return point;
			});
			return { unitKey, regions, points };
		});
	});
</script>

{#snippet pricing()}
	<Scroll name="pricing" size="fill" inset>
		<Stack gap="lg">
			{#if id}
				{#each groups as group (group)}
					<Bound height="20rem">
						<Chart
							{ctx}
							of={rows
								.filter((r) => `${r.currency}/${r.display_unit}` === group)
								.map((r) => ({
									on: r.on,
									[ctx.t('component.sold_price')]: r.sold_price,
									[ctx.t('models.pricing_floors.fields.floor_price')]: r.floor_net
								}))}
							x="on"
							y={[
								ctx.t('component.sold_price'),
								...(rows.some(
									(r) => `${r.currency}/${r.display_unit}` === group && r.floor_net !== null
								)
									? [ctx.t('models.pricing_floors.fields.floor_price')]
									: [])
							]}
							kind="scatter"
							title={`${ctx.t('component.pricing_history')} · ${group}`}
						/>
					</Bound>
				{/each}
				{#if sales?.error}<EmptyState
						variant="inset"
						tone="danger"
						title={sales.error.message}
					/>{/if}
				{#if floorsError}<EmptyState
						variant="inset"
						tone="danger"
						title={floorsError.message}
					/>{/if}
				{#if sales?.current?.next || floorsRead?.current?.next}
					<p class="text-sm text-muted-foreground">{ctx.t('reports.product.recent_prices')}</p>
				{/if}
				{#each floorCharts as chart (chart.unitKey)}
					<Bound height="20rem">
						<Chart
							{ctx}
							of={chart.points}
							x="on"
							y={chart.regions}
							kind="line"
							interpolation="step"
							title={`${ctx.t('models.pricing_floors.label')} · ${chart.unitKey}`}
						/>
					</Bound>
				{/each}
				{#if (sales?.loading || floorsRead?.loading || regionsRead?.loading) && rows.length === 0 && rates.length === 0}
					<p class="text-sm text-muted-foreground" role="status">
						{ctx.t('component.pricing_history_loading')}
					</p>
				{:else if !sales?.error && !floorsError && rows.length === 0 && rates.length === 0}
					<EmptyState variant="inset" title={ctx.t('component.pricing_history_empty')} />
				{/if}
			{/if}
		</Stack>
	</Scroll>
{/snippet}
<!-- Kingdee owns a product: nothing of it is typed here -->
<RecordForm
	{ctx}
	{view}
	lock={ctx.t('component.kingdee_readonly')}
	tabs={id && (floorsCtx !== null || salesLinesCtx !== null)
		? [
				{
					name: 'pricing',
					icon: 'lucide:tag',
					title: ctx.t('component.pricing_history'),
					body: pricing
				}
			]
		: []}
>
	<Section first name="product">
		<Grid gap="md" minimum="compact">
			<Field {ctx} name="source_number" readonly />
			<Field {ctx} name="name" readonly />
			<Field {ctx} name="category" readonly />
			<Field {ctx} name="spec" readonly />
			<Field {ctx} name="brand" readonly />
			<Field {ctx} name="brand_en" readonly />
			<Field {ctx} name="producing_area" readonly />
			<Field {ctx} name="unit" readonly />
			<Field {ctx} name="tax_rate" readonly />
			<Field {ctx} name="active" readonly />
		</Grid>
	</Section>
</RecordForm>
