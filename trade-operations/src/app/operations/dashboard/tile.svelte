<script lang="ts">
	// One dashboard figure in its card: a link to the report it counts, a button that opens its table below, or a
	// status when it opens nothing.
	import type { ComponentProps, Snippet } from 'svelte';
	import { Icon } from '@norbital-ai/ui';
	import { Bound, Inline, Stack } from '@norbital-ai/ui/layout';

	type BoundRest = Omit<
		ComponentProps<typeof Bound>,
		'as' | 'pad' | 'class' | 'title' | 'children' | 'href' | 'onclick'
	>;
	type Common = {
		title: string;
		icon: string;
		children: Snippet;
	};
	type LinkTile = Common &
		BoundRest & {
			href: string;
			onclick?: never;
			selected?: never;
		};
	type ButtonTile = Common &
		BoundRest & {
			onclick: () => void;
			selected?: boolean;
			href?: never;
		};
	type StaticTile = Common &
		BoundRest & {
			href?: never;
			onclick?: never;
			selected?: never;
		};
	type Props = LinkTile | ButtonTile | StaticTile;

	let props: Props = $props();
</script>

{#snippet body(glyph: string)}
	<Stack as="span" gap="xs">
		<Inline as="span" justify="between" gap="sm">
			<span class="text-overline">{props.title}</span>
			<Icon name={glyph} class="size-4 text-muted-foreground" />
		</Inline>
		{@render props.children()}
	</Stack>
{/snippet}

{#if props.href !== undefined}
	{@const {
		title: _title,
		icon: _icon,
		children: _children,
		href,
		onclick: _onclick,
		selected: _selected,
		...rest
	} = props}
	<Bound
		as="a"
		{href}
		{...rest}
		pad="md"
		class="rounded-control border border-border bg-surface-card text-start transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-ring"
	>
		{@render body('lucide:arrow-up-right')}
	</Bound>
{:else if props.onclick !== undefined}
	{@const {
		title: _title,
		icon,
		children: _children,
		onclick,
		selected,
		href: _href,
		...rest
	} = props}
	<Bound
		as="button"
		type="button"
		aria-pressed={Boolean(selected)}
		{onclick}
		{...rest}
		pad="md"
		class={selected
			? 'rounded-control border border-primary bg-surface-card text-start'
			: 'rounded-control border border-border bg-surface-card text-start transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-ring'}
	>
		{@render body(icon)}
	</Bound>
{:else}
	{@const {
		title: _title,
		icon,
		children: _children,
		href: _href,
		onclick: _onclick,
		selected: _selected,
		...rest
	} = props}
	<Bound
		as="div"
		{...rest}
		pad="md"
		class="rounded-control border border-border bg-surface-card text-start"
	>
		{@render body(icon)}
	</Bound>
{/if}
