<script lang="ts">
	// A quantity as a table cell shows it: always with its unit, on a phone card too.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { format } from '@norbital-ai/ui';
	import { BigDecimal } from 'effect';
	import { fixedDecimal } from '../purchase-listing.js';

	let {
		ctx,
		value,
		unit
	}: {
		ctx: PageContext;
		/** In the unit named, as `qtyToDisplay` answers it. */
		value: string | null | undefined;
		unit: string | null | undefined;
	} = $props();
	/** To the kilogram, whatever it was worked out from. */
	const rounded = $derived(
		value == null ? null : fixedDecimal(BigDecimal.fromStringUnsafe(value), 3)
	);
</script>

{#if value == null}
	<span class="text-muted-foreground">—</span>
{:else}
	<span class={value.startsWith('-') ? 'tabular-nums text-destructive' : 'tabular-nums'}>
		{format({ kind: 'decimal', scale: 3 }, rounded, { locale: ctx.locale })}
		{unit ?? ''}
	</span>
{/if}
