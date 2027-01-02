<script lang="ts" generics="T">
	import { Button, Icon } from '@norbital-ai/ui';
	import { Bound, Inline, Stack } from '@norbital-ai/ui/layout';
	import type { Snippet } from 'svelte';

	let {
		entries,
		blank,
		add,
		remove,
		empty,
		disabled,
		inline_remove = true,
		entry,
		on_change
	}: {
		entries: readonly T[];
		blank: T;
		add: string;
		remove: string;
		empty: string;
		disabled: boolean;
		inline_remove?: boolean;
		entry: Snippet<[T, (next: T) => void, number, () => void]>;
		on_change(next: readonly T[]): void;
	} = $props();
</script>

<Stack gap="md">
	<Stack gap="none" divided>
		{#each entries as one, index (index)}
			{@const removeOne = () => on_change(entries.toSpliced(index, 1))}
			<Bound pad="sm">
				{#if inline_remove}
					<Inline gap="sm" align="start">
						<Bound size="fill">
							{@render entry(one, (next) => on_change(entries.with(index, next)), index, removeOne)}
						</Bound>
						{#if !disabled}
							<Button variant="ghost" size="icon" aria-label={remove} onclick={removeOne}>
								<Icon name="lucide:trash-2" class="size-4" />
							</Button>
						{/if}
					</Inline>
				{:else}
					{@render entry(one, (next) => on_change(entries.with(index, next)), index, removeOne)}
				{/if}
			</Bound>
		{:else}
			<p class="text-meta">{empty}</p>
		{/each}
	</Stack>
	{#if !disabled}
		<div>
			<Button variant="outline" onclick={() => on_change([...entries, blank])}>
				<Icon name="lucide:plus" class="size-4" />{add}
			</Button>
		</div>
	{/if}
</Stack>
