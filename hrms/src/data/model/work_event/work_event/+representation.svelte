<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { create_values, Field, Form, RecordShell, type InsertOf } from '@norbital-ai/ui';
	import { Grid, Stack } from '@norbital-ai/ui/layout';
	import CatalogField from '../../../../lib/ui/settings/catalog_field.svelte';
	import ScopedPersonField from '../../../../lib/ui/person/scoped_person_field.svelte';
	let { view, ctx }: { view: ModelRecordView<'work_event'>; ctx: ModelPageContext<'work_event'> } =
		$props();
	const record = $derived(view.mode === 'create' ? null : view.record);
	const given = create_values<InsertOf<'work_event'>>();
	const fixedEntity = $derived(record?.entity_id ?? given.entity_id ?? null);
</script>

<RecordShell
	{ctx}
	of="work_event"
	mode={view.mode}
	{...record === null ? { values: given } : { id: record.id }}
>
	<Form
		{ctx}
		of="work_event"
		mode={view.mode}
		size="content"
		{...record === null ? { values: given } : { id: record.id, record }}
	>
		{#snippet children()}
			<Stack gap="md">
				<Grid minimum="compact">
					{#if record === null && fixedEntity === null}<Field {ctx} name="entity_id" />{/if}
					<CatalogField {ctx} of="work_event_catalog" dated="from" />
					<ScopedPersonField {ctx} entityId={fixedEntity} />
					{#each ['from', 'to', 'location'] as name (name)}<Field {ctx} {name} />{/each}
				</Grid>
				{#each ['description', 'evidence_file'] as name (name)}<Field {ctx} {name} />{/each}
			</Stack>
		{/snippet}
	</Form>
</RecordShell>
