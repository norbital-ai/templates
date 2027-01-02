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
			'cursor-pointer select-none transition-colors hover:bg-surface-hover active:bg-accent focus-visible:outline-2 focus-visible:outline-ring'
	]}
>
	<Inline as="span" justify="between" gap="sm">
		<span class="min-w-0 truncate text-xs text-muted-foreground">{title}</span>
		<Icon
			name={href === undefined ? icon : 'lucide:arrow-up-right'}
			class="size-4 shrink-0 text-muted-foreground"
		/>
	</Inline>
	<span class="block text-metric tabular-nums break-words">
		{figure ?? '—'}
	</span>
	<span
		class={[
			'block min-h-4 text-xs break-words',
			alert ? 'text-tone-warning-text' : 'text-muted-foreground'
		]}
	>
		{note}
	</span>
</Bound>
