<script lang="ts">
	// What a report adds up to: each figure under its label, a line a currency or unit. While a report loads its lines
	// stay with dashes in their place, so nothing moves when they arrive.
	import { cn } from '@norbital-ai/ui';
	import { Stack } from '@norbital-ai/ui/layout';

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
	const across = $derived(Math.max(...shown.map(({ figures }) => figures.length)));
</script>

<div
	aria-busy={rows === null}
	class="@container min-w-0 shrink-0 rounded-control border border-border bg-surface-card px-4 py-2"
	style:--across={across}
>
	<Stack gap="xs">
		{#each shown as row, index (row.key)}
			<dl
				class={cn(
					across <= 3
						? 'grid grid-cols-2 gap-x-4 gap-y-1 @md:grid-cols-[repeat(var(--across),minmax(0,1fr))]'
						: 'grid grid-cols-2 gap-x-4 gap-y-1 @xl:grid-cols-[repeat(var(--across),minmax(0,1fr))]',
					index > 0 &&
						(across <= 3 ? '@max-md:border-t @max-md:pt-1' : '@max-xl:border-t @max-xl:pt-1')
				)}
			>
				{#each row.figures as figure (figure.label)}
					<div class="min-w-0">
						<!-- said once, over the first line -->
						<dt
							class={cn(
								'truncate text-xs text-muted-foreground',
								index > 0 && (across <= 3 ? '@md:sr-only' : '@xl:sr-only')
							)}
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
	</Stack>
</div>
