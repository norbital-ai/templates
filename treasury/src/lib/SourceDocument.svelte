<script lang="ts">
	/**
	 * What a document says beside the document itself: on one side its file, or the words pasted in its place; on the
	 * other how its reading stands, what the caller shows of it, and where each value is printed. Choosing a value
	 * turns the document to its page.
	 */
	import type { FileRef } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Popover,
		Button,
		Icon,
		Image,
		PdfPreview,
		SegmentedControl,
		Spinner,
		Table,
		label,
		use_act
	} from '@norbital-ai/ui';
	import { Inline, Cover, Scroll, Split, Stack } from '@norbital-ai/ui/layout';
	import type { Snippet } from 'svelte';
	import type { Printed } from './documents.js';
	import { readAgain, type ReadDocument } from './reading.js';

	type Source = {
		readonly id: string;
		readonly name: string;
		/** The stored file, or the words themselves. */
		readonly body: FileRef | string;
		readonly printed: readonly Printed[] | null;
	};
	let {
		ctx,
		model,
		title,
		sources,
		reading,
		again,
		children
	}: {
		ctx: PageContext;
		/** The model whose field labels name the values read. */
		model: string;
		/** What the other side shows, in words. */
		title: string;
		sources: readonly Source[];
		/** Its `read_status`, when it has one to read. Why a reading failed is its run's to keep, for an administrator. */
		reading: string | null;
		/** What to read again after a failure, when the viewer may. */
		again: ReadDocument | null;
		children: Snippet;
	} = $props();
	const t = ctx.t;
	const act = use_act(ctx);
	let at = $state<{ readonly source: string; readonly page: number | null } | null>(null);
	const shown = $derived(sources.find((one) => one.id === at?.source) ?? sources[0]);
	const page = $derived(at?.page ?? null);
	const printed = $derived(
		(shown?.printed ?? []).map((one, index) => ({
			id: String(index),
			value: label(ctx, model, one.field),
			text: one.text,
			page: one.page ?? null
		}))
	);
</script>

{#snippet pick()}
	<SegmentedControl
		label={t('app.sections.evidence')}
		options={sources.map((one) => ({ value: one.id, label: one.name }))}
		value={shown?.id}
		on_change={(source) => (at = { source, page: null })}
	/>
{/snippet}

{#snippet read()}
	<Scroll name={title} size="fill">
		<Stack gap="md">
			<Inline gap="sm" align="center" class="h-8 pointer-coarse:h-11" role="status">
				{#if reading === 'uploaded'}
					<Spinner class="size-3.5 shrink-0" />
					<span class="truncate text-sm">{t('app.reading.started')}</span>
				{:else if reading === 'failed'}
					<Popover.Root>
						<Popover.Trigger class="flex min-w-0 items-center gap-1 text-sm text-destructive">
							<Icon name="lucide:triangle-alert" class="size-4 shrink-0" />
							<span class="truncate">{t('app.reading.failed')}</span>
						</Popover.Trigger>
						<Popover.Content max_width={320} class="text-sm">
							{t('app.reading.failed')}
						</Popover.Content>
					</Popover.Root>
					{#if again}
						{@const document = again}
						<Button
							variant="outline"
							class="shrink-0"
							disabled={act.pending}
							onclick={() => readAgain(ctx, act, document)}
						>
							<Icon name="lucide:refresh-cw" class="size-4" />
							{t('app.reading.again')}
						</Button>
					{/if}
				{:else}
					<span class="truncate text-label">{title}</span>
				{/if}
			</Inline>
			{@render children()}
			{#if shown !== undefined && printed.length > 0}
				{@const source = shown.id}
				<Stack gap="sm">
					<h3 class="text-label">{t('app.reading.printed')}</h3>
					<Table
						{ctx}
						of={printed}
						controlled
						embedded
						columns={[
							{ field: 'value', label: t('app.reading.value') },
							{ field: 'text', label: t('app.reading.words') },
							{ field: 'page', label: t('app.reading.page'), kind: { kind: 'int' } }
						]}
						on_open={(row) => (at = { source, page: row.page })}
					/>
				</Stack>
			{/if}
		</Stack>
	</Scroll>
{/snippet}

{#if shown === undefined}
	{@render read()}
{:else}
	{@const body = shown.body}
	<Split
		ratio="half"
		collapse="switch"
		collapse_at="compact"
		size="fill"
		gap="md"
		switch_labels={[t('app.reading.document'), title]}
		end={read}
	>
		{#snippet start()}
			<Cover size="fill" gap="sm" {...sources.length > 1 ? { top: pick } : {}}>
				{#if typeof body === 'string'}
					<Scroll name={t('app.reading.document')} size="fill">
						<p class="whitespace-pre-wrap text-sm">{body}</p>
					</Scroll>
				{:else if body.mime.startsWith('image/')}
					<Scroll name={t('app.reading.document')} size="fill">
						<Image
							src={ctx.file_url(body)}
							alt={body.name}
							class="w-full rounded-md border border-border bg-card"
							image_class="h-auto w-full object-contain"
						/>
					</Scroll>
				{:else}
					{#key page}
						<PdfPreview
							url={`${ctx.file_url(body)}${page === null ? '' : `#page=${page}`}`}
							title={shown.name}
							filename={body.name}
							height="100%"
						/>
					{/key}
				{/if}
			</Cover>
		{/snippet}
	</Split>
{/if}
