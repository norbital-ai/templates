<script lang="ts">
	// What can be done with one delivery. Over a table's row it shows on hover; with a name, it is the picked row's bar at
	// the foot of the sheet, where a finger finds it.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, Icon, Tooltip } from '@norbital-ai/ui';
	import type { ReservationKind } from '../cover.js';

	let {
		ctx,
		name,
		kinds,
		disabled,
		always_show = false,
		selected = false,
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
		/** Whether this row is currently selected for the bottom action bar on touch devices. */
		selected?: boolean;
		on_act: (kind: ReservationKind) => void;
		/** Opens its order, where the viewer may read it. */
		on_open?: (() => void) | undefined;
	} = $props();

	const hasActions = $derived(on_open !== undefined || kinds.length > 0);
</script>

{#if name !== undefined}
	<div class="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-1.5">
		<span class="min-w-0 grow truncate text-sm">{name}</span>
		<div class="flex flex-wrap items-center justify-end gap-1">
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
{:else if hasActions}
	{#if always_show || !selected}
		<div
			class={[
				'flex items-center gap-1',
				always_show ? 'justify-end' : 'px-1 [@media(hover:none)]:hidden'
			]}
		>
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
	{/if}
	{#if !always_show}
		<span
			class={[
				'hidden items-center px-1 [@media(hover:none)]:inline-flex',
				selected ? 'text-brand' : 'text-muted-foreground'
			]}
			aria-hidden="true"
		>
			<Icon name={selected ? 'lucide:check' : 'lucide:chevron-right'} class="size-4" />
		</span>
	{/if}
{/if}
