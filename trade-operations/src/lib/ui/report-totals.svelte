<script lang="ts">
	// What a report adds up to: each figure under its label, a line a currency or unit. While a report loads its lines
	// stay with dashes in their place, so nothing moves when they arrive.
	import { Grid, Stack } from '@norbital-ai/ui/layout';

	/** What one currency or unit adds up to. */
	type TotalsRow = {
		readonly key: string;
		readonly figures: readonly { readonly label: string; readonly value: string }[];
	};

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
	class="@container min-w-0 shrink-0 rounded-control border border-border bg-surface-card px-4 py-2"
>
	<Stack gap="xs">
		{#each shown as row, index (row.key)}
			<Grid
				as="dl"
				minimum="compact"
				gap="md"
				row_gap="xs"
				data-metrics
				class={index > 0 ? 'border-t border-border/60 pt-1.5' : undefined}
			>
				{#each row.figures as figure (figure.label)}
					<div class="min-w-0">
						<dt class="text-xs text-muted-foreground break-words">
							{figure.label}
						</dt>
						<dd class="text-sm font-medium tabular-nums break-words">
							{figure.value}
						</dd>
					</div>
				{/each}
			</Grid>
		{/each}
	</Stack>
</div>
