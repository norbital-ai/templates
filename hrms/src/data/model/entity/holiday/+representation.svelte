<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { Field, Form, RecordShell } from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';
	import { paidPeriods } from '../../../../lib/ui/payroll/paid_period.svelte.js';
	import ScopedPersonField from '../../../../lib/ui/person/scoped_person_field.svelte';

	let { view, ctx }: { view: ModelRecordView<'holiday'>; ctx: ModelPageContext<'holiday'> } =
		$props();

	const mode = $derived(
		ctx.match({
			hr: ['admin', 'manager', 'entity_hr_controller', 'hr_controller', 'hr_manager', '$approval'],
			schedule: ['supervisor', 'team_leader']
		})
	);
	const paid = paidPeriods({ t: ctx.t, query: () => (mode.kind === 'hr' ? mode.ctx.query : null) });
</script>

{#if mode.kind === 'hr'}
	{@const hrView = view.for(mode.ctx)}
	{@const hrCtx = mode.ctx}
	{@const record = hrView.mode === 'create' ? null : hrView.record}
	{@const fixedEntity =
		record?.entity_id ??
		(hrView.mode === 'create' && typeof hrView.values.entity_id === 'string'
			? hrView.values.entity_id
			: null)}
	<RecordShell
		ctx={hrCtx}
		of="holiday"
		mode={hrView.mode}
		{...record === null
			? { values: hrView.mode === 'create' ? hrView.values : {} }
			: { id: record.id }}
	>
		<Form
			ctx={hrCtx}
			of="holiday"
			mode={hrView.mode === 'create' ? 'create' : 'update'}
			size="content"
			{...record === null
				? { values: hrView.mode === 'create' ? hrView.values : {} }
				: { id: record.id, record }}
			confirm={paid.confirm(['date'], (row) => row['entity_id'])}
		>
			{#snippet children()}
				<Grid minimum="compact">
					{#if record === null && fixedEntity === null}<Field ctx={hrCtx} name="entity_id" />{/if}
					{#each ['date', 'name', 'kind', 'replaces', 'given_to'] as name (name)}<Field
							ctx={hrCtx}
							{name}
						/>{/each}
					<ScopedPersonField ctx={hrCtx} name="employee_id" entityId={fixedEntity} />
				</Grid>
			{/snippet}
		</Form>
	</RecordShell>
{:else}
	{@const schedView = view.for(mode.ctx)}
	{#if schedView.mode !== 'create'}
		<RecordShell ctx={mode.ctx} of="holiday" mode="view" id={schedView.record.id}>
			<Form
				ctx={mode.ctx}
				of="holiday"
				mode="view"
				id={schedView.record.id}
				record={schedView.record}
				readonly
			>
				{#snippet children()}
					<Grid minimum="compact">
						{#each ['date', 'name', 'kind', 'replaces'] as name (name)}<Field
								ctx={mode.ctx}
								{name}
							/>{/each}
					</Grid>
				{/snippet}
			</Form>
		</RecordShell>
	{/if}
{/if}
