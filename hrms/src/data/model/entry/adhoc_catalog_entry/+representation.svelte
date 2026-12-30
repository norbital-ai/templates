<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import CatalogEntryShell from '../../../../lib/ui/person/catalog_entry_shell.svelte';

	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'adhoc_catalog_entry'>;
		ctx: ModelPageContext<'adhoc_catalog_entry'>;
	} = $props();
</script>

<CatalogEntryShell
	{ctx}
	{view}
	gridFields={['quantity', 'unit', 'incurred_on']}
	bodyFields={['description', 'evidence_file']}
/>
