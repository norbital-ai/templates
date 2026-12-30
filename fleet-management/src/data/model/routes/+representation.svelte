<script lang="ts">
	import type { ModelPageContext, ModelRecordView, PageContext } from '@norbital-ai/fuselage/page';
	import { Column, Grid, Inline } from '@norbital-ai/ui/layout';
	import {
		Button,
		Field,
		Form,
		Icon,
		RecordForm,
		RecordShell,
		Section,
		Sheet,
		Table,
		use_act
	} from '@norbital-ai/ui';

	let { view, ctx }: { view: ModelRecordView<'routes'>; ctx: ModelPageContext<'routes'> } =
		$props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const hideVehicle = $derived(view.mode === 'create' && view.values.vehicle_id != null);
	const opsCtx = $derived(ctx.for('fleet_operations', 'fleet_configuration'));
	const move = use_act(ctx);
	let createDeliveryOpen = $state(false);

	function transitionTo(
		next: 'dispatched' | 'en_route' | 'arrived' | 'completed' | 'cancelled'
	): void {
		if (record === null || opsCtx === null) return;
		move.run(
			opsCtx.update.routes([
				{ target: { id: record.id, revision: record.revision }, set: { status: next } }
			])
		);
	}
</script>

{#snippet routeActions()}
	{#if record !== null && opsCtx !== null}
		<Inline gap="xs" align="center">
			{#if record.status === 'planned'}
				<Button variant="brand" disabled={move.pending} onclick={() => transitionTo('dispatched')}>
					<Icon name="lucide:send" class="size-3.5" />
					{t('board.dispatch')}
				</Button>
			{:else if record.status === 'dispatched'}
				<Button variant="brand" disabled={move.pending} onclick={() => transitionTo('en_route')}>
					<Icon name="lucide:navigation" class="size-3.5" />
					{t('route.action_start')}
				</Button>
			{:else if record.status === 'en_route'}
				<Button variant="brand" disabled={move.pending} onclick={() => transitionTo('arrived')}>
					<Icon name="lucide:flag" class="size-3.5" />
					{t('route.action_arrive')}
				</Button>
			{:else if record.status === 'arrived'}
				<Button variant="brand" disabled={move.pending} onclick={() => transitionTo('completed')}>
					<Icon name="lucide:check" class="size-3.5" />
					{t('route.action_complete')}
				</Button>
			{/if}
			{#if record.status === 'planned' || record.status === 'dispatched' || record.status === 'en_route'}
				<Button variant="outline" disabled={move.pending} onclick={() => transitionTo('cancelled')}>
					{t('route.action_cancel')}
				</Button>
			{/if}
		</Inline>
	{/if}
{/snippet}

{#snippet routeSections()}
	<Section icon="lucide:route" first name="dispatch" title={t('section.route_dispatch')}>
		<Grid minimum="compact">
			<Field {ctx} name="title" />
			<Field {ctx} name="kind" />
			{#if !hideVehicle}
				<Field {ctx} name="vehicle_id" />
			{/if}
			<Field {ctx} name="driver_id" />
			{#if record !== null}
				<Field {ctx} name="status" />
			{/if}
			<Field {ctx} name="planned_departure" />
			<Field {ctx} name="planned_arrival" />
			{#if record?.actual_departure != null}
				<Field {ctx} name="actual_departure" readonly />
			{/if}
			{#if record?.actual_arrival != null}
				<Field {ctx} name="actual_arrival" readonly />
			{/if}
		</Grid>
	</Section>
	<Section icon="lucide:map-pin" name="locations" title={t('section.route_locations')}>
		<Grid minimum="compact">
			<Field {ctx} name="origin_name" />
			<Field {ctx} name="destination_name" />
			<Column span="all"><Field {ctx} name="origin_location" /></Column>
			<Column span="all"><Field {ctx} name="destination_location" /></Column>
		</Grid>
	</Section>
	<Section icon="lucide:gauge" name="metrics" title={t('section.route_metrics')}>
		<Grid minimum="compact">
			{#if record !== null}
				<Field {ctx} name="planned_distance_km" readonly />
				<Field {ctx} name="actual_distance_km" />
				<Field {ctx} name="start_odometer_km" />
				<Field {ctx} name="end_odometer_km" />
				<Field {ctx} name="idle_minutes" readonly />
			{/if}
			<Field {ctx} name="eta_minutes" />
			{#if record?.max_speed_recorded_kmh != null}
				<Field {ctx} name="max_speed_recorded_kmh" readonly />
			{/if}
			<Column span="all"><Field {ctx} name="cargo_notes" /></Column>
			{#if record?.track != null && record.track.length > 0}
				<Column span="all"><Field {ctx} name="track" readonly /></Column>
			{/if}
		</Grid>
	</Section>
{/snippet}

{#if view.mode === 'create' || record === null}
	<RecordForm {ctx} {view} subtitle={['vehicle_id', 'status', 'eta_minutes']}>
		{@render routeSections()}
	</RecordForm>
{:else}
	{#snippet deliveriesTab()}
		<Table
			{ctx}
			of="deliveries"
			key="route-deliveries"
			where={{ route_id: { eq: record.id } }}
			order_by={{ stop_sequence: 'asc' }}
			toolbar={{
				title: false,
				new: opsCtx !== null ? () => (createDeliveryOpen = true) : false
			}}
			columns={[
				'stop_sequence',
				'delivery_number',
				'consignee_name',
				'do_reference',
				'eta_minutes',
				'ordered_qty',
				'delivered_qty',
				'status',
				'pod_verification_status'
			]}
		/>
	{/snippet}

	<RecordShell
		{ctx}
		of="routes"
		mode={view.mode}
		id={record.id}
		subtitle={['vehicle_id', 'status', 'eta_minutes']}
		actions={routeActions}
		tabs={[
			{
				name: 'deliveries',
				title: t('route.tab_deliveries'),
				icon: 'lucide:package-check',
				body: deliveriesTab
			}
		]}
	>
		<Form {ctx} of="routes" mode={view.mode} size="content" id={record.id} {record}>
			{@render routeSections()}
		</Form>
	</RecordShell>

	<Sheet open={createDeliveryOpen} on_open_change={(open) => !open && (createDeliveryOpen = false)}>
		{#if createDeliveryOpen && opsCtx !== null}
			<RecordShell
				ctx={opsCtx}
				of="deliveries"
				mode="create"
				values={{ route_id: record.id }}
				on_done={() => (createDeliveryOpen = false)}
			/>
		{/if}
	</Sheet>
{/if}
