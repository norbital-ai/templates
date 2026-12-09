<script lang="ts">
	import type { FileRef } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, Image, PdfPreview } from '@norbital-ai/ui';
	import { Split, Stack } from '@norbital-ai/ui/layout';
	import type { Snippet } from 'svelte';

	/** A record's fields beside the photos and papers they were read from; alone while it has none. */
	let {
		ctx,
		files,
		labels,
		children
	}: {
		ctx: PageContext;
		files: readonly FileRef[];
		/** What the fields and the papers are called, where only one of them fits. */
		labels: readonly [string, string];
		children: Snippet;
	} = $props();
</script>

{#snippet evidence()}
	<Stack gap="sm">
		{#each files as file (file.id)}
			{@const url = ctx.file_url(file)}
			{#if file.mime.startsWith('image/')}
				<a href={url} target="_blank" rel="noopener" title={file.name}>
					<Image
						src={ctx.file_url(file, { preview: 1024 })}
						alt={file.name}
						class="w-full rounded-control"
						image_class="w-full object-contain"
					/>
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
