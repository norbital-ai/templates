<script lang="ts">
	/**
	 * Renders Company Research as structured Markdown with clickable & keyboard-accessible `[n]`
	 * citation popovers, and formatted Use Cases sharing those citations.
	 */
	import {
		Badge,
		Button,
		Icon,
		Popover,
		ReadonlyMarkdown,
		SteadyLabel,
		Surface
	} from '@norbital-ai/ui';
	import { create_clipboard } from '@norbital-ai/ui/behaviors';
	import { Bound, Cluster, Inline, Stack } from '@norbital-ai/ui/layout';
	import type { Reference } from '../service/research/+service.js';
	import { linkCitations, parseResearch, parseUseCase } from '../service/research/+service.js';

	let {
		research,
		useCases,
		mode = 'research',
		emptyText,
		copyLabel = 'Copy',
		copiedLabel = 'Copied',
		openSourceLabel = 'Open source'
	}: {
		research: string | null | undefined;
		useCases?: readonly string[] | null | undefined;
		mode?: 'research' | 'use_cases';
		emptyText: string;
		copyLabel?: string;
		copiedLabel?: string;
		openSourceLabel?: string;
	} = $props();

	const parsed = $derived(parseResearch(research));
	let activePopover = $state<{ readonly ref: Reference; readonly anchor: HTMLElement } | null>(
		null
	);
	let copiedIndex = $state<number | null>(null);
	const clipboard = create_clipboard({ text: '', timeout_ms: 1500 });

	/** Delegates click events on native focusable `<a href="#hq-ref-n">` links rendered inside Markdown. */
	const citationLinks = (node: HTMLElement) => {
		const onClick = (event: MouseEvent) => {
			const target = event.target instanceof HTMLElement ? event.target.closest('a') : null;
			const href = target?.getAttribute('href') ?? '';
			if (!href.startsWith('#hq-ref-')) return;
			event.preventDefault();
			const n = Number(href.slice('#hq-ref-'.length));
			const found = parsed.byNumber.get(n);
			if (found === undefined || !(target instanceof HTMLElement)) return;
			activePopover = { ref: found, anchor: target };
		};
		node.addEventListener('click', onClick);
		return () => node.removeEventListener('click', onClick);
	};

	async function copyUseCase(text: string, index: number) {
		if (await clipboard.copy(text)) copiedIndex = index;
	}
</script>

{#if mode === 'research'}
	{#if !research || research.trim() === ''}
		<p class="text-meta">{emptyText}</p>
	{:else}
		<div class="research-prose" {@attach citationLinks}>
			<ReadonlyMarkdown value={parsed.markdown} />
		</div>
	{/if}
{:else if !useCases || useCases.length === 0}
	<p class="text-meta">{emptyText}</p>
{:else}
	<div class="research-prose" {@attach citationLinks}>
		<Stack gap="sm">
			{#each useCases as item, i (i)}
				{@const uc = parseUseCase(item)}
				{@const isCopied = clipboard.copied && copiedIndex === i}
				<Surface tone="subtle" padding="sm" radius="control">
					<Stack gap="xs" class="min-w-0">
						<Inline align="center" justify={uc.title ? 'between' : 'end'} gap="sm">
							{#if uc.title}
								<h4 class="min-w-0 text-label">{uc.title}</h4>
							{/if}
							<Button
								variant="ghost"
								class="shrink-0 text-muted-foreground"
								onclick={() => void copyUseCase(item, i)}
							>
								<Icon name={isCopied ? 'lucide:check' : 'lucide:copy'} class="size-3" />
								<SteadyLabel
									text={isCopied ? copiedLabel : copyLabel}
									other={isCopied ? copyLabel : copiedLabel}
								/>
							</Button>
						</Inline>
						<ReadonlyMarkdown value={linkCitations(uc.body, parsed.byNumber)} />
					</Stack>
				</Surface>
			{/each}
		</Stack>
	</div>
{/if}

<Popover.Root
	open={activePopover !== null}
	on_open_change={(open) => {
		if (!open) activePopover = null;
	}}
>
	<Popover.Content
		custom_anchor={activePopover?.anchor ?? null}
		side="top"
		align="start"
		max_width={320}
	>
		{#if activePopover !== null}
			{@const ref = activePopover.ref}
			<Bound pad="sm">
				<Stack gap="xs">
					<Cluster align="center" justify="between" gap="xs">
						<Badge variant="outline">[{ref.n}]</Badge>
						<span class="text-meta">{ref.host}</span>
					</Cluster>
					<p class="text-sm font-medium">{ref.title}</p>
					<Inline justify="start">
						<Button variant="ghost" href={ref.url} target="_blank" rel="noopener noreferrer">
							<span>{openSourceLabel}</span>
							<Icon name="lucide:external-link" class="size-3" />
						</Button>
					</Inline>
				</Stack>
			</Bound>
		{/if}
	</Popover.Content>
</Popover.Root>

<style>
	.research-prose :global(a[href^='#hq-ref-']) {
		position: relative;
		display: inline-flex;
		align-items: center;
		vertical-align: super;
		font-size: var(--text-micro);
		line-height: 1;
		font-weight: var(--font-weight-medium);
		padding: 0.1em 0.35em;
		margin-inline: 1px;
		border-radius: 9999px;
		background: color-mix(in oklch, var(--color-primary) 12%, transparent);
		color: var(--color-primary);
		text-decoration: none;
		touch-action: manipulation;
	}
	.research-prose :global(a[href^='#hq-ref-']:active) {
		background: color-mix(in oklch, var(--color-primary) 26%, transparent);
	}
	@media (pointer: coarse) {
		.research-prose :global(a[href^='#hq-ref-']) {
			margin-inline: 0.15em;
		}
		.research-prose :global(a[href^='#hq-ref-']::before) {
			content: '';
			position: absolute;
			top: 50%;
			left: 50%;
			inline-size: max(100%, 2.75rem);
			block-size: max(100%, 2.75rem);
			translate: -50% -50%;
		}
	}
	@media (hover: hover) and (pointer: fine) {
		.research-prose :global(a[href^='#hq-ref-']:hover) {
			background: color-mix(in oklch, var(--color-primary) 22%, transparent);
		}
	}
</style>
