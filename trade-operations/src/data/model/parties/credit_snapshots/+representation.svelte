<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { Field, RecordForm, Section } from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';
	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'credit_snapshots'>;
		ctx: ModelPageContext<'credit_snapshots'>;
	} = $props();
</script>

<!-- a Kingdee mirror: only its sync writes it -->
<RecordForm {ctx} {view} lock={ctx.t('component.kingdee_readonly')}>
	<Section first name="credit_snapshots">
		<Grid gap="md" minimum="compact">
			<Field {ctx} name="party" />
			<Field {ctx} name="currency" />
			<Field {ctx} name="credit_limit" />
			<Field {ctx} name="credit_used" />
			<Field {ctx} name="credit_available" />
			<Field {ctx} name="credit_hold" />
			<Field {ctx} name="as_of" />
		</Grid>
	</Section>
</RecordForm>
