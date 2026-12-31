<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { Field, RecordForm, Section } from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';

	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'logistics_carriers'>;
		ctx: ModelPageContext<'logistics_carriers'>;
	} = $props();
</script>

<RecordForm {ctx} {view}>
	<Section first name="logistics_carrier">
		<Grid gap="md" minimum="compact">
			<Field {ctx} name="name" />
			<Field {ctx} name="active" />
			<Field {ctx} name="notes" wide />
		</Grid>
	</Section>
</RecordForm>
