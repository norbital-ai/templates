<script lang="ts">
	/** The generated record view; a new one opened from its order starts with that order. */
	import { create_values, RecordShell, type InsertOf } from '@norbital-ai/ui';
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	let { view, ctx }: { view: ModelRecordView<'activities'>; ctx: ModelPageContext<'activities'> } =
		$props();
	const preset = create_values<InsertOf<'activities'>>();
</script>

<RecordShell
	{ctx}
	of="activities"
	mode={view.mode}
	{...view.mode === 'create' ? { values: { ...preset, ...view.values } } : { id: view.record.id }}
/>
