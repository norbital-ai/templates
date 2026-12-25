<script lang="ts">
	/**
	 * A Google Doc in Google's own editor, so it is read and changed without leaving the record. It loads when it is
	 * first seen. Google refuses its sign-in page inside a frame, and some browsers block its cookies there: whoever
	 * shows this offers the document's own page beside it.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Spinner } from '@norbital-ai/ui';

	let { ctx, editor, name }: { ctx: PageContext; editor: string; name: string } = $props();
	/** The document whose editor has loaded: Google takes several seconds, and the frame is empty until then. */
	let loaded = $state<string | null>(null);
</script>

<div class="relative size-full">
	{#if loaded !== editor}
		<div class="absolute inset-0 grid place-items-center"><Spinner class="size-5" /></div>
	{/if}
	<iframe
		src={editor}
		loading="lazy"
		title={ctx.t('google_doc.frame', { name })}
		onload={() => (loaded = editor)}
		class={['relative block size-full border-0', loaded !== editor && 'opacity-0']}
	></iframe>
</div>
