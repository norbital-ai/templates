<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { Field, RecordForm, Section } from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';
	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'stock_snapshots'>;
		ctx: ModelPageContext<'stock_snapshots'>;
	} = $props();
</script>

<!-- a Kingdee mirror: only its sync writes it -->
<RecordForm {ctx} {view} lock={ctx.t('component.kingdee_readonly')}>
	<Section first name="stock_snapshots">
		<Grid gap="md" minimum="compact">
			<Field {ctx} name="product" />
			<Field {ctx} name="warehouse" />
			<Field {ctx} name="lot_number" />
			<Field {ctx} name="unit" />
			<Field {ctx} name="on_hand" />
			<Field {ctx} name="as_of" />
		</Grid>
	</Section>
</RecordForm>
