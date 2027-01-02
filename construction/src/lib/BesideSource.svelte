<!-- @component What was read from a record's files, beside the files themselves; on a phone, one or the other. -->
<script lang="ts">
	import type { FileRef } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Combobox, Image, PdfPreview } from '@norbital-ai/ui';
	import { Cover, Scroll, Split } from '@norbital-ai/ui/layout';
	import type { Snippet } from 'svelte';

	let {
		ctx,
		files,
		label,
		children
	}: {
		ctx: PageContext;
		files: readonly FileRef[];
		/** What the read side holds, where the two sides switch. */
		label: string;
		/** A form that fills its place. */
		children: Snippet;
	} = $props();

	const sources = $derived(
		files.filter(({ mime }) => mime === 'application/pdf' || mime.startsWith('image/'))
	);
	let picked = $state<string | null>(null);
	const source = $derived(sources.find(({ id }) => id === picked) ?? sources[0]);
</script>

{#snippet choice()}
	{#if source}
		<Combobox
			aria-label={ctx.t('section.source')}
			options={sources.map(({ id, name }) => ({ value: id, label: name }))}
			value={source.id}
			searchable={sources.length > 8}
			on_change={(id) => {
				if (id !== null) picked = id;
			}}
		/>
	{/if}
{/snippet}

{#if source}
	<Split
		ratio="half"
		collapse="switch"
		collapse_at="compact"
		size="fill"
		switch_labels={[ctx.t('section.source'), label]}
		end={children}
	>
		{#snippet start()}
			<Cover size="fill" gap="sm" {...sources.length > 1 ? { top: choice } : {}}>
				{#if source.mime === 'application/pdf'}
					<PdfPreview
						url={ctx.file_url(source)}
						title={source.name}
						filename={source.name}
						height="100%"
					/>
				{:else}
					<Scroll name={source.name} size="fill">
						<Image
							src={ctx.file_url(source)}
							alt={source.name}
							image_class="h-auto w-full object-contain"
						/>
					</Scroll>
				{/if}
			</Cover>
		{/snippet}
	</Split>
{:else}
	{@render children()}
{/if}
