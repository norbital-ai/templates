<script lang="ts">
	// The order form's product list. Products the workspace's rule folds away stay out of the list until the person
	// asks for them, and new ones carry a mark; both rules are the administrator's (`product-rules.ts`).
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Badge, Button, Combobox } from '@norbital-ai/ui';
	import type { ListedProduct, ProductMark } from '../../../lib/product-rules.js';

	let {
		ctx,
		products,
		marks,
		status,
		value,
		disabled = false,
		on_change
	}: {
		ctx: PageContext;
		/** Every product on offer, and how each is listed; empty while they load. */
		products: readonly ListedProduct[];
		marks: ReadonlyMap<Id<'products'>, ProductMark>;
		status: 'idle' | 'loading' | 'failed';
		value: Id<'products'> | null;
		disabled?: boolean;
		on_change(next: Id<'products'> | null): void;
	} = $props();

	let unfolded = $state(false);
	const byId = $derived(new Map(products.map((product) => [product.id, product])));
	const folded = $derived(products.filter(({ id }) => marks.get(id) === 'hidden'));
	const option = (product: ListedProduct, group?: string) => ({
		value: product.id,
		label: product.name,
		keywords: [product.code, product.spec].filter(Boolean).join(' '),
		title: `${product.code} | ${product.name}`,
		...(group === undefined ? {} : { group })
	});
	const options = $derived([
		...products.filter(({ id }) => marks.get(id) !== 'hidden').map((product) => option(product)),
		...(unfolded ? folded.map((product) => option(product, ctx.t('products.hidden'))) : [])
	]);
</script>

{#snippet lead(row: { readonly value: Id<'products'> })}
	{@const product = byId.get(row.value)}
	{#if product}
		<Badge variant="outline">{product.code}</Badge>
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
