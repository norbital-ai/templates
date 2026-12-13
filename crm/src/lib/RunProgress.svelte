<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Icon, Popover } from '@norbital-ai/ui';

	let { label, run, children }: { label: string; run: string | null; children: Snippet } = $props();
</script>

<span class="inline-flex size-8 shrink-0 pointer-coarse:size-11" aria-live="polite">
	{#if run}
		<Popover.Root>
			<Popover.Trigger
				class="inline-flex size-full items-center justify-center rounded-sm hover:bg-accent"
				aria-label={label}
				title={label}
			>
				<Icon name="lucide:activity" class="size-4" />
			</Popover.Trigger>
			<Popover.Content max_width={384} align="end" class="wrap-anywhere">
				{@render children()}
			</Popover.Content>
		</Popover.Root>
	{/if}
</span>
