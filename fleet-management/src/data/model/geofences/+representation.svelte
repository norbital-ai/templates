<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Column, Grid } from '@norbital-ai/ui/layout';
	import {
		Field,
		RecordForm,
		type RecordView,
		Section,
		use_record_controller
	} from '@norbital-ai/ui';

	let { view, ctx }: { view: RecordView<'geofences'>; ctx: PageContext } = $props();
	const t = ctx.t;
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const controller = use_record_controller();
	const liveForm = $derived(controller?.current ?? null);
	const activeShape = $derived(liveForm?.get('shape') ?? record?.shape ?? 'circle');
</script>

<RecordForm {ctx} {view} subtitle={['zone_type', 'shape', 'active']}>
	<Section icon="lucide:radar" first name="geofence" title={t('section.geofence_zone')}>
		<Grid minimum="compact">
			<Field {ctx} name="code" />
			<Field {ctx} name="name" />
			<Field {ctx} name="zone_type" />
			<Field {ctx} name="shape" />
			{#if activeShape === 'circle'}
				<Field {ctx} name="radius_m" />
			{/if}
			<Field {ctx} name="speed_limit_kmh" />
			<Field {ctx} name="max_idle_minutes" />
			<Field {ctx} name="alert_on_enter" />
			<Field {ctx} name="alert_on_exit" />
			<Field {ctx} name="active" />
			<Column span="all"><Field {ctx} name="center" /></Column>
			{#if activeShape === 'polygon'}
				<Column span="all"><Field {ctx} name="boundary" /></Column>
			{/if}
			<Column span="all"><Field {ctx} name="notes" /></Column>
		</Grid>
	</Section>
</RecordForm>
