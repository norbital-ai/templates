<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { Field, RecordForm, Section } from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';
	let { view, ctx }: { view: ModelRecordView<'warehouses'>; ctx: ModelPageContext<'warehouses'> } =
		$props();
</script>

<!-- a Kingdee mirror: only its sync writes it -->
<RecordForm {ctx} {view} lock={ctx.t('component.kingdee_readonly')}>
	<Section first name="warehouses">
		<Grid gap="md" minimum="compact">
			<Field {ctx} name="name" />
			<Field {ctx} name="source_number" />
			<Field {ctx} name="group_code" />
			<Field {ctx} name="group_name" />
			<Field {ctx} name="active" />
			<Field {ctx} name="source_updated_at" />
			<Field {ctx} name="address" wide />
		</Grid>
	</Section>
</RecordForm>
