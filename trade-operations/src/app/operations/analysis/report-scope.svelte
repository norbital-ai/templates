<script lang="ts">
	import type { Snippet } from 'svelte';
	let { children, label }: { children: Snippet; label: string } = $props();
</script>

<div
	role="group"
	aria-label={label}
	class="flex min-w-0 flex-wrap items-center gap-2 [&>*]:min-w-0 [&>*]:max-w-full"
>
	{@render children()}
</div>
