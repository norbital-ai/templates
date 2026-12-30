<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { Column, Grid } from '@norbital-ai/ui/layout';
	import { Field, Picker, RecordForm, type FieldEditor, Section } from '@norbital-ai/ui';

	let {
		view,
		ctx
	}: { view: ModelRecordView<'asset_mappings'>; ctx: ModelPageContext<'asset_mappings'> } =
		$props();
</script>

{#snippet itemEditor(field: FieldEditor)}
	<Picker
		{ctx}
		of="item_matrix"
		as_of="approved"
		id={field.id}
		where={{
			category: { eq: 'bim_asset' },
			quantity_basis: { ne: 'derived' },
			active: { eq: true }
		}}
		value={typeof field.value === 'string' ? field.value : null}
		disabled={field.disabled}
		invalid={field.error !== undefined}
		on_change={(next) => field.on_change(next)}
	/>
{/snippet}

<RecordForm {ctx} {view} subtitle={['ifc_class', 'continuity', 'review_status']}>
	<Section icon="lucide:shapes" first name="asset" title={ctx.t('section.asset_priced_as')}>
		<Grid minimum="compact">
			<Field {ctx} name="item_id" editor={itemEditor} />
			<Field {ctx} name="review_status" />
			<Field {ctx} name="source" readonly />
			<Field {ctx} name="confidence" readonly />
			<Column span="all"><Field {ctx} name="note" /></Column>
			<Column span="all"><Field {ctx} name="picture" readonly /></Column>
		</Grid>
	</Section>
	<Section
		icon="lucide:fingerprint"
		name="identity"
		title={ctx.t('section.asset_identity')}
		default_open={true}
	>
		<Grid minimum="compact">
			<Field {ctx} name="label" readonly />
			<Field {ctx} name="ifc_class" />
			<Field {ctx} name="continuity" />
			<Field {ctx} name="service" />
			<Field {ctx} name="size_mm" readonly />
			<Column span="all"><Field {ctx} name="cleanup_note" readonly /></Column>
		</Grid>
	</Section>
</RecordForm>
