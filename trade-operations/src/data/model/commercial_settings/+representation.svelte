<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Field, RecordForm, Section, type RecordView } from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';
	let {
		view,
		ctx
	}: {
		view: RecordView<'commercial_settings'>;
		ctx: PageContext;
	} = $props();
</script>

<RecordForm {ctx} {view}>
	<Section first name="controls">
		<Grid gap="md" minimum="compact">
			<Field {ctx} name="floor_rule" />
		</Grid>
	</Section>
</RecordForm>
