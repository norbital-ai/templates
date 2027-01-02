<script lang="ts">
	import { id_of } from '@norbital-ai/fuselage';
	import type { ModelPageContext, ModelRecordView, PageContext } from '@norbital-ai/fuselage/page';
	import { Cluster, Column, Grid } from '@norbital-ai/ui/layout';
	import {
		Button,
		Field,
		type FieldEditor,
		Icon,
		Picker,
		RecordForm,
		Section,
		use_act,
		use_record_controller
	} from '@norbital-ai/ui';
	import { Option, Schema } from 'effect';

	let {
		view,
		ctx
	}: { view: ModelRecordView<'fleet_alerts'>; ctx: ModelPageContext<'fleet_alerts'> } = $props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const controller = use_record_controller();
	const liveForm = $derived(controller?.current ?? null);
	const opsCtx = $derived(ctx.for('fleet_operations', 'fleet_configuration'));
	const move = use_act(ctx);

	const fixedVehicle = $derived(
		record?.vehicle_id ??
			(view.mode === 'create' && typeof view.values.vehicle_id === 'string'
				? view.values.vehicle_id
				: null)
	);
	const hideVehicle = $derived(view.mode === 'create' && view.values.vehicle_id != null);
	const scopedVehicle = $derived.by(() => {
		const raw = liveForm?.get('vehicle_id');
		const id = typeof raw === 'string' ? raw : fixedVehicle;
		if (id === null) return null;
		return Option.getOrNull(Schema.decodeUnknownOption(id_of('vehicles'))(id));
	});
	const scopedRoute = $derived.by(() => {
		const raw = liveForm?.get('route_id') ?? record?.route_id ?? null;
		if (typeof raw !== 'string') return null;
		return Option.getOrNull(Schema.decodeUnknownOption(id_of('routes'))(raw));
	});
	const alertType = $derived(liveForm?.get('alert_type') ?? record?.alert_type ?? null);
	const showSpeedFields = $derived(
		alertType === 'overspeed' || record?.measured_speed_kmh != null || record?.limit_kmh != null
	);

	function transitionTo(next: 'acknowledged' | 'resolved'): void {
		if (record === null || opsCtx === null) return;
		move.run(
			opsCtx.update.fleet_alerts([
				{ target: { id: record.id, revision: record.revision }, set: { status: next } }
			])
		);
	}
</script>

{#snippet alertActions()}
	{#if record !== null && opsCtx !== null && (record.status === 'open' || record.status === 'acknowledged')}
		<Cluster gap="xs" align="center">
			{#if record.status === 'open'}
				<Button
					variant="outline"
					disabled={move.pending}
					onclick={() => transitionTo('acknowledged')}
				>
					<Icon name="lucide:eye" class="size-3.5" />
					{t('board.acknowledge')}
				</Button>
			{/if}
			<Button variant="brand" disabled={move.pending} onclick={() => transitionTo('resolved')}>
				<Icon name="lucide:check-circle-2" class="size-3.5" />
				{t('board.resolve')}
			</Button>
		</Cluster>
	{/if}
{/snippet}

{#snippet routeEditor(field: FieldEditor)}
	<Picker
		{ctx}
		of="routes"
		id={field.id}
		{...scopedVehicle === null ? {} : { where: { vehicle_id: { eq: scopedVehicle } } }}
		value={typeof field.value === 'string' ? field.value : null}
		disabled={field.disabled}
		invalid={field.error !== undefined}
		on_change={(next) => field.on_change(next)}
	/>
{/snippet}

{#snippet deliveryEditor(field: FieldEditor)}
	<Picker
		{ctx}
		of="deliveries"
		id={field.id}
		{...scopedRoute === null ? {} : { where: { route_id: { eq: scopedRoute } } }}
		value={typeof field.value === 'string' ? field.value : null}
		disabled={field.disabled}
		invalid={field.error !== undefined}
		on_change={(next) => field.on_change(next)}
	/>
{/snippet}

<RecordForm {ctx} {view} subtitle={['alert_type', 'severity', 'status']} actions={alertActions}>
	<Section icon="lucide:siren" first name="alert" title={t('section.alert_details')}>
		<Grid minimum="compact">
			{#if !hideVehicle}
				<Field {ctx} name="vehicle_id" />
			{/if}
			<Field {ctx} name="driver_id" />
			<Field {ctx} name="route_id" editor={routeEditor} />
			<Field {ctx} name="delivery_id" editor={deliveryEditor} />
			<Field {ctx} name="geofence_id" />
			<Field {ctx} name="alert_type" />
			<Field {ctx} name="severity" />
			{#if record !== null}
				<Field {ctx} name="status" />
				<Field {ctx} name="occurrence_count" readonly />
			{/if}
			<Field {ctx} name="recorded_at" />
			{#if record?.ended_at != null}
				<Field {ctx} name="ended_at" readonly />
			{/if}
			{#if showSpeedFields}
				<Field {ctx} name="measured_speed_kmh" />
				<Field {ctx} name="limit_kmh" />
			{/if}
			<Column span="all"><Field {ctx} name="summary" /></Column>
			<Column span="all"><Field {ctx} name="location" /></Column>
			{#if record?.resolved_at == null}
				<Column span="all"><Field {ctx} name="resolution_notes" /></Column>
			{/if}
		</Grid>
	</Section>
	{#if record?.resolved_at != null}
		<Section icon="lucide:check-circle-2" name="resolution" title={t('section.alert_resolution')}>
			<Grid minimum="compact">
				<Field {ctx} name="resolved_at" readonly />
				<Column span="all"><Field {ctx} name="resolution_notes" /></Column>
			</Grid>
		</Section>
	{/if}
</RecordForm>
