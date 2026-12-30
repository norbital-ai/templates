<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { Form, RecordShell, Table } from '@norbital-ai/ui';
	let {
		view,
		ctx
	}: { view: ModelRecordView<'statutory_finding'>; ctx: ModelPageContext<'statutory_finding'> } =
		$props();
	const record = $derived(view.mode === 'create' ? null : view.record);
</script>

<RecordShell
	{ctx}
	of="statutory_finding"
	mode={view.mode}
	{...record === null ? { values: view.mode === 'create' ? view.values : {} } : { id: record.id }}
>
	<Form
		{ctx}
		of="statutory_finding"
		mode={view.mode === 'create' ? 'create' : 'update'}
		{...record === null
			? { values: view.mode === 'create' ? view.values : {} }
			: { id: record.id, record }}
		fields={record === null
			? [
					'jurisdiction_code',
					'title',
					'instrument_key',
					'missing',
					'check_by',
					'fit',
					'families',
					'summary',
					'announced_on',
					'source_urls',
					'source_quote',
					'notes'
				]
			: [
					'status',
					'missing',
					'check_by',
					'title',
					'fit',
					'families',
					'summary',
					'announced_on',
					'source_urls',
					'source_quote',
					'research_run_id',
					'notes'
				]}
	/>
	{#if record !== null}<Table
			{ctx}
			of="jurisdiction_change"
			key="finding_changes"
			where={{ finding_id: { eq: record.id } }}
			columns={['effective_from', 'law']}
		/>{/if}
</RecordShell>
