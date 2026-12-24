<script lang="ts">
	// A quantity as a table cell shows it: always with its unit, on a phone card too.
	import { Decimal } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { format } from '@norbital-ai/ui';
	import { BigDecimal } from 'effect';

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
		value == null ? null : Decimal.text(BigDecimal.fromStringUnsafe(value), 3)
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
