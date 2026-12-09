<script lang="ts">
	/** One dated change to a law: its date and what it changes. Here it is edited, moved to another date or deleted. */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { RecordShell, type RecordView } from '@norbital-ai/ui';
	import DeleteButton from '../../../../lib/ui/person/delete_button.svelte';

	let { view, ctx }: { view: RecordView<'jurisdiction_change'>; ctx: PageContext } = $props();
	const record = $derived(view.mode === 'create' ? null : view.record);
</script>

{#snippet actions()}{#if record !== null}<DeleteButton
			{ctx}
			label={ctx.t('law_changes.delete')}
			title={ctx.t('law_changes.delete_title')}
			body={ctx.t('law_changes.delete_body')}
			act={() =>
				ctx.act({
					'jurisdiction_change.delete': [{ target: { id: record.id, revision: record.revision } }]
				})}
		/>{/if}{/snippet}

<RecordShell
	{ctx}
	of="jurisdiction_change"
	mode={view.mode}
	footer_actions={actions}
	fields={['jurisdiction_code', 'effective_from', 'law']}
	{...record === null ? { values: view.mode === 'create' ? view.values : {} } : { id: record.id }}
/>
