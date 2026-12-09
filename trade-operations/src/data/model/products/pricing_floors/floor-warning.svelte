<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { FormState } from '@norbital-ai/ui';
	import { BigDecimal, Option } from 'effect';
	import { inventoryCost, inventoryCostRead } from '../../../../lib/lot-cost.js';

	let {
		form,
		ctx
	}: {
		form: FormState;
		ctx: PageContext;
	} = $props();
	const warehouseGroup = $derived(String(form.row.group_code ?? '').trim());
	const basis = $derived.by(() => {
		const product = form.id<'products'>('product'),
			unit = String(form.row.unit ?? ''),
			currency = String(form.row.currency ?? ''),
			price = String(form.row.floor_price ?? ''),
			tax_rate = String(form.row.tax_rate ?? '0');
		if (
			!product ||
			!unit ||
			!Intl.supportedValuesOf('currency').includes(currency) ||
			!price ||
			!ctx.catalog?.stock_snapshots ||
			[price, tax_rate].some((value) => Option.isNone(BigDecimal.fromString(value)))
		)
			return null;
		return {
			product,
			unit,
			currency,
			price,
			tax_inclusive: form.row.tax_inclusive === true,
			tax_rate
		};
	});
	// the product's lots are read once per product; the comparison follows the edited price
	const product = $derived(basis?.product ?? null);
	const lots = $derived(
		product === null ? null : ctx.query(inventoryCostRead(product, warehouseGroup))
	);
	const below = $derived(
		basis !== null && lots?.current ? inventoryCost(lots.current, basis).below : false
	);
</script>

{#if lots?.error}<p role="status" class="text-sm text-muted-foreground">
		{ctx.t('component.inventory_cost_unavailable')}
	</p>{:else if below}<p role="status" class="text-sm text-foreground">
		{ctx.t('component.below_inventory_cost')}
	</p>{/if}
