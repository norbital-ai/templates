<script lang="ts">
	/**
	 * A Google Doc in Google's own editor, loaded lazily with a centered spinner until ready.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Spinner } from '@norbital-ai/ui';
	import { Bound, Imposter } from '@norbital-ai/ui/layout';

	let { ctx, editor, name }: { ctx: PageContext; editor: string; name: string } = $props();
	let loaded = $state<string | null>(null);
</script>

<Bound size="fill" class="relative">
	{#if loaded !== editor}
		<Imposter placement="center">
			<Spinner class="size-5" />
		</Imposter>
	{/if}
	<iframe
		src={editor}
		loading="lazy"
		title={ctx.t('google_doc.frame', { name })}
		onload={() => (loaded = editor)}
		class={['relative block size-full border-0', loaded !== editor && 'opacity-0']}
	></iframe>
</Bound>
