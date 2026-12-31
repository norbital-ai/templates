<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { Field, RecordForm, Section } from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';

	let {
		ctx,
		view
	}: {
		ctx: ModelPageContext<'portfolio_settings'>;
		view: ModelRecordView<'portfolio_settings'>;
	} = $props();
	const t = ctx.t;
</script>

<RecordForm {ctx} {view}>
	<Section first name="book" icon="lucide:coins" title={t('component.settings.section_book')}>
		<Grid minimum="compact">
			<Field {ctx} name="base_currency" />
			<Field {ctx} name="benchmarks" wide />
			<Field {ctx} name="report_focus" wide />
		</Grid>
	</Section>
</RecordForm>
