<script lang="ts">
	/** One dated change to a law: its date and what it changes. Here it is edited, moved to another date or deleted. */
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { RecordShell, type RecordAction } from '@norbital-ai/ui';
	import { Effect } from 'effect';

	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'jurisdiction_change'>;
		ctx: ModelPageContext<'jurisdiction_change'>;
	} = $props();
	const record = $derived(view.mode === 'create' ? null : view.record);
	const deletion = $derived(view.mode === 'create' ? undefined : view.capabilities?.delete);
	const deleteCtx = $derived(ctx.with({ delete: ['jurisdiction_change'] }));
	const recordActions = $derived.by<readonly RecordAction[]>(() => {
		if (
			record === null ||
			deleteCtx === null ||
			(deletion?.allowed !== true && deletion?.proposal !== true)
		)
			return [];
		const deleter = deleteCtx;
		const target = { id: record.id, revision: record.revision };
		const label = ctx.t('law_changes.delete');
		return [
			{
				key: 'delete',
				icon: 'lucide:trash-2',
				label,
				group: 'danger',
				destructive: true,
				confirm: {
					title: ctx.t('law_changes.delete_title'),
					body: ctx.t('law_changes.delete_body'),
					confirm_label: label,
					destructive: true
				},
				run: () =>
					deleter.delete.jurisdiction_change([{ target }]).pipe(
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
	of="jurisdiction_change"
	mode={view.mode}
	record_actions={recordActions}
	fields={['jurisdiction_code', 'effective_from', 'law']}
	{...record === null ? { values: view.mode === 'create' ? view.values : {} } : { id: record.id }}
/>
