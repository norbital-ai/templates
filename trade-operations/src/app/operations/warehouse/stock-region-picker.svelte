<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Combobox, InputGroup } from '@norbital-ai/ui';
	import ReportScope from '../../../lib/ui/report-scope.svelte';
	import {
		scopeOf,
		type RegionStock,
		type StockScope
	} from '../../../service/stock_availability/+service.js';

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

<ReportScope label={ctx.t('reports.scope.filters')}>
	<InputGroup label={ctx.t('models.orders.fields.warehouse')} for="stock-region">
		<Combobox
			id="stock-region"
			searchable={false}
			{options}
			value={scope}
			on_change={(next) => on_change(next ?? 'all')}
		/>
	</InputGroup>
</ReportScope>
