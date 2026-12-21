<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Field, RecordForm, Section, type RecordView } from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';
	let { view, ctx }: { view: RecordView<'source_payments'>; ctx: PageContext } = $props();
	/** Only an offset names another document it was set off against. */
	const offset = $derived(
		view.mode === 'create' || view.record.kind === 'offset' || view.record.offset_against != null
	);
</script>

<!-- a Kingdee mirror: only its sync writes it -->
<RecordForm {ctx} {view} lock={ctx.t('component.kingdee_readonly')}>
	<Section first name="payment">
		<Grid gap="md" minimum="compact">
			<Field {ctx} name="order" />
			<Field {ctx} name="invoice" />
			<Field {ctx} name="reference" />
			<Field {ctx} name="kind" />
			{#if offset}<Field {ctx} name="offset_against" />{/if}
			<Field {ctx} name="currency" />
			<Field {ctx} name="amount" />
			<Field {ctx} name="settled_on" />
			<Field {ctx} name="active" />
		</Grid>
	</Section>
</RecordForm>
