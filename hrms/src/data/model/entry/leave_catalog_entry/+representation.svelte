<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { RecordView } from '@norbital-ai/ui';
	import LeaveEntryForm from '../../../../lib/ui/person/leave_entry_form.svelte';
	import { isHr } from '../../../../service/hr_access/+service.js';
	let { view, ctx }: { view: RecordView<'leave_catalog_entry'>; ctx: PageContext } = $props();
	const record = $derived(view.mode === 'create' ? null : view.record);
	const hr = $derived(isHr(ctx));
</script>

{#if record !== null}
	<LeaveEntryForm
		{ctx}
		mode="edit"
		employmentId={record.employment_id}
		entry={record.id}
		person={hr}
		locked={!hr}
	/>
{:else}
	<LeaveEntryForm {ctx} mode="create" person={hr} />
{/if}
