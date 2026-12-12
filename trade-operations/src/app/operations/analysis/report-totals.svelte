<script lang="ts">
	import type { Snippet } from 'svelte';
	let { children }: { children: Snippet } = $props();
</script>

<dl
	class="flex min-w-0 flex-wrap gap-x-8 gap-y-2 rounded-control border border-border bg-surface-card px-4 py-3
	[&>div]:min-w-0 [&>div]:max-w-full [&>div]:flex [&>div]:flex-col [&>div]:gap-0.5
	[&_dd]:text-base [&_dd]:font-medium [&_dd]:tabular-nums [&_dd]:[overflow-wrap:anywhere]
	[&_dt]:text-xs [&_dt]:text-muted-foreground"
>
	{@render children()}
</dl>
