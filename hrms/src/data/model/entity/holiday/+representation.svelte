<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Field, Form, RecordShell, type RecordView } from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';
	import { paidPeriods } from '../../../../lib/ui/payroll/paid_period.svelte.js';
	import ScopedPersonField from '../../../../lib/ui/person/scoped_person_field.svelte';
	let { view, ctx }: { view: RecordView<'holiday'>; ctx: PageContext } = $props();
	const record = $derived(view.mode === 'create' ? null : view.record);
	const paid = paidPeriods(ctx);
	const fixedEntity = $derived(
		record?.entity_id ??
			(view.mode === 'create' && typeof view.values.entity_id === 'string'
				? view.values.entity_id
				: null)
	);
</script>

<RecordShell
	{ctx}
	of="holiday"
	mode={view.mode}
	{...record === null ? { values: view.mode === 'create' ? view.values : {} } : { id: record.id }}
>
	<Form
		{ctx}
		of="holiday"
		mode={view.mode === 'create' ? 'create' : 'update'}
		size="content"
		{...record === null
			? { values: view.mode === 'create' ? view.values : {} }
			: { id: record.id, record }}
		confirm={paid.confirm(['date'], (row) => row['entity_id'])}
	>
		{#snippet children()}
			<Grid minimum="compact">
				{#if record === null && fixedEntity === null}<Field {ctx} name="entity_id" />{/if}
				{#each ['date', 'name', 'kind', 'replaces', 'given_to'] as name (name)}<Field
						{ctx}
						{name}
					/>{/each}
				<ScopedPersonField {ctx} name="employee_id" entityId={fixedEntity} />
			</Grid>
		{/snippet}
	</Form>
</RecordShell>
