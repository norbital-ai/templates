<script lang="ts" module>
	/** What one currency or unit adds up to. */
	export type TotalsRow = {
		readonly key: string;
		readonly figures: readonly { readonly label: string; readonly value: string }[];
	};
</script>

<script lang="ts">
	// What a report adds up to: each figure under its label, a line a currency or unit. While a report loads its lines
	// stay with dashes in their place, so nothing moves when they arrive.
	import { cn } from '@norbital-ai/ui';

	let {
		rows,
		labels
	}: {
		/** `null` while the report loads or when it failed. */
		rows: readonly TotalsRow[] | null;
		/** The figures every row of this report has. */
		labels: readonly string[];
	} = $props();
	let last: readonly TotalsRow[] = [];
	const shown = $derived.by(() => {
		if (rows !== null && rows.length > 0) return (last = rows);
		const value = rows === null ? '—' : '0';
		return rows === null && last.length > 0
			? last.map((row) => ({ ...row, figures: row.figures.map(({ label }) => ({ label, value })) }))
			: [{ key: '', figures: labels.map((label) => ({ label, value })) }];
	});
	const across = $derived(Math.max(...shown.map(({ figures }) => figures.length)));
</script>

<div
	aria-busy={rows === null}
	class="min-w-0 shrink-0 rounded-control border border-border bg-surface-card px-4 py-2"
	style:--across={across}
>
	{#each shown as row, index (row.key)}
		<dl
			class={cn(
				'grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-[repeat(var(--across),minmax(0,1fr))]',
				index > 0 && 'mt-1 max-sm:border-t max-sm:pt-1'
			)}
		>
			{#each row.figures as figure (figure.label)}
				<div class="min-w-0">
					<!-- said once, over the first line -->
					<dt
						class={cn('truncate text-xs text-muted-foreground', index > 0 && 'sm:sr-only')}
						title={figure.label}
					>
						{figure.label}
					</dt>
					<dd class="truncate text-sm font-medium tabular-nums" title={figure.value}>
						{figure.value}
					</dd>
				</div>
			{/each}
		</dl>
	{/each}
</div>
