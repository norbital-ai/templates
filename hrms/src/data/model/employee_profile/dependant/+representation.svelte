<script lang="ts">
	/** One member of a person's family, true from its first day: edited where it stands, ended, or deleted. */
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import {
		create_values,
		Form,
		RecordShell,
		value_object,
		type FormProps,
		type InsertOf,
		type RecordAction
	} from '@norbital-ai/ui';
	import { Effect } from 'effect';
	import { paidPeriods } from '../../../../lib/ui/payroll/paid_period.svelte.js';
	import { ALWAYS } from '../../../../service/dated/+service.js';
	import { memberFrom } from '../service/person.js';

	let { view, ctx }: { view: ModelRecordView<'dependant'>; ctx: ModelPageContext<'dependant'> } =
		$props();
	const deleteCtx = $derived(ctx.with({ delete: ['dependant'] }));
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
	const deletion = $derived(view.mode === 'create' ? undefined : view.capabilities?.delete);
	const recordActions = $derived.by<readonly RecordAction[]>(() => {
		if (
			record === null ||
			deleteCtx === null ||
			(deletion?.allowed !== true && deletion?.proposal !== true)
		)
			return [];
		const deleter = deleteCtx;
		const target = { id: record.id, revision: record.revision };
		const label = ctx.t('person.delete_dependant');
		return [
			{
				key: 'delete',
				icon: 'lucide:trash-2',
				label,
				group: 'danger',
				destructive: true,
				confirm: {
					title: ctx.t('person.delete_dependant_title'),
					body: ctx.t('person.delete_dependant_body'),
					confirm_label: label,
					destructive: true
				},
				run: () =>
					deleter.delete.dependant([{ target }]).pipe(
						Effect.tap((outcome) =>
							Effect.sync(() => {
								if (outcome.kind === 'committed') history.back();
							})
						)
					)
			}
		];
	});
</script>

<RecordShell
	{ctx}
	of="dependant"
	mode={view.mode}
	record_actions={recordActions}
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
