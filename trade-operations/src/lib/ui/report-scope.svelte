<script lang="ts">
	// Single-row auto-compacting scope bar for `ViewToolbar.trailing`, built directly on `@norbital-ai/ui`'s
	// `<ScopeBar>`. Never wraps onto a second line: on narrow desktop panes or phones, overflowing
	// scope selectors automatically fold right-to-left into a compact More (`⋯`) popover with an
	// active-filter indicator.
	import { ScopeBar, type ScopeBarItem } from '@norbital-ai/ui';
	import type { Snippet } from 'svelte';

	let {
		label,
		items,
		children
	}: {
		label: string;
		/** Structured scope controls for per-item auto-compaction. */
		items?: readonly ScopeBarItem[];
		/** Single-slot fallback wrapped as one scope item when `items` is omitted. */
		children?: Snippet;
	} = $props();

	const resolvedItems = $derived<readonly ScopeBarItem[]>(
		items ?? (children ? [{ key: 'scope', snippet: children }] : [])
	);
</script>

<ScopeBar {label} items={resolvedItems} />
