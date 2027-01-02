<script lang="ts">
	/**
	 * A Google Doc in Google's own editor, loaded lazily with a centered spinner until ready.
	 * On narrow or coarse-pointer screens, shows an Open in Google Docs action card (with an
	 * opt-in inline preview toggle) instead of auto-mounting an iframe scroll-trap.
	 */
	import { MediaQuery } from 'svelte/reactivity';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, Icon, Spinner, Surface } from '@norbital-ai/ui';
	import { Bound, Cluster, Imposter, Inline, Stack } from '@norbital-ai/ui/layout';

	let { ctx, editor, name }: { ctx: PageContext; editor: string; name: string } = $props();
	const t = ctx.t;
	const compactOrTouch = new MediaQuery('(max-width: 47.999rem), (pointer: coarse)');
	let loaded = $state<string | null>(null);
	let inlineOpen = $state<string | null>(null);
	const showFrame = $derived(!compactOrTouch.current || inlineOpen === editor);
</script>

{#if showFrame}
	<Bound size="viewport" class="relative">
		<Imposter placement="fill">
			<Bound size="fill" class="relative">
				{#if loaded !== editor}
					<Imposter placement="center">
						<Spinner class="size-5" />
					</Imposter>
				{/if}
				<iframe
					src={editor}
					loading="lazy"
					title={t('google_doc.frame', { name })}
					onload={() => (loaded = editor)}
					class={['relative block size-full border-0', loaded !== editor && 'opacity-0']}
				></iframe>
			</Bound>
		</Imposter>
	</Bound>
{:else}
	<Surface tone="subtle" padding="md" radius="control">
		<Stack gap="sm">
			<Inline align="center" gap="sm" class="min-w-0">
				<Icon name="lucide:file-pen-line" class="size-4 shrink-0 text-muted-foreground" />
				<span class="min-w-0 truncate text-sm font-medium">{name}</span>
			</Inline>
			<Cluster gap="sm" align="center">
				<Button variant="outline" href={editor} target="_blank" rel="noopener">
					<Icon name="lucide:external-link" class="size-3.5" />
					<span>{t('google_doc.open')}</span>
				</Button>
				<Button variant="ghost" onclick={() => (inlineOpen = editor)}>
					<Icon name="lucide:eye" class="size-3.5" />
					<span>{t('google_doc.preview_inline')}</span>
				</Button>
			</Cluster>
		</Stack>
	</Surface>
{/if}
