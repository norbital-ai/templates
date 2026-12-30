<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import DocumentCreate from './document-create.svelte';
	import DocumentWorkbench from './document-workbench.svelte';

	let { view, ctx }: { view: ModelRecordView<'documents'>; ctx: ModelPageContext<'documents'> } =
		$props();
	const createCtx = $derived(ctx.for('document_processing', 'document_review'));
</script>

{#if view.mode === 'create'}
	{#if createCtx !== null}
		<DocumentCreate ctx={createCtx} />
	{/if}
{:else}
	<DocumentWorkbench {ctx} {view} />
{/if}
