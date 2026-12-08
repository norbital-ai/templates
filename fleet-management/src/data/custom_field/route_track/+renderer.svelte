<script lang="ts">
	import type { CustomFieldView } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Badge, Table, type UiContext } from '@norbital-ai/ui';
	import { Cluster, Stack } from '@norbital-ai/ui/layout';
	import { computeTrackDistanceKm } from '../../../lib/geo.js';

	type Point = NonNullable<CustomFieldView<'route_track'>['value']>[number];
	type TrackRow = {
		readonly id: string;
		readonly index: number;
		readonly time: string;
		readonly coords: string;
		readonly speed_kmh: number;
	};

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
	const trackRows = $derived<readonly TrackRow[]>(
		points.map((pt, idx) => ({
			id: `pt-${idx}`,
			index: idx + 1,
			time: pt.at.slice(11, 19),
			coords: `${pt.lat.toFixed(4)}, ${pt.lng.toFixed(4)}`,
			speed_kmh: pt.speed_kmh
		}))
	);
</script>

{#snippet speedCell({ row }: { row: TrackRow })}
	<span class="font-mono text-xs tabular-nums">{row.speed_kmh.toFixed(1)} km/h</span>
{/snippet}

{#if points.length === 0}
	<span class="text-meta">{t('track.empty')}</span>
{:else if compact}
	<span class="text-label tabular-nums">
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
		<Table
			{ctx}
			of={trackRows}
			key="route-track"
			controlled
			embedded
			toolbar={false}
			columns={[
				{ field: 'index', label: '#', kind: { kind: 'int' }, align: 'end' },
				{ field: 'time', label: t('track.col_time'), kind: { kind: 'text' } },
				{ field: 'coords', label: t('waypoints.col_coords'), kind: { kind: 'text' } },
				{
					field: 'speed_kmh',
					label: t('track.col_speed'),
					kind: { kind: 'number' },
					align: 'end',
					cell: speedCell
				}
			]}
		/>
	</Stack>
{/if}
