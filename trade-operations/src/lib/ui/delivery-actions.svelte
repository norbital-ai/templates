<script lang="ts">
	// What can be done with one delivery. Over a table's row it shows on hover; with a name, it is the picked row's bar at
	// the foot of the sheet, where a finger finds it.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button } from '@norbital-ai/ui';
	import type { ReservationKind } from '../cover.js';

	let {
		ctx,
		name,
		kinds,
		on_act,
		on_open
	}: {
		ctx: PageContext;
		/** The picked row's name; absent over a row, which names itself. */
		name?: string;
		kinds: readonly ReservationKind[];
		on_act: (kind: ReservationKind) => void;
		/** Opens its order, where the viewer may read it. */
		on_open?: (() => void) | undefined;
	} = $props();
</script>

<div
	class={[
		'flex items-center gap-1',
		name === undefined ? 'px-1 [@media(hover:none)]:hidden' : 'min-w-0 flex-1 flex-wrap justify-end'
	]}
>
	{#if name !== undefined}<span class="me-auto min-w-0 truncate text-sm">{name}</span>{/if}
	<!-- on a phone the buttons take a line of their own together, never one by one -->
	<div class="flex shrink-0 items-center gap-1">
		{#if on_open}
			<Button variant="ghost" onclick={on_open}>{ctx.t('stock.forecast.open_order')}</Button>
		{/if}
		{#each kinds as kind (kind)}
			<Button variant="outline" onclick={() => on_act(kind)}>
				{ctx.t(`cover.action.${kind}`)}
			</Button>
		{/each}
	</div>
</div>
