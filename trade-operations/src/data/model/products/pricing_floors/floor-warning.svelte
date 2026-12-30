<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { FormState } from '@norbital-ai/ui';
	import { BigDecimal, Option } from 'effect';
	import { inventoryCost, purchaseLotCostRead } from '../../../../service/lot_cost/+service.js';
	import { inventoryReads } from '../../../../service/lot_cost/io.js';

	let {
		form,
		ctx
	}: {
		form: FormState;
		ctx: PageContext;
	} = $props();
	const stockCtx = $derived(ctx.with({ query: { products: 'stock', stock_snapshots: 'row' } }));
	const costCtx = $derived(ctx.with({ query: { source_lot_costs: 'row' } }));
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
			stockCtx === null ||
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
	const held = $derived(
		product === null || stockCtx === null ? null : inventoryReads(stockCtx, product)
	);
	const priced = $derived(held?.products.current?.rows[0]);
	const productSource = $derived(priced?.source ?? null);
	const purchaseRead = $derived.by(() => {
		if (productSource === null || costCtx === null) return null;
		// fuselage-check:allow page-read-waterfall -- the lot costs are of the product's own source, which only the product read names
		return costCtx.query.source_lot_costs(purchaseLotCostRead(productSource));
	});
	const purchaseCosts = $derived(purchaseRead?.current?.rows[0]);
	const below = $derived(
		basis !== null && held?.products.current && held.lots.current
			? inventoryCost(priced, held.lots.current.rows, basis, purchaseCosts).below
			: false
	);
</script>

{#if held?.products.error || held?.lots.error || purchaseRead?.error}<p
		role="status"
		class="text-sm text-muted-foreground"
	>
		{ctx.t('component.inventory_cost_unavailable')}
	</p>{:else if below}<p role="status" class="text-sm text-foreground">
		{ctx.t('component.below_inventory_cost')}
	</p>{/if}
