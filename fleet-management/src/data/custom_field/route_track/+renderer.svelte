<script lang="ts">
	import type { CustomFieldView } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Badge, type UiContext } from '@norbital-ai/ui';
	import { Cluster, Scroll, Stack, Surface } from '@norbital-ai/ui/layout';
	import { computeTrackDistanceKm } from '../../../lib/geo.js';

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
</script>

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
		<Surface tone="card" padding="none" radius="control">
			<Scroll name={t('models.routes.fields.track')} axis="x">
				<table class="w-full text-left text-sm">
					<thead
						class="border-b border-border-subtle bg-surface-subtle text-micro text-muted-foreground"
					>
						<tr>
							<th class="px-3 py-2">#</th>
							<th class="px-3 py-2">{t('track.col_time')}</th>
							<th class="px-3 py-2">{t('waypoints.col_coords')}</th>
							<th class="px-3 py-2 text-right">{t('track.col_speed')}</th>
						</tr>
					</thead>
					<tbody>
						{#each points as pt, idx (idx)}
							<tr class="border-t border-border-subtle">
								<td class="px-3 py-2 text-meta tabular-nums">{idx + 1}</td>
								<td class="px-3 py-2 font-mono text-xs text-muted-foreground tabular-nums">
									{pt.at.slice(11, 19)}
								</td>
								<td class="px-3 py-2 font-mono text-xs text-muted-foreground tabular-nums">
									{pt.lat.toFixed(4)}, {pt.lng.toFixed(4)}
								</td>
								<td class="px-3 py-2 text-right font-mono text-xs tabular-nums">
									{pt.speed_kmh.toFixed(1)} km/h
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</Scroll>
		</Surface>
	</Stack>
{/if}
