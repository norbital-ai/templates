<script lang="ts">
	// One dashboard figure: its name, the figure and one line about it. The three lines keep their height while they load,
	// so no tile grows when its figure arrives. It links to the report it counts, opens its table below, or only tells.
	import type { ComponentProps } from 'svelte';
	import { Icon } from '@norbital-ai/ui';
	import { Bound, Inline } from '@norbital-ai/ui/layout';

	type Props = Omit<
		ComponentProps<typeof Bound>,
		'as' | 'pad' | 'class' | 'title' | 'children' | 'href'
	> & {
		title: string;
		icon: string;
		/** `null` while it loads. */
		figure: string | null;
		note?: string | undefined;
		alert?: boolean;
		href?: string | undefined;
		/** Whether its table is the one open below. */
		selected?: boolean;
	};
	let { title, icon, figure, note, alert = false, href, selected, ...rest }: Props = $props();
</script>

<Bound
	{...rest}
	{...href === undefined ? {} : { href }}
	{...selected === undefined ? {} : { type: 'button', 'aria-pressed': selected }}
	as={href !== undefined ? 'a' : selected !== undefined ? 'button' : 'div'}
	aria-busy={figure === null}
	pad="sm"
	class={[
		'rounded-control border bg-surface-card text-start',
		selected ? 'border-primary' : 'border-border',
		(href !== undefined || selected !== undefined) &&
			'transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-ring'
	]}
>
	<Inline as="span" justify="between" gap="sm">
		<span class="truncate text-xs text-muted-foreground">{title}</span>
		<Icon
			name={href === undefined ? icon : 'lucide:arrow-up-right'}
			class="size-4 shrink-0 text-muted-foreground"
		/>
	</Inline>
	<span class="block truncate text-metric max-sm:text-sm">
		{figure ?? '—'}
	</span>
	<span
		class={[
			'block h-4 truncate text-xs',
			alert ? 'text-tone-warning-text' : 'text-muted-foreground'
		]}
		title={note}
	>
		{note}
	</span>
</Bound>
