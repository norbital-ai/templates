<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Column, Grid, Stack, Surface } from '@norbital-ai/ui/layout';
	import {
		EmptyState,
		Field,
		Form,
		Map,
		RecordForm,
		RecordShell,
		type RecordView,
		Section,
		Sheet,
		Table
	} from '@norbital-ai/ui';
	import { computeTcoSummary, RECENT_FUEL_LOGS } from '../../../lib/analytics.js';

	let { view, ctx }: { view: RecordView<'vehicles'>; ctx: PageContext } = $props();
	const t = ctx.t;
	const record = $derived(view.mode !== 'create' ? view.record : null);

	let createSheet = $state<'routes' | 'vehicle_logs' | 'fleet_alerts' | null>(null);

	// Costs and driven distance are SQL aggregates over the whole history; efficiency is the latest fuel logs' km/L,
	// which lives in each log's details.
	const tcoQuery = $derived(
		record === null
			? null
			: ctx.query({
					vehicle_logs: {
						where: { vehicle_id: { eq: record.id } },
						aggregate: { by: ['kind'], sum: ['cost'] }
					},
					routes: {
						where: { vehicle_id: { eq: record.id } },
						aggregate: { sum: ['actual_distance_km'] }
					}
				})
	);
	const fuelQuery = $derived(
		record === null
			? null
			: ctx.query({
					vehicle_logs: {
						where: { vehicle_id: { eq: record.id }, kind: { eq: 'fuel' } },
						fields: ['details'],
						order_by: { occurred_at: 'desc' },
						limit: RECENT_FUEL_LOGS
					}
				})
	);

	const tcoSummary = $derived.by(() => {
		const data = tcoQuery?.current;
		const fuel = fuelQuery?.current;
		if (!data || !fuel) return null;
		return computeTcoSummary({
			costByKind: data.vehicle_logs.rows.map((row) => ({
				kind: row.key.kind,
				cost: row.sum?.cost
			})),
			distanceKm: data.routes.sum?.actual_distance_km,
			kmPerLiter: fuel.vehicle_logs.rows.flatMap((row) =>
				row.details?.kind === 'fuel' && row.details.km_per_liter != null
					? [row.details.km_per_liter]
					: []
			)
		});
	});

	// The vehicle's destination is its active route's.
	const activeRouteQuery = $derived(
		record === null
			? null
			: ctx.query({
					routes: {
						where: { vehicle_id: { eq: record.id }, status: { in: ['dispatched', 'en_route'] } },
						fields: ['destination_name', 'destination_location'],
						order_by: { planned_departure: 'desc' },
						limit: 1
					}
				})
	);

	const overlays = $derived.by(() => {
		const route = activeRouteQuery?.current?.routes.rows[0];
		if (!record || route === undefined) return [];
		return [
			{
				lat: route.destination_location.lat,
				lng: route.destination_location.lng,
				text: `${record.registration_no} → ${route.destination_name}`,
				...(record.last_location !== null ? { from: record.last_location } : {})
			}
		];
	});
</script>

