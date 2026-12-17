<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Combobox } from '@norbital-ai/ui';
	import { scopeOf, type RegionStock, type StockScope } from '../../../lib/stock-availability.js';

	let {
		ctx,
		regions,
		scope,
		on_change
	}: {
		ctx: PageContext;
		/** The regions to choose from; one named twice is offered once. */
		regions: readonly Pick<RegionStock, 'region_key' | 'region'>[];
		scope: StockScope;
		on_change: (next: StockScope) => void;
	} = $props();

	const options = $derived([
		{ value: 'all', label: ctx.t('stock.availability.all_regions') },
		...[
			...new Map(
				regions.map((region) => [
					scopeOf(region),
					region.region ?? ctx.t('stock.availability.no_region')
				])
			)
		]
			.map(([value, label]) => ({ value, label }))
			.sort((a, b) => a.label.localeCompare(b.label))
	]);
</script>

<div class="w-48">
	<Combobox
		{options}
		value={scope}
		aria-label={ctx.t('models.warehouses.fields.group_code')}
		on_change={(next) => on_change(next ?? 'all')}
	/>
</div>
