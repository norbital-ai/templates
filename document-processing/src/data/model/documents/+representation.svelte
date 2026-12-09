<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { RecordView } from '@norbital-ai/ui';
	import DocumentCreate from './document-create.svelte';
	import DocumentWorkbench from './document-workbench.svelte';

	let { view, ctx }: { view: RecordView<'documents'>; ctx: PageContext } = $props();
</script>

{#if view.mode === 'create'}
	<DocumentCreate {ctx} />
{:else}
	<DocumentWorkbench {ctx} {view} />
{/if}