{#snippet vehicleSections()}
	<Section icon="lucide:truck" first name="identity" title={t('section.vehicle_identity')}>
		<Grid minimum="compact">
			<Field {ctx} name="registration_no" />
			<Field {ctx} name="vehicle_name" />
			<Field {ctx} name="vehicle_type" />
			<Field {ctx} name="transponder_id" />
			<Field {ctx} name="status" />
			<Field {ctx} name="driver_id" />
			<Field {ctx} name="required_license_class" />
			<Field {ctx} name="speed_limit_kmh" />
			<Field {ctx} name="tank_capacity_l" />
			<Column span="all"><Field {ctx} name="notes" /></Column>
		</Grid>
	</Section>
	<Section icon="lucide:shield-check" name="compliance" title={t('section.vehicle_compliance')}>
		<Grid minimum="compact">
			<Field {ctx} name="insurance_expiry" />
			<Field {ctx} name="road_tax_expiry" />
			<Field {ctx} name="inspection_expiry" />
			<Field {ctx} name="service_interval_km" />
			<Field {ctx} name="next_service_km" />
			<Field {ctx} name="next_service_date" />
		</Grid>
	</Section>
	<Section icon="lucide:gauge" name="telemetry_snapshot" title={t('section.live_telemetry')}>
		<Grid minimum="compact">
			<Field {ctx} name="current_speed_kmh" />
			{#if record !== null}
				<Field {ctx} name="is_overspeed" readonly />
			{/if}
			<Field {ctx} name="heading_deg" />
			<Field {ctx} name="ignition_on" />
			<Field {ctx} name="odometer_km" />
			<Field {ctx} name="fuel_pct" />
			<Field {ctx} name="last_ping_at" />
			{#if record?.idle_since != null}
				<Field {ctx} name="idle_since" readonly />
			{/if}
			{#if record != null && record.active_geofences.length > 0}
				<Field {ctx} name="active_geofences" readonly />
			{/if}
			<Column span="all"><Field {ctx} name="last_location" /></Column>
		</Grid>
	</Section>
	{#if tcoSummary !== null}
		<Section icon="lucide:wallet" name="tco" title={t('section.vehicle_tco')}>
			<Surface tone="subtle" padding="md" radius="control">
				<Grid minimum="compact" gap="md">
					<Stack gap="xs">
						<span class="text-meta">{t('tco.total_cost')}</span>
						<span class="text-label tabular-nums">
							{tcoSummary.currency}
							{tcoSummary.totalAmount}
						</span>
					</Stack>
					<Stack gap="xs">
						<span class="text-meta">{t('tco.maintenance_cost')}</span>
						<span class="text-label tabular-nums">
							{tcoSummary.currency}
							{tcoSummary.maintenanceAmount}
						</span>
					</Stack>
					<Stack gap="xs">
						<span class="text-meta">{t('tco.fuel_cost')}</span>
						<span class="text-label tabular-nums">
							{tcoSummary.currency}
							{tcoSummary.fuelAmount}
						</span>
					</Stack>
					<Stack gap="xs">
						<span class="text-meta">{t('tco.avg_efficiency')}</span>
						<span class="text-label tabular-nums">
							{tcoSummary.avgKmPerLiter ? `${tcoSummary.avgKmPerLiter} km/L` : '—'}
						</span>
					</Stack>
					<Stack gap="xs">
						<span class="text-meta">{t('tco.cost_per_km')}</span>
						<span class="text-label tabular-nums">
							{tcoSummary.costPerKm ? `${tcoSummary.currency} ${tcoSummary.costPerKm}/km` : '—'}
						</span>
					</Stack>
				</Grid>
			</Surface>
		</Section>
	{/if}
{/snippet}

{#if view.mode === 'create' || record === null}
	<RecordForm {ctx} {view} subtitle={['vehicle_type', 'transponder_id', 'status']}>
		{@render vehicleSections()}
	</RecordForm>
{:else}
	{#snippet mapTab()}
		{#if record.last_location === null}
			<EmptyState variant="inset" title={t('vehicle.no_gps_fix')} />
		{:else}
			<Map
				{ctx}
				of="vehicles"
				at="last_location"
				label="registration_no"
				status="status"
				badge="current_speed_kmh"
				fields={['vehicle_name', 'heading_deg']}
				labels="always"
				{overlays}
				where={{ id: { eq: record.id } }}
				toolbar={{ title: false, new: false }}
			/>
		{/if}
	{/snippet}

	{#snippet logsTab()}
		<Table
			{ctx}
			of="vehicle_logs"
			key="vehicle-logs"
			where={{ vehicle_id: { eq: record.id } }}
			order_by={{ occurred_at: 'desc' }}
			toolbar={{
				title: false,
				new: ctx.catalog?.vehicle_logs?.create ? () => (createSheet = 'vehicle_logs') : false
			}}
			columns={[
				'log_number',
				'occurred_at',
				'kind',
				'status',
				'odometer_km',
				'cost',
				'details',
				'summary'
			]}
		/>
	{/snippet}

	{#snippet routesTab()}
		<Table
			{ctx}
			of="routes"
			key="vehicle-routes"
			where={{ vehicle_id: { eq: record.id } }}
			order_by={{ planned_departure: 'desc' }}
			toolbar={{
				title: false,
				new: ctx.catalog?.routes?.create ? () => (createSheet = 'routes') : false
			}}
			columns={[
				'route_number',
				'kind',
				'title',
				'status',
				'origin_name',
				'destination_name',
				'actual_distance_km',
				'eta_minutes',
				'max_speed_recorded_kmh'
			]}
		/>
	{/snippet}

	{#snippet alertsTab()}
		<Table
			{ctx}
			of="fleet_alerts"
			key="vehicle-alerts"
			where={{ vehicle_id: { eq: record.id } }}
			order_by={{ recorded_at: 'desc' }}
			toolbar={{
				title: false,
				new: ctx.catalog?.fleet_alerts?.create ? () => (createSheet = 'fleet_alerts') : false
			}}
			columns={[
				'alert_number',
				'recorded_at',
				'alert_type',
				'severity',
				'status',
				'occurrence_count',
				'measured_speed_kmh',
				'summary'
			]}
		/>
	{/snippet}

	<RecordShell
		{ctx}
		of="vehicles"
		mode={view.mode}
		id={record.id}
		subtitle={['transponder_id', 'status', 'current_speed_kmh']}
		tabs={[
			{ name: 'map', title: t('vehicle.tab_map'), icon: 'lucide:map-pin', body: mapTab },
			{ name: 'logs', title: t('vehicle.tab_logs'), icon: 'lucide:clipboard-list', body: logsTab },
			{ name: 'routes', title: t('vehicle.tab_routes'), icon: 'lucide:route', body: routesTab },
			{ name: 'alerts', title: t('vehicle.tab_alerts'), icon: 'lucide:siren', body: alertsTab }
		]}
	>
		<Form {ctx} of="vehicles" mode={view.mode} size="content" id={record.id} {record}>
			{@render vehicleSections()}
		</Form>
	</RecordShell>

	<Sheet open={createSheet !== null} on_open_change={(open) => !open && (createSheet = null)}>
		{#if createSheet === 'routes'}
			<RecordShell
				{ctx}
				of="routes"
				mode="create"
				values={{
					vehicle_id: record.id,
					...(record.driver_id !== null ? { driver_id: record.driver_id } : {})
				}}
				on_done={() => (createSheet = null)}
			/>
		{:else if createSheet === 'vehicle_logs'}
			<RecordShell
				{ctx}
				of="vehicle_logs"
				mode="create"
				values={{
					vehicle_id: record.id,
					...(record.driver_id !== null ? { driver_id: record.driver_id } : {}),
					...(record.odometer_km !== null ? { odometer_km: record.odometer_km } : {})
				}}
				on_done={() => (createSheet = null)}
			/>
		{:else if createSheet === 'fleet_alerts'}
			<RecordShell
				{ctx}
				of="fleet_alerts"
				mode="create"
				values={{ vehicle_id: record.id }}
				on_done={() => (createSheet = null)}
			/>
		{/if}
	</Sheet>
{/if}
