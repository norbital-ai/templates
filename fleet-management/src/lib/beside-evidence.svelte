<script lang="ts">
	import type { FileRef } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, Image, PdfPreview } from '@norbital-ai/ui';
	import { Frame, Split, Stack } from '@norbital-ai/ui/layout';
	import type { Snippet } from 'svelte';

	let {
		ctx,
		files,
		labels,
		children
	}: {
		ctx: PageContext;
		files: readonly FileRef[];
		labels: readonly [string, string];
		children: Snippet;
	} = $props();
</script>

{#snippet evidence()}
	<Stack gap="sm">
		{#each files as file (file.id)}
			{@const url = ctx.file_url(file)}
			{#if file.mime.startsWith('image/')}
				<Stack gap="xs">
					<a
						href={url}
						target="_blank"
						rel="noopener"
						class="block rounded-control transition-transform active:scale-[0.99]"
					>
						<Frame ratio="landscape" class="rounded-control bg-muted/40">
							<Image
								src={ctx.file_url(file, { preview: 1024 })}
								alt={file.name}
								class="size-full"
								image_class="size-full object-contain"
							/>
						</Frame>
					</a>
					<p class="truncate text-meta">{file.name}</p>
				</Stack>
			{:else if file.mime === 'application/pdf'}
				<PdfPreview {url} title={file.name} filename={file.name} height="min(36rem, 65dvh)" />
			{:else}
				<Button variant="outline" href={url} target="_blank" rel="noopener">{file.name}</Button>
			{/if}
		{/each}
	</Stack>
{/snippet}

{#if files.length > 0}
	<Split
		collapse="switch"
		collapse_at="compact"
		start={children}
		end={evidence}
		switch_labels={labels}
	/>
{:else}
	{@render children()}
{/if}
