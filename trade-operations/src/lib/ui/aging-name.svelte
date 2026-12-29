<script lang="ts">
	// Whose balance it is, or which invoice's. What looks off about it colours and underlines the name, and whoever points
	// at it is told why in words; the days stand in their own column too, so the colour never says it alone.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Tooltip, format } from '@norbital-ai/ui';
	import type { AgingConcern } from '../../service/accounts/+service.js';

	let {
		ctx,
		name,
		concerns
	}: { ctx: PageContext; name: string; concerns: readonly AgingConcern[] } = $props();
	const grave = $derived(concerns.some((one) => one.kind === 'over_limit' || one.past === 90));
	const why = $derived(
		concerns
			.map((one) =>
				one.kind === 'over_limit'
					? ctx.t('reports.aging.concern.over_limit', {
							amount: format({ kind: 'money', currency: one.currency }, one.amount, {
								locale: ctx.locale,
								currency: one.currency
							})
						})
					: ctx.t('reports.aging.concern.overdue', { past: one.past, days: one.days })
			)
			.join(' ')
	);
</script>

{#if concerns.length === 0}{name}{:else}
	<Tooltip text={why}>
		{#snippet trigger({ props })}
			<span
				{...props}
				tabindex={0}
				class={['underline underline-offset-2', grave ? 'text-destructive' : 'text-warning']}
			>
				{name}
			</span>
		{/snippet}
	</Tooltip>
{/if}
