<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { Field, RecordForm, Section } from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';
	let { view, ctx }: { view: ModelRecordView<'warehouses'>; ctx: ModelPageContext<'warehouses'> } =
		$props();
	const canEditAddress = $derived(
		ctx.with({ update: { warehouses: ['address_override'] } }) !== null
	);
</script>

<!-- Kingdee owns a warehouse; only the workspace-local address override is editable here -->
<RecordForm {ctx} {view} {...canEditAddress ? {} : { lock: ctx.t('component.kingdee_readonly') }}>
	<Section first name="warehouses">
		<Grid gap="md" minimum="compact">
			<Field {ctx} name="name" readonly />
			<Field {ctx} name="source_number" readonly />
			<Field {ctx} name="group_code" readonly />
			<Field {ctx} name="group_name" readonly />
			<Field {ctx} name="active" readonly />
			<Field {ctx} name="source_updated_at" readonly />
			<Field {ctx} name="address" readonly wide />
			<Field
				{ctx}
				name="address_override"
				wide
				help={ctx.t('component.warehouse_address_override_help')}
			/>
		</Grid>
	</Section>
</RecordForm>
