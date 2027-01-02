<script lang="ts">
	import type { ModelPageContext, ModelRecordView, PageContext } from '@norbital-ai/fuselage/page';
	import { Cluster, Column, Grid, Stack, Surface } from '@norbital-ai/ui/layout';
	import {
		Badge,
		Field,
		Form,
		RecordForm,
		RecordShell,
		Section,
		Sheet,
		Show,
		Table
	} from '@norbital-ai/ui';
	import { computeTcoSummary, RECENT_FUEL_LOGS } from '../../../service/analytics/+service.ts';
	import VehicleMapTab from './vehicle-map-tab.svelte';

	let { view, ctx }: { view: ModelRecordView<'vehicles'>; ctx: ModelPageContext<'vehicles'> } =
		$props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const opsCtx = $derived(ctx.for('fleet_operations', 'fleet_configuration'));

	let createSheet = $state<'vehicle_logs' | 'fleet_alerts' | null>(null);

	const costQuery = $derived(
		record === null
			? null
			: ctx.query.vehicle_logs({
					name: 'default',
					where: { vehicle_id: { eq: record.id } },
					aggregate: { by: ['kind'], sum: ['cost'] }
				})
	);
	const distanceQuery = $derived(
		record === null
			? null
			: ctx.query.routes({
					name: 'default',
					where: { vehicle_id: { eq: record.id } },
					aggregate: { sum: ['actual_distance_km'] }
				})
	);
	const fuelQuery = $derived(
		record === null
			? null
			: ctx.query.vehicle_logs({
					name: 'row',
					where: { vehicle_id: { eq: record.id }, kind: { eq: 'fuel' } },
					order_by: { occurred_at: 'desc' },
					limit: RECENT_FUEL_LOGS
				})
	);

	const activeZoneIds = $derived(record?.active_geofences ?? []);
	const activeZonesQuery = $derived(
		activeZoneIds.length === 0
			? null
			: ctx.query.geofences({
					name: 'label',
					where: { id: { in: activeZoneIds } },
					limit: Math.min(50, activeZoneIds.length)
				})
	);
	const activeZones = $derived(activeZonesQuery?.current?.rows ?? []);

	const tcoSummary = $derived.by(() => {
		const costs = costQuery?.current;
		const distance = distanceQuery?.current;
		const fuel = fuelQuery?.current;
		if (!costs || !distance || !fuel) return null;
		return computeTcoSummary({
			...(ctx.ui.kinds.currency ? { currency: ctx.ui.kinds.currency } : {}),
			costByKind: costs.rows.map((row) => ({
				kind: row.key.kind,
				cost: row.sum?.cost
			})),
			distanceKm: distance.sum?.actual_distance_km,
			kmPerLiter: fuel.rows.flatMap((row) =>
				row.details?.kind === 'fuel' && row.details.km_per_liter != null
					? [row.details.km_per_liter]
					: []
			)
		});
	});
</script>

