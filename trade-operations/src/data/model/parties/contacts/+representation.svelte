<script lang="ts">
	/** The generated record view; a new one opened from its party (`open_record`) starts with that party. */
	import { create_values, RecordShell, type InsertOf, type RecordView } from '@norbital-ai/ui';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	let { view, ctx }: { view: RecordView<'contacts'>; ctx: PageContext } = $props();
	const preset = create_values<InsertOf<'contacts'>>();
</script>

<RecordShell
	{ctx}
	of="contacts"
	mode={view.mode}
	{...view.mode === 'create' ? { values: { ...preset, ...view.values } } : { id: view.record.id }}
/>
