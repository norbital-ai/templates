<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { create_values, Field, Form, RecordShell, type InsertOf } from '@norbital-ai/ui';
	import { Grid, Stack } from '@norbital-ai/ui/layout';
	import CatalogEntryShell from '../../../../lib/ui/person/catalog_entry_shell.svelte';

	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'claim_catalog_entry'>;
		ctx: ModelPageContext<'claim_catalog_entry'>;
	} = $props();

	const mode = $derived(
		ctx.match({
			hr: ['admin', 'manager', 'entity_hr_controller', 'hr_controller', 'hr_manager', '$approval'],
			requester: ['requester']
		})
	);
	const given = create_values<InsertOf<'claim_catalog_entry'>>();
</script>

{#if mode.kind === 'hr'}
	<CatalogEntryShell
		ctx={mode.ctx}
		view={view.for(mode.ctx)}
		gridFields={['quantity', 'incurred_on']}
		bodyFields={['evidence_file']}
	/>
{:else}
	{@const reqView = view.for(mode.ctx)}
	{@const record = reqView.mode === 'create' ? null : reqView.record}
	<RecordShell
		ctx={mode.ctx}
		of="claim_catalog_entry"
		mode={reqView.mode}
		{...record === null ? { values: given } : { id: record.id }}
	>
		<Form
			ctx={mode.ctx}
			of="claim_catalog_entry"
			mode={reqView.mode}
			size="content"
			{...record === null ? { values: given } : { id: record.id, record }}
		>
			{#snippet children()}
				<Stack gap="md">
					<Grid minimum="compact">
						{#if record === null}<Field ctx={mode.ctx} name="employment_id" />{/if}
						<Field ctx={mode.ctx} name="catalog_code" />
						<Field ctx={mode.ctx} name="quantity" />
						<Field ctx={mode.ctx} name="incurred_on" />
					</Grid>
					<Field ctx={mode.ctx} name="evidence_file" />
				</Stack>
			{/snippet}
		</Form>
	</RecordShell>
{/if}
