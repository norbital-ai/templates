<script lang="ts">
	// What can be done with one delivery. Over a table's row it shows on hover; with a name, it is the picked row's bar at
	// the foot of the sheet, where a finger finds it.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, Tooltip } from '@norbital-ai/ui';
	import type { ReservationKind } from '../cover.js';

	let {
		ctx,
		name,
		kinds,
		disabled,
		always_show = false,
		on_act,
		on_open
	}: {
		ctx: PageContext;
		/** The picked row's name; absent over a row, which names itself. */
		name?: string;
		kinds: readonly ReservationKind[];
		/** Optional disabled reason tooltip keyed by action kind. */
		disabled?: Readonly<Partial<Record<ReservationKind, string>>> | undefined;
		/** Keep inline actions visible on touch viewports when rendered inside an explicit table column. */
		always_show?: boolean;
		on_act: (kind: ReservationKind) => void;
		/** Opens its order, where the viewer may read it. */
		on_open?: (() => void) | undefined;
	} = $props();
</script>

<div
	class={[
		'flex items-center gap-1',
		name === undefined
			? always_show
				? 'justify-end'
				: 'px-1 [@media(hover:none)]:hidden'
			: 'min-w-0 flex-1 flex-wrap justify-end'
	]}
>
	{#if name !== undefined}<span class="min-w-0 grow truncate text-sm">{name}</span>{/if}
	<!-- on a phone the buttons take a line of their own together, never one by one -->
	<div class="flex shrink-0 items-center gap-1">
		{#if on_open}
			<Button variant="ghost" onclick={on_open}>{ctx.t('stock.forecast.open_order')}</Button>
		{/if}
		{#each kinds as kind (kind)}
			{@const reason = disabled?.[kind]}
			{#if reason}
				<Tooltip text={reason} side="top" content_class="max-w-72 whitespace-normal">
					{#snippet trigger({ props })}
						<span {...props} class="inline-flex">
							<Button variant="outline" disabled>
								{ctx.t(`cover.action.${kind}`)}
							</Button>
						</span>
					{/snippet}
				</Tooltip>
			{:else}
				<Button variant="outline" onclick={() => on_act(kind)}>
					{ctx.t(`cover.action.${kind}`)}
				</Button>
			{/if}
		{/each}
	</div>
</div>