{#snippet geofencesView()}
	{#if activeZoneIds.length === 0}
		<span class="text-meta">—</span>
	{:else if activeZones.length === 0}
		<span class="text-meta tabular-nums">{activeZoneIds.length}</span>
	{:else}
		<Cluster gap="xs" align="center">
			{#each activeZones as zone (zone.id)}
				<button
					type="button"
					class="cursor-pointer rounded-control transition-[background-color,transform] hover:bg-surface-hover active:scale-[0.98] active:bg-accent"
					onclick={() => ctx.open('geofences', zone.id)}
				>
					<Badge variant="outline">{zone.code} · {zone.name}</Badge>
				</button>
			{/each}
		</Cluster>
	{/if}
{/snippet}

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
			{#if record === null}
				<Field {ctx} name="odometer_km" />
			{/if}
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
	{#if record !== null}
		<Section icon="lucide:gauge" name="telemetry_snapshot" title={t('section.live_telemetry')}>
			<Grid minimum="compact">
				<Field {ctx} name="current_speed_kmh" />
				<Field {ctx} name="is_overspeed" readonly />
				<Field {ctx} name="heading_deg" />
				<Field {ctx} name="ignition_on" />
				<Field {ctx} name="odometer_km" />
				<Field {ctx} name="fuel_pct" />
				<Field {ctx} name="last_ping_at" />
				{#if record.idle_since != null}
					<Field {ctx} name="idle_since" readonly />
				{/if}
				{#if activeZoneIds.length > 0}
					<Column span="all">
						<Field {ctx} name="active_geofences" readonly view={geofencesView} />
					</Column>
				{/if}
				<Column span="all"><Field {ctx} name="last_location" /></Column>
			</Grid>
		</Section>
		<Section icon="lucide:wallet" name="tco" title={t('section.vehicle_tco')}>
			<Surface tone="subtle" padding="md" radius="control">
				<Grid as="dl" minimum="compact" data-metrics gap="md" aria-busy={tcoSummary === null}>
					<Stack gap="xs">
						<dt class="text-meta">{t('tco.total_cost')}</dt>
						<dd>
							{#if tcoSummary === null}
								<span class="text-metric text-muted-foreground tabular-nums">—</span>
							{:else}
								<Show
									{ctx}
									kind={{ kind: 'money' }}
									value={tcoSummary.totalAmount}
									class="text-metric tabular-nums"
								/>
							{/if}
						</dd>
					</Stack>
					<Stack gap="xs">
						<dt class="text-meta">{t('tco.maintenance_cost')}</dt>
						<dd>
							{#if tcoSummary === null}
								<span class="text-metric text-muted-foreground tabular-nums">—</span>
							{:else}
								<Show
									{ctx}
									kind={{ kind: 'money' }}
									value={tcoSummary.maintenanceAmount}
									class="text-metric tabular-nums"
								/>
							{/if}
						</dd>
					</Stack>
					<Stack gap="xs">
						<dt class="text-meta">{t('tco.fuel_cost')}</dt>
						<dd>
							{#if tcoSummary === null}
								<span class="text-metric text-muted-foreground tabular-nums">—</span>
							{:else}
								<Show
									{ctx}
									kind={{ kind: 'money' }}
									value={tcoSummary.fuelAmount}
									class="text-metric tabular-nums"
								/>
							{/if}
						</dd>
					</Stack>
					<Stack gap="xs">
						<dt class="text-meta">{t('tco.incident_cost')}</dt>
						<dd>
							{#if tcoSummary === null}
								<span class="text-metric text-muted-foreground tabular-nums">—</span>
							{:else}
								<Show
									{ctx}
									kind={{ kind: 'money' }}
									value={tcoSummary.incidentAmount}
									class="text-metric tabular-nums"
								/>
							{/if}
						</dd>
					</Stack>
					<Stack gap="xs">
						<dt class="text-meta">{t('tco.avg_efficiency')}</dt>
						<dd class="text-metric tabular-nums">
							{tcoSummary?.avgKmPerLiter ? `${tcoSummary.avgKmPerLiter} km/L` : '—'}
						</dd>
					</Stack>
					<Stack gap="xs">
						<dt class="text-meta">{t('tco.cost_per_km')}</dt>
						<dd>
							{#if tcoSummary?.costPerKm != null}
								<span class="text-metric tabular-nums">
									<Show {ctx} kind={{ kind: 'money' }} value={tcoSummary.costPerKm} />/km
								</span>
							{:else}
								<span class="text-metric tabular-nums">—</span>
							{/if}
						</dd>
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
		<VehicleMapTab {ctx} {record} />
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
				new: opsCtx !== null ? () => (createSheet = 'vehicle_logs') : false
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
				new: false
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
				new: opsCtx !== null ? () => (createSheet = 'fleet_alerts') : false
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
		subtitle={['transponder_id', 'status']}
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
		{#if createSheet === 'vehicle_logs' && opsCtx !== null}
			<RecordShell
				ctx={opsCtx}
				of="vehicle_logs"
				mode="create"
				values={{
					vehicle_id: record.id,
					...(record.driver_id !== null ? { driver_id: record.driver_id } : {}),
					...(record.odometer_km !== null ? { odometer_km: record.odometer_km } : {})
				}}
				on_done={() => (createSheet = null)}
			/>
		{:else if createSheet === 'fleet_alerts' && opsCtx !== null}
			<RecordShell
				ctx={opsCtx}
				of="fleet_alerts"
				mode="create"
				values={{ vehicle_id: record.id }}
				on_done={() => (createSheet = null)}
			/>
		{/if}
	</Sheet>
{/if}
