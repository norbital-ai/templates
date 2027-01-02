<script lang="ts">
	// The order form's product list. Products the workspace's rule folds away stay out of the list until the person
	// asks for them, and new ones carry a mark; both rules are the administrator's (`service/product_rules`).
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Badge, Button, Combobox } from '@norbital-ai/ui';
	import type { ListedProduct, ProductMark } from '../../../service/product_rules/+service.js';

	let {
		ctx,
		products,
		marks,
		status,
		value,
		disabled = false,
		available_by_product = null,
		in_stock_only = false,
		on_change
	}: {
		ctx: PageContext;
		/** Every product on offer, and how each is listed; empty while they load. */
		products: readonly ListedProduct[];
		marks: ReadonlyMap<Id<'products'>, ProductMark>;
		status: 'idle' | 'loading' | 'failed';
		value: Id<'products'> | null;
		disabled?: boolean;
		/** Optional live warehouse stock badges (Available / Reserved) keyed by product id. */
		available_by_product?: ReadonlyMap<Id<'products'>, string> | null;
		/** When true (Reserve-from-stock mode), restricts options strictly to products present in `available_by_product`. */
		in_stock_only?: boolean;
		on_change(next: Id<'products'> | null): void;
	} = $props();

	let unfolded = $state(false);
	const byId = $derived(new Map(products.map((product) => [product.id, product])));
	const inStockOnly = $derived(in_stock_only && available_by_product !== null);
	const folded = $derived(
		inStockOnly ? [] : products.filter(({ id }) => marks.get(id) === 'hidden')
	);
	const option = (product: ListedProduct, group?: string) => ({
		value: product.id,
		label: product.name,
		keywords: [product.code, product.spec].filter(Boolean).join(' '),
		title: `${product.code} | ${product.name}`,
		...(group === undefined ? {} : { group })
	});
	const options = $derived(
		inStockOnly
			? products
					.filter(({ id }) => available_by_product?.has(id) || id === value)
					.map((product) => option(product))
			: [
					...products
						.filter(({ id }) => marks.get(id) !== 'hidden')
						.map((product) => option(product)),
					...(unfolded ? folded.map((product) => option(product, ctx.t('products.hidden'))) : [])
				]
	);
</script>

{#snippet lead(row: { readonly value: Id<'products'> })}
	{@const product = byId.get(row.value)}
	{@const avail = available_by_product?.get(row.value)}
	{#if product}
		<Badge variant="outline">{product.code}</Badge>
		{#if avail}<Badge variant="info">{avail}</Badge>{/if}
		{#if marks.get(product.id) === 'new'}<Badge variant="success">
				{ctx.t('products.new')}
			</Badge>{/if}
	{/if}
{/snippet}
{#snippet footer()}
	{#if folded.length > 0}
		<Button variant="ghost" class="w-full" onclick={() => (unfolded = !unfolded)}>
			{unfolded
				? ctx.t('products.fold')
				: ctx.t('products.unfold', { count: String(folded.length) })}
		</Button>
	{/if}
{/snippet}

<Combobox
	clearable
	{status}
	{disabled}
	{options}
	{value}
	{lead}
	{footer}
	{...value === null ? {} : { display: byId.get(value)?.name ?? '' }}
	search_placeholder={ctx.t('products.search')}
	aria-label={ctx.t('models.order_lines.fields.product')}
	{on_change}
/>
