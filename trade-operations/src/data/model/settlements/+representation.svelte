<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { Field, RecordForm, Section } from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';

	let {
		view,
		ctx
	}: { view: ModelRecordView<'settlements'>; ctx: ModelPageContext<'settlements'> } = $props();
	const canArchive = $derived(ctx.with({ update: { settlements: ['archived'] } }) !== null);
</script>

<!-- Kingdee owns a settlement term's code, name and active flag; only the workspace-local archived toggle is editable here. -->
<RecordForm {ctx} {view} {...canArchive ? {} : { lock: ctx.t('component.kingdee_readonly') }}>
	<Section first name="settlements">
		<Grid gap="md" minimum="compact">
			<Field {ctx} name="code" readonly />
			<Field {ctx} name="name" readonly />
			<Field {ctx} name="active" readonly />
			<Field {ctx} name="source_updated_at" readonly />
			<Field {ctx} name="archived" help={ctx.t('component.settlement_archived_help')} />
		</Grid>
	</Section>
</RecordForm>
