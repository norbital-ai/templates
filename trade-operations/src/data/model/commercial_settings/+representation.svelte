<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { Field, RecordForm, Section } from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';
	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'commercial_settings'>;
		ctx: ModelPageContext<'commercial_settings'>;
	} = $props();
</script>

<RecordForm {ctx} {view}>
	<Section first name="controls">
		<Grid gap="md" minimum="compact">
			<Field {ctx} name="floor_rule" />
		</Grid>
	</Section>
</RecordForm>
