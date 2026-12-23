<script lang="ts">
	// One setting of a settings list: what it is and what it does on the left, its control on the right. The list it
	// sits in is a container (`@container`), so the control drops below the words when there is no room beside them.
	import type { Snippet } from 'svelte';

	let {
		title,
		hint,
		wide = false,
		children
	}: {
		title: string;
		hint: string;
		/** A control that holds a sentence or a rule needs more room than a short pick. */
		wide?: boolean;
		children: Snippet;
	} = $props();
</script>

<div
	class={[
		'grid items-start gap-x-6 gap-y-2 py-2.5',
		wide ? '@xl:grid-cols-[minmax(0,1fr)_26rem]' : '@xl:grid-cols-[minmax(0,1fr)_17rem]'
	]}
>
	<div class="min-w-0">
		<p class="text-sm">{title}</p>
		<p class="text-meta">{hint}</p>
	</div>
	<div class="flex min-w-0 flex-col gap-2">{@render children()}</div>
</div>
