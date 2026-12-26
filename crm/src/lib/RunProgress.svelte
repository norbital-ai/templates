<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Button, Icon, Popover } from '@norbital-ai/ui';

	let { label, run, children }: { label: string; run: string | null; children: Snippet } = $props();
</script>

<span aria-live="polite">
	{#if run}
		<Popover.Root>
			<Popover.Trigger>
				{#snippet child({ props })}
					<Button {...props} variant="ghost" size="icon" aria-label={label} title={label}>
						<Icon name="lucide:activity" class="size-4" />
					</Button>
				{/snippet}
			</Popover.Trigger>
			<Popover.Content max_width={384} align="end">
				{@render children()}
			</Popover.Content>
		</Popover.Root>
	{/if}
</span>
