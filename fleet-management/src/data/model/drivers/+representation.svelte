<script lang="ts">
	import type { ModelPageContext, ModelRecordView, PageContext } from '@norbital-ai/fuselage/page';
	import { Column, Grid, Stack, Surface } from '@norbital-ai/ui/layout';
	import { Badge, Field, RecordForm, Section } from '@norbital-ai/ui';
	import { computeDriverScorecard, RECENT_FUEL_LOGS } from '../../../service/analytics/+service.ts';

	let { view, ctx }: { view: ModelRecordView<'drivers'>; ctx: ModelPageContext<'drivers'> } =
		$props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const record = $derived(view.mode !== 'create' ? view.record : null);

	const routesQuery = $derived(
		record === null
			? null
			: ctx.query.routes({
					name: 'default',
					where: { driver_id: { eq: record.id } },
					aggregate: { by: ['status'], sum: ['actual_distance_km'] }
				})
	);
	const overspeedQuery = $derived(
		record === null
			? null
			: ctx.query.fleet_alerts({
					name: 'default',
					where: { driver_id: { eq: record.id }, alert_type: { eq: 'overspeed' } },
					aggregate: { sum: ['occurrence_count'] }
				})
	);
	const incidentQuery = $derived(
		record === null
			? null
			: ctx.query.vehicle_logs({
					name: 'default',
					where: { driver_id: { eq: record.id }, kind: { eq: 'incident' } },
					aggregate: { count: true }
				})
	);
	const fuelQuery = $derived(
		record === null
			? null
			: ctx.query.vehicle_logs({
					name: 'row',
					where: { driver_id: { eq: record.id }, kind: { eq: 'fuel' } },
					order_by: { occurred_at: 'desc' },
					limit: RECENT_FUEL_LOGS
				})
	);

	const scorecard = $derived.by(() => {
		const routes = routesQuery?.current;
		const overspeeds = overspeedQuery?.current;
		const incidents = incidentQuery?.current;
		const fuel = fuelQuery?.current;
		if (!routes || !overspeeds || !incidents || !fuel) return null;
		return computeDriverScorecard({
			completedRoutes: routes.rows
				.filter((row) => row.key.status === 'completed' || row.key.status === 'arrived')
				.reduce((n, row) => n + row.count, 0),
			distancesKm: routes.rows.map((row) => row.sum?.actual_distance_km),
			overspeedCount: Number(overspeeds.sum?.occurrence_count ?? 0),
			incidentCount: incidents.count,
			kmPerLiter: fuel.rows.flatMap((row) =>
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
	{#if record !== null}
		<Section icon="lucide:award" name="scorecard" title={t('section.driver_scorecard')}>
			<Surface tone="subtle" padding="md" radius="control">
				<Grid as="dl" minimum="compact" data-metrics gap="md" aria-busy={scorecard === null}>
					<Stack gap="xs">
						<dt class="text-meta">{t('scorecard.safety_score')}</dt>
						<dd>
							{#if scorecard === null}
								<span class="text-metric text-muted-foreground tabular-nums">—</span>
							{:else}
								<Badge
									variant={scorecard.safetyScore >= 85 ? 'success' : 'warning'}
									class="w-fit tabular-nums"
								>
									{scorecard.safetyScore} / 100
								</Badge>
							{/if}
						</dd>
					</Stack>
					<Stack gap="xs">
						<dt class="text-meta">{t('scorecard.completed_routes')}</dt>
						<dd class="text-metric tabular-nums">
							{scorecard === null ? '—' : scorecard.completedRoutes}
						</dd>
					</Stack>
					<Stack gap="xs">
						<dt class="text-meta">{t('scorecard.total_distance')}</dt>
						<dd class="text-metric tabular-nums">
							{scorecard === null ? '—' : `${scorecard.totalDistanceKm} km`}
						</dd>
					</Stack>
					<Stack gap="xs">
						<dt class="text-meta">{t('scorecard.overspeeds')}</dt>
						<dd class="text-metric tabular-nums">
							{scorecard === null ? '—' : scorecard.overspeedCount}
						</dd>
					</Stack>
					<Stack gap="xs">
						<dt class="text-meta">{t('scorecard.incidents')}</dt>
						<dd class="text-metric tabular-nums">
							{scorecard === null ? '—' : scorecard.incidentCount}
						</dd>
					</Stack>
					<Stack gap="xs">
						<dt class="text-meta">{t('tco.avg_efficiency')}</dt>
						<dd class="text-metric tabular-nums">
							{scorecard?.avgKmPerLiter ? `${scorecard.avgKmPerLiter} km/L` : '—'}
						</dd>
					</Stack>
				</Grid>
			</Surface>
		</Section>
	{/if}
</RecordForm>
