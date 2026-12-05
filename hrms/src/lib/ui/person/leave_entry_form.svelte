<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { Id } from '@norbital-ai/fuselage';
	import { Field, Form, RecordShell } from '@norbital-ai/ui';
	import LeaveEntryDays from './leave_entry_days.svelte';
	type LeaveEntryFormProps = {
		ctx: PageContext;
		entityId?: Id<'entity'> | null;
		employmentId?: Id<'employment'> | null;
		catalogCode?: string | null;
		person?: boolean;
		onDone?: () => void;
	} & (
		| { mode?: 'create'; entry?: never; locked?: never }
		| { mode: 'edit'; entry: Id<'leave_catalog_entry'>; locked?: boolean }
	);
	let {
		ctx,
		entityId = null,
		employmentId = null,
		entry,
		catalogCode = null,
		person = false,
		locked = false,
		onDone
	}: LeaveEntryFormProps = $props();
	const entryId = $derived(entry ?? null);
</script>

<RecordShell
	{ctx}
	of="leave_catalog_entry"
	mode={entryId === null ? 'create' : 'view'}
	{...entryId === null ? {} : { id: entryId }}
	on_done={(outcome) => {
		if (outcome.kind === 'committed' || outcome.kind === 'pending_approval') onDone?.();
	}}
>
	<Form
		{ctx}
		of="leave_catalog_entry"
		mode={entryId === null ? 'create' : 'update'}
		{...entryId === null
			? {
					values: {
						...(entityId === null ? {} : { entity_id: entityId }),
						...(employmentId == null ? {} : { employment_id: employmentId }),
						...(catalogCode === null ? {} : { catalog_code: catalogCode })
					}
				}
			: { id: entryId }}
		readonly={locked}
	>
		{#snippet children(form)}
			{@const entity = form.id<'entity'>('entity_id')}
			{#if entryId === null && entityId === null}<Field {ctx} name="entity_id" />{/if}
			{#if entity !== null}<LeaveEntryDays
					{ctx}
					entityId={entity}
					{employmentId}
					entry={entryId}
					{catalogCode}
					{person}
					{locked}
				/>{/if}
		{/snippet}
	</Form>
</RecordShell>
