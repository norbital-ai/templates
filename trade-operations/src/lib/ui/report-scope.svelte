<script lang="ts">
	// What a report is scoped to, flush right on its title's line. A report with totals over its table gives its title
	// here, so the line stands over both; one that is only a table passes the pickers to that table's own title line
	// (`toolbar.trailing`).
	import { Button } from '@norbital-ai/ui';
	import type { Snippet } from 'svelte';

	let {
		label,
		title,
		back,
		children
	}: {
		label: string;
		title?: string;
		/** Out of the one account, product or lot the title names. */
		back?: { readonly label: string; readonly run: () => void } | null;
		children: Snippet;
	} = $props();
</script>

{#snippet pickers()}
	<div
		role="group"
		aria-label={label}
		class="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2 max-sm:w-full [&>*]:min-w-0 [&>*]:max-w-full max-sm:[&>*]:w-full"
	>
		{@render children()}
	</div>
{/snippet}

{#if title === undefined}
	{@render pickers()}
{:else}
	<div class="flex min-w-0 shrink-0 flex-wrap items-center gap-2">
		{#if back}
			<Button variant="outline" onclick={back.run}>{back.label}</Button>
		{/if}
		<h2 class="min-w-0 truncate text-sm font-medium max-md:text-base" {title}>{title}</h2>
		{@render pickers()}
	</div>
{/if}
