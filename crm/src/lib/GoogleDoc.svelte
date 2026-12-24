<script lang="ts">
	/**
	 * A record's Google Doc in Google's own editor, so it is read and changed without leaving the record. Google refuses
	 * its sign-in page inside a frame, and some browsers block its cookies there: the link above opens the document itself.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, EmptyState, Icon, Spinner } from '@norbital-ai/ui';
	import { Bound, Cover, Inline } from '@norbital-ai/ui/layout';
	import { editorOf } from './google-doc.js';

	let { ctx, link, name }: { ctx: PageContext; link: string | null; name: string } = $props();
	const t = ctx.t;
	const editor = $derived(link === null ? null : editorOf(link));
	/** The document whose editor has loaded: Google takes several seconds, and the frame is empty until then. */
	let loaded = $state<string | null>(null);
</script>

{#if editor === null}
	<EmptyState
		variant="inset"
		size="fill"
		icon="file"
		title={t('google_doc.none')}
		hint={t('google_doc.none_hint')}
	/>
{:else}
	<Bound size="fill" inset>
		<Cover size="fill" gap="sm">
			{#snippet top()}
				<Inline justify="end">
					<Button variant="outline" href={editor} target="_blank" rel="noopener">
						<Icon name="lucide:external-link" class="size-3.5" />
						{t('google_doc.open')}
					</Button>
				</Inline>
			{/snippet}
			<div class="relative size-full">
				{#if loaded !== editor}
					<div class="absolute inset-0 grid place-items-center"><Spinner class="size-5" /></div>
				{/if}
				<iframe
					src={editor}
					title={t('google_doc.frame', { name })}
					onload={() => (loaded = editor)}
					class={['relative block size-full border-0', loaded !== editor && 'opacity-0']}
				></iframe>
			</div>
		</Cover>
	</Bound>
{/if}
