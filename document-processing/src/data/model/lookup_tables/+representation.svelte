<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { RecordShell, Table, open_record, type RecordView } from '@norbital-ai/ui';

	let { view, ctx }: { view: RecordView<'lookup_tables'>; ctx: PageContext } = $props();
	const record = $derived(view.mode === 'create' ? null : view.record);
</script>

{#snippet entries()}
	{#if record !== null}
		<Table
			{ctx}
			of="lookup_entries"
			hidden_where={{ table_id: { eq: record.id } }}
			order_by={{ code: 'asc' }}
			toolbar={{
				title: false,
				context: { table_id: record.id },
				new: () => open_record('lookup_entries', 'new', { values: { table_id: record.id } })
			}}
			columns={['code', 'label', 'attributes']}
		/>
	{/if}
{/snippet}

{#if record === null}
	<RecordShell
		{ctx}
		of="lookup_tables"
		mode="create"
		values={view.mode === 'create' ? view.values : {}}
	/>
{:else}
	<RecordShell
		{ctx}
		of="lookup_tables"
		id={record.id}
		subtitle={['key']}
		fields={['name', 'description']}
		tabs={[
			{
				name: 'entries',
				title: ctx.t('models.lookup_entries.label'),
				icon: 'lucide:list',
				body: entries
			}
		]}
	/>
{/if}
