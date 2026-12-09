<!--
@component
A list edited in place: each entry's controls, a bin beside them, and one button that adds another.
-->
<script lang="ts" generics="T">
	import { Button, Icon } from '@norbital-ai/ui';
	import { Inline, Stack } from '@norbital-ai/ui/layout';
	import type { Snippet } from 'svelte';

	let {
		entries,
		blank,
		add,
		remove,
		empty,
		disabled,
		entry,
		on_change
	}: {
		entries: readonly T[];
		/** What a new entry starts as. */
		blank: T;
		add: string;
		remove: string;
		empty: string;
		disabled: boolean;
		entry: Snippet<[T, (next: T) => void]>;
		on_change(next: readonly T[]): void;
	} = $props();
</script>

<Stack gap="md">
	{#each entries as one, index (index)}
		<Inline gap="sm" align="start" class="border-b pb-4">
			<div class="min-w-0 flex-1">
				{@render entry(one, (next) => on_change(entries.with(index, next)))}
			</div>
			{#if !disabled}
				<Button
					variant="ghost"
					size="icon"
					aria-label={remove}
					onclick={() => on_change(entries.toSpliced(index, 1))}
				>
					<Icon name="lucide:trash-2" class="size-4" />
				</Button>
			{/if}
		</Inline>
	{:else}
		<p class="text-meta">{empty}</p>
	{/each}
	{#if !disabled}
		<div>
			<Button variant="outline" onclick={() => on_change([...entries, blank])}>
				<Icon name="lucide:plus" class="size-4" />{add}
			</Button>
		</div>
	{/if}
</Stack>
