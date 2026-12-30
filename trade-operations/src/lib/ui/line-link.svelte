<script lang="ts">
	// What a line names, in the words the line keeps, so it is there with the line; it opens that record.
	import type { Id } from '@norbital-ai/fuselage';
	import { Icon } from '@norbital-ai/ui';
	import type { StockViewerCtx } from '../cover.js';

	let {
		ctx,
		to,
		name
	}: {
		ctx: StockViewerCtx;
		to:
			| { readonly model: 'products'; readonly id: Id<'products'> }
			| { readonly model: 'orders'; readonly id: Id<'orders'> };
		name: string | null | undefined;
	} = $props();
</script>

<button
	type="button"
	title={name || undefined}
	class="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-[3px] text-left text-foreground transition-colors hover:text-brand-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
	onclick={(event) => {
		event.stopPropagation();
		if (to.model === 'products') ctx.open('products', to.id);
		else ctx.open('orders', to.id);
	}}
>
	<Icon name="lucide:link-2" class="size-3 shrink-0 text-muted-foreground" />
	<span class="min-w-0 truncate">{name || '—'}</span>
</button>
