<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { Id } from '@norbital-ai/fuselage';
	import { Form, RecordShell } from '@norbital-ai/ui';
	import LeaveEntryDays from './leave_entry_days.svelte';
	type LeaveEntryFormProps = {
		ctx: PageContext<
			| 'requester'
			| 'manager'
			| 'entity_hr_controller'
			| 'hr_controller'
			| 'hr_manager'
			| '$approval'
		>;
		employmentId?: Id<'employment'> | null;
		person?: boolean;
	} & (
		| { mode?: 'create'; entry?: never; locked?: never }
		| { mode: 'edit'; entry: Id<'leave_catalog_entry'>; locked?: boolean }
	);
	let {
		ctx,
		employmentId = null,
		entry,
		person = false,
		locked = false
	}: LeaveEntryFormProps = $props();
	const entryId = $derived(entry ?? null);
</script>

<RecordShell
	{ctx}
	of="leave_catalog_entry"
	mode={entryId === null ? 'create' : 'view'}
	{...entryId === null ? {} : { id: entryId }}
>
	<Form
		{ctx}
		of="leave_catalog_entry"
		mode={entryId === null ? 'create' : 'update'}
		{...entryId === null
			? {
					values: employmentId == null ? {} : { employment_id: employmentId }
				}
			: { id: entryId }}
		readonly={locked}
	>
		{#snippet children()}
			<LeaveEntryDays {ctx} {employmentId} entry={entryId} {person} {locked} />
		{/snippet}
	</Form>
</RecordShell>
