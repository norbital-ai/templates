<script lang="ts">
	import type { CustomFieldView } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Badge, type UiContext } from '@norbital-ai/ui';
	import { Cluster, Stack } from '@norbital-ai/ui/layout';
	import { computeTrackDistanceKm } from '../../../service/geo/+service.ts';
	import PointMap from '../../../lib/point-map.svelte';

	type Point = NonNullable<CustomFieldView<'route_track'>['value']>[number];

	let {
		ctx,
		view
	}: {
		ctx: UiContext & Partial<Pick<PageContext, 't'>>;
		view: CustomFieldView<'route_track'>;
	} = $props();

	const t = (key: Parameters<PageContext['t']>[0], values?: Record<string, string | number>) =>
		ctx.t ? ctx.t(key, values) : key;
	const points = $derived<readonly Point[]>(view.value ?? []);
	const compact = $derived(view.mode === 'show' && view.dense === true);
	const distanceKm = $derived(computeTrackDistanceKm(points));
	const peakSpeed = $derived(points.reduce((max, p) => (p.speed_kmh > max ? p.speed_kmh : max), 0));
	const ends = $derived(
		[
			{ id: 'start', badge: 'A', label: t('track.start'), point: points[0] },
			{ id: 'end', badge: 'B', label: t('track.end'), point: points[points.length - 1] }
		].flatMap(({ point, ...pin }) =>
			point === undefined ? [] : [{ ...pin, lat: point.lat, lng: point.lng }]
		)
	);
</script>

{#if points.length === 0}
	<span class="text-meta">{t('track.empty')}</span>
{:else if compact}
	<span class="text-sm tabular-nums">
		{t('track.compact_summary', { count: points.length, distance: distanceKm })}
	</span>
{:else}
	<Stack gap="sm">
		<Cluster align="center" gap="xs">
			<Badge variant="outline">
				{t('track.points_badge', { count: points.length })}
			</Badge>
			<Badge variant="outline">
				{t('track.distance_badge', { distance: distanceKm })}
			</Badge>
			<Badge variant="outline">
				{t('track.peak_badge', { speed: peakSpeed.toFixed(1) })}
			</Badge>
		</Cluster>
		<PointMap {ctx} key="route-track" line={points} pins={ends} />
	</Stack>
{/if}
