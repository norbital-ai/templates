<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Column, Grid, Stack, Surface } from '@norbital-ai/ui/layout';
	import { Badge, Field, RecordForm, type RecordView, Section } from '@norbital-ai/ui';
	import { computeDriverScorecard, RECENT_FUEL_LOGS } from '../../../lib/analytics.js';

	let { view, ctx }: { view: RecordView<'drivers'>; ctx: PageContext } = $props();
	const t = ctx.t;
	const record = $derived(view.mode !== 'create' ? view.record : null);

	// Every count and distance is a SQL aggregate over the driver's whole history; efficiency is the latest fuel
	// logs' km/L, which lives in each log's details.
	const scoreQuery = $derived(
		record === null
			? null
			: ctx.query({
					routes: {
						where: { driver_id: { eq: record.id } },
						aggregate: { by: ['status'], sum: ['actual_distance_km'] }
					},
					fleet_alerts: {
						where: { driver_id: { eq: record.id }, alert_type: { eq: 'overspeed' } },
						aggregate: { sum: ['occurrence_count'] }
					},
					vehicle_logs: {
						where: { driver_id: { eq: record.id }, kind: { eq: 'incident' } },
						aggregate: { count: true }
					}
				})
	);
	const fuelQuery = $derived(
		record === null
			? null
			: ctx.query({
					vehicle_logs: {
						where: { driver_id: { eq: record.id }, kind: { eq: 'fuel' } },
						fields: ['details'],
						order_by: { occurred_at: 'desc' },
						limit: RECENT_FUEL_LOGS
					}
				})
	);

	const scorecard = $derived.by(() => {
		const d = scoreQuery?.current;
		const fuel = fuelQuery?.current;
		if (!d || !fuel) return null;
		return computeDriverScorecard({
			completedRoutes: d.routes.rows
				.filter((row) => row.key.status === 'completed' || row.key.status === 'arrived')
				.reduce((n, row) => n + row.count, 0),
			distancesKm: d.routes.rows.map((row) => row.sum?.actual_distance_km),
			overspeedCount: Number(d.fleet_alerts.sum?.occurrence_count ?? 0),
			incidentCount: d.vehicle_logs.count ?? 0,
			kmPerLiter: fuel.vehicle_logs.rows.flatMap((row) =>
				row.details?.kind === 'fuel' && row.details.km_per_liter != null
					? [row.details.km_per_liter]
					: []
			)
		});
	});
</script>

<RecordForm {ctx} {view} subtitle={['license_class', 'status']}>
	<Section icon="lucide:user-round" first name="driver" title={t('section.driver_profile')}>
		<Grid minimum="compact">
			<Field {ctx} name="employee_code" />
			<Field {ctx} name="full_name" />
			<Field {ctx} name="status" />
			<Field {ctx} name="license_number" />
			<Field {ctx} name="license_class" />
			<Field {ctx} name="license_expiry" />
			<Field {ctx} name="phone" />
			<Field {ctx} name="email" />
			<Column span="all"><Field {ctx} name="notes" /></Column>
		</Grid>
	</Section>
	{#if scorecard !== null}
		<Section icon="lucide:award" name="scorecard" title={t('section.driver_scorecard')}>
			<Surface tone="subtle" padding="md" radius="control">
				<Grid minimum="compact" gap="md">
					<Stack gap="xs">
						<span class="text-meta">{t('scorecard.safety_score')}</span>
						<Badge variant={scorecard.safetyScore >= 85 ? 'success' : 'warning'}>
							{scorecard.safetyScore} / 100
						</Badge>
					</Stack>
					<Stack gap="xs">
						<span class="text-meta">{t('scorecard.completed_routes')}</span>
						<span class="text-label tabular-nums">{scorecard.completedRoutes}</span>
					</Stack>
					<Stack gap="xs">
						<span class="text-meta">{t('scorecard.total_distance')}</span>
						<span class="text-label tabular-nums">{scorecard.totalDistanceKm} km</span>
					</Stack>
					<Stack gap="xs">
						<span class="text-meta">{t('scorecard.overspeeds')}</span>
						<span class="text-label tabular-nums">{scorecard.overspeedCount}</span>
					</Stack>
					<Stack gap="xs">
						<span class="text-meta">{t('scorecard.incidents')}</span>
						<span class="text-label tabular-nums">{scorecard.incidentCount}</span>
					</Stack>
					<Stack gap="xs">
						<span class="text-meta">{t('tco.avg_efficiency')}</span>
						<span class="text-label tabular-nums">
							{scorecard.avgKmPerLiter ? `${scorecard.avgKmPerLiter} km/L` : '—'}
						</span>
					</Stack>
				</Grid>
			</Surface>
		</Section>
	{/if}
</RecordForm>
