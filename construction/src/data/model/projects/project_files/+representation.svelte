<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { Column, Grid } from '@norbital-ai/ui/layout';
	import { Field, RecordForm, Section } from '@norbital-ai/ui';

	let {
		view,
		ctx
	}: { view: ModelRecordView<'project_files'>; ctx: ModelPageContext<'project_files'> } = $props();
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const hideProject = $derived(
		record !== null || (view.mode === 'create' && view.values.project_id != null)
	);
</script>

<RecordForm {ctx} {view} subtitle={['kind', 'current_version', 'status']}>
	<Section icon="lucide:file-text" first name="file" title={ctx.t('section.project_file')}>
		<Grid minimum="compact">
			<Field {ctx} name="document_number" />
			<Field {ctx} name="title" />
			{#if !hideProject}
				<Field {ctx} name="project_id" />
			{/if}
			<Field {ctx} name="kind" />
			<Field {ctx} name="discipline" />
			{#if record !== null}
				<Field {ctx} name="status" />
			{/if}
			<Field {ctx} name="zone" />
			<Field {ctx} name="current_version" />
			{#if record?.autodesk_urn != null}
				<Field {ctx} name="autodesk_urn" readonly />
			{/if}
			<Column span="all"><Field {ctx} name="file" /></Column>
			<Column span="all"><Field {ctx} name="notes" /></Column>
		</Grid>
	</Section>
</RecordForm>
