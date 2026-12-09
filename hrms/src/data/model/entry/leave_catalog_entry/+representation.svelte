<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { RecordView } from '@norbital-ai/ui';
	import LeaveEntryForm from '../../../../lib/ui/person/leave_entry_form.svelte';
	import { isHr } from '../../../../lib/ui/scopes/hr_viewer.js';
	let { view, ctx }: { view: RecordView<'leave_catalog_entry'>; ctx: PageContext } = $props();
	const record = $derived(view.mode === 'create' ? null : view.record);
	const hr = $derived(isHr(ctx));
</script>

{#if record !== null}
	<LeaveEntryForm
		{ctx}
		mode="edit"
		entityId={record.entity_id}
		employmentId={record.employment_id}
		catalogCode={record.catalog_code}
		entry={record.id}
		person={hr}
		locked={!hr}
	/>
{:else if view.mode === 'create'}
	<LeaveEntryForm
		{ctx}
		mode="create"
		person={hr}
		entityId={view.values.entity_id ?? null}
		employmentId={view.values.employment_id ?? null}
		catalogCode={view.values.catalog_code ?? null}
	/>
{/if}
