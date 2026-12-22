<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Field, RecordForm, Section, type RecordView } from '@norbital-ai/ui';
	import { Grid, Stack } from '@norbital-ai/ui/layout';

	let {
		view,
		ctx
	}: {
		view: RecordView<'commission_rules'>;
		ctx: PageContext;
	} = $props();
</script>

<RecordForm {ctx} {view} subtitle={['basis_unit']}>
	<Section first name="rule" icon="lucide:percent" title={ctx.t('section.details')}>
		<Grid minimum="compact" gap="md">
			<Field {ctx} name="currency" />
			<Field {ctx} name="effective_on" />
			<Field {ctx} name="basis_unit" />
			<Field {ctx} name="fixed_rate" />
			<Field {ctx} name="spread_pct" />
			<Field {ctx} name="active" />
		</Grid>
	</Section>
	<Section
		name="formula"
		icon="lucide:code"
		title={ctx.t('section.custom_formula')}
		hint={ctx.t('component.commission_expression_help')}
	>
		<Stack gap="md">
			<Field {ctx} name="eligibility_expression" />
			<Field {ctx} name="amount_expression" />
			<Field {ctx} name="parameters" />
		</Stack>
	</Section>
</RecordForm>
