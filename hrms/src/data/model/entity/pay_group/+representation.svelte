<script lang="ts">
	/**
	 * A pay group: its name, the day it is true as of and its schedule, which the record's one Save stores as the model
	 * holds it.
	 */
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import {
		Editor,
		Field,
		FieldControl,
		Form,
		RecordShell,
		type FieldEditor,
		type Fields,
		type FieldView,
		type Kind
	} from '@norbital-ai/ui';
	import { Grid, Stack } from '@norbital-ai/ui/layout';
	import { jsonObject } from '../../../../service/foundation/+service.js';
	import { paidPeriods, undatedChanges } from '../../../../lib/ui/payroll/paid_period.svelte.js';
	import { scheduleSummary } from '../../../../lib/ui/payroll/schedule_summary.js';

	let { view, ctx }: { view: ModelRecordView<'pay_group'>; ctx: ModelPageContext<'pay_group'> } =
		$props();
	const record = $derived(view.mode === 'create' ? null : view.record);
	const paid = paidPeriods(ctx);
	const fixedEntity = $derived(
		record?.entity_id ??
			(view.mode === 'create' && typeof view.values.entity_id === 'string'
				? view.values.entity_id
				: null)
	);
	/** A schedule's fields, in the order they are read. */
	const FIELDS = [
		'frequency',
		'pay_days',
		'pay_cutoff_day',
		'business_day',
		'non_working_weekdays'
	] as const;
	/** The fields of a schedule, as the model declares them. */
	const fieldsOf = (kind: Kind): Fields => {
		const shape = kind.kind === 'json' ? kind.shape : undefined;
		return shape?.kind === 'object' ? shape.fields : {};
	};
</script>

{#snippet schedule(field: FieldEditor)}
	{@const fields = fieldsOf(field.kind)}
	{@const held = jsonObject(field.value ?? {})}
	<Grid minimum="compact">
		{#each FIELDS as name (name)}
			{@const kind = fields[name]}
			{#if kind !== undefined}
				<FieldControl
					id="{field.id}-{name}"
					label={ctx.t(`models.pay_group.fields.payment_schedule.${name}`)}
				>
					<Editor
						{ctx}
						id="{field.id}-{name}"
						name="payment_schedule.{name}"
						{kind}
						value={held[name] ?? null}
						disabled={field.disabled}
						on_change={(next) => field.on_change({ ...held, [name]: next })}
					/>
				</FieldControl>
			{/if}
		{/each}
	</Grid>
{/snippet}

{#snippet summary(field: FieldView)}{scheduleSummary(ctx, field.value)}{/snippet}

<RecordShell
	{ctx}
	of="pay_group"
	mode={view.mode}
	{...record === null ? { values: view.mode === 'create' ? view.values : {} } : { id: record.id }}
>
	<Form
		{ctx}
		of="pay_group"
		mode={view.mode === 'create' ? 'create' : 'update'}
		{...record === null
			? { values: view.mode === 'create' ? view.values : {} }
			: {
					id: record.id,
					record,
					confirm: (edited) =>
						paid.question(undatedChanges(edited, ['payment_schedule'], [record.entity_id]))
				}}
	>
		{#snippet children()}
			<Stack gap="md">
				<Grid minimum="compact">
					{#if record === null && fixedEntity === null}<Field {ctx} name="entity_id" />{/if}
					<Field {ctx} name="name" />
					<Field {ctx} name="true_as_of" />
				</Grid>
				<Field {ctx} name="payment_schedule" editor={schedule} view={summary} />
			</Stack>
		{/snippet}
	</Form>
</RecordShell>
