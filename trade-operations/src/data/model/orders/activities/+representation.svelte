<script lang="ts">
	/** The generated record view; a new one opened from its order (`open_record`) starts with that order. */
	import { create_values, RecordShell, type InsertOf, type RecordView } from '@norbital-ai/ui';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	let { view, ctx }: { view: RecordView<'activities'>; ctx: PageContext } = $props();
	const preset = create_values<InsertOf<'activities'>>();
</script>

<RecordShell
	{ctx}
	of="activities"
	mode={view.mode}
	{...view.mode === 'create' ? { values: { ...preset, ...view.values } } : { id: view.record.id }}
/>
