<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { Field, Form, RecordShell } from '@norbital-ai/ui';
	import LeaveEntryForm from '../../../../lib/ui/person/leave_entry_form.svelte';

	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'leave_catalog_entry'>;
		ctx: ModelPageContext<'leave_catalog_entry'>;
	} = $props();

	const mode = $derived(
		ctx.match({
			hr: ['admin', 'manager', 'entity_hr_controller', 'hr_controller', 'hr_manager', '$approval'],
			requester: ['requester'],
			schedule: ['supervisor', 'team_leader']
		})
	);
</script>

{#if mode.kind === 'hr' || mode.kind === 'requester'}
	{@const narrowed = view.for(mode.ctx)}
	{@const hr = mode.kind === 'hr'}
	{#if narrowed.mode !== 'create'}
		<LeaveEntryForm
			ctx={mode.ctx}
			mode="edit"
			employmentId={narrowed.record.employment_id}
			entry={narrowed.record.id}
			person={hr}
			locked={!hr}
		/>
	{:else}
		<LeaveEntryForm ctx={mode.ctx} mode="create" person={hr} />
	{/if}
{:else}
	{@const narrowed = view.for(mode.ctx)}
	{#if narrowed.mode !== 'create'}
		<RecordShell ctx={mode.ctx} of="leave_catalog_entry" mode="view" id={narrowed.record.id}>
			<Form
				ctx={mode.ctx}
				of="leave_catalog_entry"
				mode="view"
				id={narrowed.record.id}
				record={narrowed.record}
				readonly
			>
				{#snippet children()}
					<Field ctx={mode.ctx} name="employment_id" />
					<Field ctx={mode.ctx} name="encashment" />
				{/snippet}
			</Form>
		</RecordShell>
	{/if}
{/if}
