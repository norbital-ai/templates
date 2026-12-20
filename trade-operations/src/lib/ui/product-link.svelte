<script lang="ts">
	// A line's product by the name its line keeps, so it is there with the line; it opens the product.
	import type { Id } from '@norbital-ai/fuselage';
	import { Icon, open_record } from '@norbital-ai/ui';

	let { product, name }: { product: Id<'products'>; name: string | null | undefined } = $props();
</script>

<button
	type="button"
	title={name || undefined}
	class="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-[3px] text-left text-foreground transition-colors hover:text-brand-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
	onclick={(event) => {
		event.stopPropagation();
		open_record('products', product);
	}}
>
	<Icon name="lucide:link-2" class="size-3 shrink-0 text-muted-foreground" />
	<span class="min-w-0 truncate">{name || '—'}</span>
</button>
