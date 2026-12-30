<script lang="ts">
	import type { ModelPageContext, ModelRecordView, PageContext } from '@norbital-ai/fuselage/page';
	import { Column, Grid } from '@norbital-ai/ui/layout';
	import {
		Field,
		type FieldEditor,
		RecordForm,
		Section,
		SegmentedControl,
		use_record_controller
	} from '@norbital-ai/ui';

	let { view, ctx }: { view: ModelRecordView<'geofences'>; ctx: ModelPageContext<'geofences'> } =
		$props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const controller = use_record_controller();
	const liveForm = $derived(controller?.current ?? null);
	const activeShape = $derived(liveForm?.get('shape') ?? record?.shape ?? 'circle');

	const shapeOptions = $derived([
		{
			value: 'circle' as const,
			label: t('models.geofences.fields.shape.circle'),
			icon: 'lucide:circle'
		},
		{
			value: 'polygon' as const,
			label: t('models.geofences.fields.shape.polygon'),
			icon: 'lucide:pentagon'
		}
	]);

	function setShape(next: 'circle' | 'polygon'): void {
		liveForm?.set('shape', next);
		if (next === 'circle') {
			liveForm?.set('boundary', null);
		}
	}
</script>

{#snippet shapeSwitcher(field: FieldEditor)}
	<SegmentedControl
		label={t('models.geofences.fields.shape')}
		options={shapeOptions}
		value={activeShape === 'polygon' ? 'polygon' : 'circle'}
		on_change={setShape}
		disabled={field.disabled}
	/>
{/snippet}

<RecordForm {ctx} {view} subtitle={['zone_type', 'shape', 'active']}>
	<Section icon="lucide:radar" first name="geofence" title={t('section.geofence_zone')}>
		<Grid minimum="compact">
			<Field {ctx} name="code" />
			<Field {ctx} name="name" />
			<Field {ctx} name="zone_type" />
			<Field {ctx} name="shape" editor={shapeSwitcher} />
			{#if activeShape === 'circle'}
				<Field {ctx} name="radius_m" />
			{/if}
			<Field {ctx} name="speed_limit_kmh" />
			<Field {ctx} name="max_idle_minutes" />
			<Field {ctx} name="alert_on_enter" />
			<Field {ctx} name="alert_on_exit" />
			<Field {ctx} name="active" />
			{#if activeShape === 'circle'}
				<Column span="all"><Field {ctx} name="center" /></Column>
			{:else}
				<Column span="all"><Field {ctx} name="boundary" /></Column>
				{#if record !== null}
					<Column span="all"><Field {ctx} name="center" readonly /></Column>
				{/if}
			{/if}
			<Column span="all"><Field {ctx} name="notes" /></Column>
		</Grid>
	</Section>
</RecordForm>
