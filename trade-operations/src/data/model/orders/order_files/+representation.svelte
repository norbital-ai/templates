<script lang="ts">
	import { create_values, Field, RecordForm, Section, type InsertOf } from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'order_files'>;
		ctx: ModelPageContext<'order_files'>;
	} = $props();
	// a new file is opened from its order
	const preset = create_values<InsertOf<'order_files'>>();
	const values: Partial<InsertOf<'order_files'>> = $derived(
		view.mode === 'create' ? { ...preset, ...view.values } : {}
	);
	let added = $state(0);
</script>

{#key added}
	<RecordForm
		{ctx}
		on_done={(o) => {
			if (view.mode !== 'create' || o.kind !== 'committed' || !o.records[0]) return;
			// a create its opener scopes stays open for the next one
			if (Object.keys(values).length > 0) added++;
			else ctx.open('order_files', o.records[0].id);
		}}
		view={view.mode === 'create' ? { ...view, values } : view}
		lock={ctx.t('component.readonly')}
	>
		<Section first name="file">
			<Grid gap="md" minimum="compact">
				<Field {ctx} name="title" />
				<Field {ctx} name="file" wide />
			</Grid>
		</Section>
	</RecordForm>{/key}
