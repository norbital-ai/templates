<script lang="ts">
	/** The generated record view; a new one opened from its party starts with that party. */
	import { create_values, RecordShell, type InsertOf } from '@norbital-ai/ui';
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	let { view, ctx }: { view: ModelRecordView<'contacts'>; ctx: ModelPageContext<'contacts'> } =
		$props();
	const preset = create_values<InsertOf<'contacts'>>();
</script>

<RecordShell
	{ctx}
	of="contacts"
	mode={view.mode}
	{...view.mode === 'create' ? { values: { ...preset, ...view.values } } : { id: view.record.id }}
/>
