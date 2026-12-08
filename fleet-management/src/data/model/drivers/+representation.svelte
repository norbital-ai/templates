<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Column, Grid, Stack, Surface } from '@norbital-ai/ui/layout';
	import { Badge, Field, RecordForm, type RecordView, Section } from '@norbital-ai/ui';
	import { computeDriverScorecard } from '../../../lib/analytics.js';

	let { view, ctx }: { view: RecordView<'drivers'>; ctx: PageContext } = $props();
	const t = ctx.t;
	const record = $derived(view.mode !== 'create' ? view.record : null);

	const scoreQuery = $derived(
		record === null
			? null
			: ctx.query({
					routes: {
						where: { driver_id: { eq: record.id } },
						fields: ['status', 'actual_distance_km', 'planned_distance_km'],
						limit: 300
					},
					fleet_alerts: {
						where: { driver_id: { eq: record.id } },
						fields: ['alert_type', 'occurrence_count'],
						limit: 300
					},
					vehicle_logs: {
						where: { driver_id: { eq: record.id } },
						fields: ['kind', 'cost', 'details'],
						limit: 300
					}
				})
	);

	const scorecard = $derived.by(() => {
		const d = scoreQuery?.current;
		if (!d) return null;
		return computeDriverScorecard({
			routes: d.routes.rows,
			alerts: d.fleet_alerts.rows,
			logs: d.vehicle_logs.rows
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
