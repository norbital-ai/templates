<script lang="ts">
	/** One member of a person's family, true from its first day: edited where it stands, ended, or deleted. */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		create_values,
		Form,
		RecordShell,
		value_object,
		type FormProps,
		type InsertOf,
		type RecordView
	} from '@norbital-ai/ui';
	import { paidPeriods } from '../../../../lib/ui/payroll/paid_period.svelte.js';
	import { ALWAYS } from '../../../../lib/dated.js';
	import { memberFrom } from '../service/person.js';
	import DeleteButton from '../../../../lib/ui/person/delete_button.svelte';

	let { view, ctx }: { view: RecordView<'dependant'>; ctx: PageContext } = $props();
	const record = $derived(view.mode === 'create' ? null : view.record);
	const given = create_values<InsertOf<'dependant'>>();
	const paid = paidPeriods(ctx);
	const today = ctx.clock('day').today;
	const day = (value: unknown) => (typeof value === 'string' ? value : null);
	/** The first day of the row as drafted, or the one it gets when none is entered. */
	const first = (row: Parameters<NonNullable<FormProps['confirm']>>[0]['values']) =>
		(value_object(row['effective_range']) ? day(row['effective_range']['from']) : null) ??
		memberFrom(
			{
				relation: row['relation'],
				born_on: day(row['born_on']),
				expected_on: day(row['expected_on'])
			},
			ALWAYS,
			today
		);
</script>

{#snippet actions()}{#if record !== null}<DeleteButton
			{ctx}
			label={ctx.t('person.delete_dependant')}
			title={ctx.t('person.delete_dependant_title')}
			body={ctx.t('person.delete_dependant_body')}
			act={() =>
				ctx.act({ 'dependant.delete': [{ target: { id: record.id, revision: record.revision } }] })}
		/>{/if}{/snippet}

<RecordShell
	{ctx}
	of="dependant"
	mode={view.mode}
	footer_actions={actions}
	{...record === null ? { values: given } : { id: record.id }}
>
	<Form
		{ctx}
		of="dependant"
		mode={view.mode === 'create' ? 'create' : 'update'}
		confirm={({ values, before }) =>
			paid.question(
				(record === null ? [values] : [values, before]).map((row) => ({
					day: first(row),
					onwards: true
				}))
			)}
		{...record === null
			? {
					values: given,
					fields: [
						...(given.employee_id === undefined ? (['employee_id'] as const) : []),
						'name',
						'relation',
						'effective_range',
						'born_on',
						'expected_on',
						'has_income',
						'disabled'
					]
				}
			: { id: record.id, record }}
	/>
</RecordShell>
