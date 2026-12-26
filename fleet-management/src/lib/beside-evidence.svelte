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
				<a href={url} target="_blank" rel="noopener" title={file.name} class="block">
					<Frame ratio="landscape" class="rounded-control bg-muted/40">
						<Image
							src={ctx.file_url(file, { preview: 1024 })}
							alt={file.name}
							class="size-full"
							image_class="size-full object-contain"
						/>
					</Frame>
				</a>
			{:else if file.mime === 'application/pdf'}
				<PdfPreview {url} title={file.name} filename={file.name} />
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
