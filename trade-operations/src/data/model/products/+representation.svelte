<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { BigDecimal } from 'effect';
	import {
		Chart,
		EmptyState,
		Field,
		Picker,
		RecordForm,
		Section,
		type FieldEditor,
		type RecordView
	} from '@norbital-ai/ui';
	import { Bound, Grid, Scroll, Stack } from '@norbital-ai/ui/layout';
	import { commercialSalesRead, salesDetail, salesRead } from '../../../lib/reports.js';
	import { displayUnit, priceToDisplay } from '../../../lib/unit-display.js';
	let {
		view,
		ctx
	}: {
		view: RecordView<'products'>;
		ctx: PageContext;
	} = $props();
	const id = $derived(view.mode !== 'create' ? view.record.id : null);
	const canAssignLogistics = $derived(Boolean(ctx.catalog?.products?.update));
	const logisticsTeamsQuery = $derived(
		ctx.catalog?.sys_team
			? ctx.query({
					sys_team: { where: { policies: { has: 'logistics' } }, fields: ['id'], limit: 100 }
				})
			: null
	);
	const logisticsTeamIds = $derived(
		logisticsTeamsQuery?.current?.sys_team.rows.map((team) => team.id) ?? []
	);
	const logisticsWhere = $derived(
		logisticsTeamIds.length > 0
			? { active: { eq: true }, team: { in: logisticsTeamIds } }
			: { active: { eq: true } }
	);
	// the product's own order lines: its shipments are theirs, filtered in the read
	const linesRead = $derived(
		id && ctx.catalog?.source_sales_lines && ctx.catalog.order_lines
			? ctx.query({
					order_lines: { where: { product: { eq: id } }, fields: ['id'], limit: 10_000 }
				})
			: null
	);
	const lineIds = $derived(linesRead?.current?.order_lines.rows.map((row) => row.id) ?? []);
	const sales = $derived.by(() => {
		if (!id || lineIds.length === 0 || !ctx.catalog?.source_sales_lines) return null;
		const read =
			ctx.catalog.source_sales_lines.output === 'commercial' ? commercialSalesRead : salesRead;
		return ctx.query({
			products: { ...read.products, where: { id: { eq: id } }, limit: 1 },
			source_sales_lines: {
				...read.source_sales_lines,
				where: {
					active: { eq: true },
					kind: { eq: 'shipment' },
					order_line: { in: lineIds }
				},
				order_by: { business_on: 'desc' },
				limit: 100
			}
		});
	});
	const salesFailure = $derived(linesRead?.error ?? sales?.error);
	// the chart names no salesperson
	const rows = $derived(
		(sales?.current
			? salesDetail({ ...sales.current, sys_user: { rows: [], next: null, total: 0 } })
			: []
		)
			.filter((row) => row.product === id)
			.map((row) => ({
				...row,
				display_unit: displayUnit(row.unit, ctx.locale),
				sold_price: priceToDisplay(row.sold_price, row.unit),
				floor_net: priceToDisplay(row.floor_net, row.unit)
			}))
			.sort((a, b) => a.business_on.localeCompare(b.business_on))
	);
	const floors = $derived(
		id && ctx.catalog?.pricing_floors
			? ctx.query({
					pricing_floors: {
						where: { product: { eq: id } },
						fields: [
							'effective_on',
							'currency',
							'unit',
							'group_code',
							'floor_price',
							'tax_inclusive',
							'tax_rate'
						],
						order_by: { effective_on: 'desc' },
						limit: 200
					},
					warehouses: { fields: ['group_code', 'group_name'], limit: 1000 }
				})
			: null
	);
	const regionNames = $derived.by(() => {
		const map = new Map<string, string>();
		for (const w of floors?.current?.warehouses.rows ?? []) {
			if (w.group_code && w.group_name?.trim()) map.set(w.group_code, w.group_name.trim());
		}
		return map;
	});
	const rates = $derived(
		floors?.current?.pricing_floors.rows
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
					price: priceToDisplay(net, floor.unit) ?? net
				};
			})
			.reverse() ?? []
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
									on: r.business_on,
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
				{#if salesFailure}<EmptyState
						variant="inset"
						tone="danger"
						title={salesFailure.message}
					/>{/if}
				{#if floors?.error}<EmptyState
						variant="inset"
						tone="danger"
						title={floors.error.message}
					/>{/if}
				{#if linesRead?.current?.order_lines.next || sales?.current?.source_sales_lines.next || floors?.current?.pricing_floors.next}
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
				{#if (linesRead?.loading || sales?.loading || floors?.loading) && rows.length === 0 && rates.length === 0}
					<p class="text-sm text-muted-foreground" role="status">
						{ctx.t('component.pricing_history_loading')}
					</p>
				{:else if !linesRead?.error && !sales?.error && !floors?.error && rows.length === 0 && rates.length === 0}
					<EmptyState variant="inset" title={ctx.t('component.pricing_history_empty')} />
				{/if}
			{/if}
		</Stack>
	</Scroll>
{/snippet}
{#snippet logisticsPicker(field: FieldEditor)}
	<Picker
		{ctx}
		of="sys_user"
		where={logisticsWhere}
		id={field.id}
		value={typeof field.value === 'string' ? field.value : null}
		on_change={field.on_change}
		disabled={field.disabled}
		invalid={Boolean(field.error)}
	/>
{/snippet}

<!-- Kingdee owns master fields; logistics_handler lives locally and survives re-sync -->
<RecordForm
	{ctx}
	{view}
	{...canAssignLogistics ? {} : { lock: ctx.t('component.kingdee_readonly') }}
	tabs={id && (ctx.catalog?.pricing_floors || ctx.catalog?.source_sales_lines)
		? [{ name: 'pricing', title: ctx.t('component.pricing_history'), body: pricing }]
		: []}
>
	<Section first name="product">
		<Grid gap="md" minimum="compact">
			<Field {ctx} name="external_code" readonly />
			<Field {ctx} name="source_number" readonly />
			<Field {ctx} name="name" readonly />
			<Field {ctx} name="category" readonly />
			<Field {ctx} name="spec" readonly />
			<Field {ctx} name="brand" readonly />
			<Field {ctx} name="brand_en" readonly />
			<Field {ctx} name="logistics_handler" editor={logisticsPicker} />
			<Field {ctx} name="producing_area" readonly />
			<Field {ctx} name="unit" readonly />
			<Field {ctx} name="currency" readonly />
			<Field {ctx} name="unit_price" readonly />
			<Field {ctx} name="tax_rate" readonly />
			<Field {ctx} name="active" readonly />
		</Grid>
	</Section>
</RecordForm>
