<script lang="ts">
	/**
	 * A statutory row's references. Read on its own, an expandable list: each instrument's title and locator, opened to
	 * the quoted wording, the day it took effect and a link to the official text. In a table cell, compact chips with
	 * the same details in a tap-friendly popover. Edited as a table of the field's list of objects.
	 */
	import type { CustomFieldView } from '@norbital-ai/fuselage';
	import { Badge, Button, Editor, Icon, Popover, format, type UiContext } from '@norbital-ai/ui';
	import { Bound, Cluster, Inline, Scroll, Stack } from '@norbital-ai/ui/layout';
	import { REFERENCES_SHAPE } from './references.js';

	let { view, ctx }: { view: CustomFieldView<'references'>; ctx: UiContext } = $props();
	/** Outside a page (no view client) a text is named by its message key. */
	const t = (key: string, vars?: Readonly<Record<string, string>>) =>
		ctx.ui.fuselage?.t(key, vars) ?? key;

	type Reference = NonNullable<CustomFieldView<'references'>['value']>[number];
	const rows = $derived(view.value ?? []);
	const DENSE_LIMIT = 2;
	const denseShown = $derived(rows.slice(0, DENSE_LIMIT));
	const denseOverflow = $derived(Math.max(0, rows.length - DENSE_LIMIT));
	const FIELDS = REFERENCES_SHAPE.fields;
	// the quote is a passage: a textarea cell
	const EDIT_KIND = {
		kind: 'object',
		many: true,
		fields: {
			title: { ...FIELDS.title, label: t('references.title') },
			locator: { ...FIELDS.locator, label: t('references.locator') },
			url: { ...FIELDS.url, label: t('references.url') },
			quote: { ...FIELDS.quote, max: 100_000, label: t('references.quote') },
			effective_from: { ...FIELDS.effective_from, label: t('references.effective_from') }
		}
	} as const;
</script>

{#snippet details(reference: Reference)}
	{#if reference.quote}<q class="italic">{reference.quote}</q>{/if}
	{#if reference.effective_from}
		<span>
			{t('component.references_effective_from', {
				date: format({ kind: 'date' }, reference.effective_from, {
					locale: ctx.ui.fuselage?.locale ?? 'en'
				})
			})}
		</span>
	{/if}
{/snippet}

{#snippet referenceBody(reference: Reference)}
	<Stack gap="xs">
		<span class="font-medium">{reference.title}</span>
		{#if reference.locator}<span class="text-muted-foreground">{reference.locator}</span>{/if}
		{@render details(reference)}
		{#if reference.url}
			<div>
				<Button variant="outline" href={reference.url} target="_blank" rel="noopener noreferrer">
					<Icon name="lucide:external-link" class="size-3.5" />
					{t('references.open_official_text')}
				</Button>
			</div>
		{/if}
	</Stack>
{/snippet}

{#snippet chip(reference: Reference)}
	<Popover.Root>
		<Popover.Trigger>
			{#snippet child({ props })}
				<button
					{...props}
					type="button"
					class="inline-flex max-w-full min-w-0 cursor-pointer rounded-sm text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
					onclick={(event) => {
						event.stopPropagation();
						const handler = props.onclick as ((e: MouseEvent) => void) | undefined;
						handler?.(event);
					}}
				>
					<Badge variant="outline" class="max-w-full font-medium">
						<Inline as="span" gap="xs" class="min-w-0">
							<span class="truncate">{reference.title}</span>
							{#if reference.locator}
								<span class="shrink-0 text-muted-foreground">{reference.locator}</span>
							{/if}
						</Inline>
					</Badge>
				</button>
			{/snippet}
		</Popover.Trigger>
		<Popover.Content align="start" max_width={384} class="text-xs">
			<Scroll name={t('references.details')} max="compact">
				{@render referenceBody(reference)}
			</Scroll>
		</Popover.Content>
	</Popover.Root>
{/snippet}

{#if view.mode === 'edit'}
	<Editor
		{ctx}
		kind={EDIT_KIND}
		name={view.name}
		{...view.id === undefined ? {} : { id: view.id }}
		value={view.value}
		on_change={view.on_change}
		disabled={view.disabled}
	/>
{:else if rows.length === 0}
	<span class="text-muted-foreground">—</span>
{:else if view.dense}
	<Bound as="span" clip>
		<Inline as="span" gap="xs" class="max-w-full min-w-0">
			{#each denseShown as reference, index (index)}{@render chip(reference)}{/each}
			{#if denseOverflow > 0}
				<Popover.Root>
					<Popover.Trigger>
						{#snippet child({ props })}
							<button
								{...props}
								type="button"
								class="inline-flex shrink-0 cursor-pointer rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
								onclick={(event) => {
									event.stopPropagation();
									const handler = props.onclick as ((e: MouseEvent) => void) | undefined;
									handler?.(event);
								}}
							>
								<Badge variant="default" class="tabular-nums">
									{t('references.more_count', { count: String(denseOverflow) })}
								</Badge>
							</button>
						{/snippet}
					</Popover.Trigger>
					<Popover.Content align="start" max_width={384} class="text-xs">
						<Scroll name={t('references.details')} max="compact">
							<Stack gap="sm" divided>
								{#each rows as reference, index (index)}
									<div class="pt-2 first:pt-0">{@render referenceBody(reference)}</div>
								{/each}
							</Stack>
						</Scroll>
					</Popover.Content>
				</Popover.Root>
			{/if}
		</Inline>
	</Bound>
{:else}
	<Stack as="ul" gap="xs">
		{#each rows as reference, index (index)}
			<li>
				<details class="group">
					<summary class="cursor-pointer list-none select-none [&::-webkit-details-marker]:hidden">
						<!-- closed, one line: a title may be a whole passage, which opening shows in full -->
						<Cluster as="span" gap="xs" align="start">
							<Icon
								name="lucide:chevron-right"
								class="relative top-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
							/>
							<span class="line-clamp-1 min-w-0 flex-1 font-medium group-open:line-clamp-none">
								{reference.title}
							</span>
							{#if reference.locator}
								<span class="text-muted-foreground">{reference.locator}</span>
							{/if}
						</Cluster>
					</summary>
					<Stack gap="xs" class="py-1 pl-5 text-sm">
						{@render details(reference)}
						{#if reference.url}
							<a
								class="break-words underline-offset-2 hover:underline"
								href={reference.url}
								target="_blank"
								rel="noopener noreferrer"
							>
								{t('references.open_official_text')}
							</a>
						{/if}
					</Stack>
				</details>
			</li>
		{/each}
	</Stack>
{/if}
