<script lang="ts" module>
	/** What one currency or unit adds up to. */
	export type TotalsRow = {
		readonly key: string;
		readonly figures: readonly { readonly label: string; readonly value: string }[];
	};
</script>

<script lang="ts">
	// What a report adds up to, a row a currency or unit. The figures stand in fixed columns, and while a report loads the
	// row stays with dashes in their place, so nothing moves when they arrive.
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
</script>

<div
	aria-busy={rows === null}
	class="min-w-0 shrink-0 divide-y rounded-control border border-border bg-surface-card"
>
	{#each shown as row (row.key)}
		<dl class="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-x-4 gap-y-2 px-4 py-2.5">
			{#each row.figures as figure (figure.label)}
				<div class="min-w-0">
					<dt class="truncate text-xs text-muted-foreground" title={figure.label}>
						{figure.label}
					</dt>
					<dd class="font-medium wrap-anywhere tabular-nums">{figure.value}</dd>
				</div>
			{/each}
		</dl>
	{/each}
</div>
