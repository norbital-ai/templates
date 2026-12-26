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
		entry,
		on_change
	}: {
		entries: readonly T[];
		blank: T;
		add: string;
		remove: string;
		empty: string;
		disabled: boolean;
		entry: Snippet<[T, (next: T) => void, number]>;
		on_change(next: readonly T[]): void;
	} = $props();
</script>

<Stack gap="md">
	<Stack gap="none" divided>
		{#each entries as one, index (index)}
			<Bound pad="sm">
				<Inline gap="sm" align="start">
					<Bound size="fill">
						{@render entry(one, (next) => on_change(entries.with(index, next)), index)}
					</Bound>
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
