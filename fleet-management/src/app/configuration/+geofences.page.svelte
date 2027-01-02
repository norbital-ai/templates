<script lang="ts">
	import type { Id, Row } from '@norbital-ai/fuselage';
	import type { AppPageContext, PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		Icon,
		Map,
		Surface,
		Table,
		type MapOverlay,
		type MapRoute
	} from '@norbital-ai/ui';
	import { AppShell, Bound, Cluster, Split, Stack } from '@norbital-ai/ui/layout';
	import type { GeoPoint } from '../../service/geo/+service.ts';

	let { ctx }: { ctx: AppPageContext<'configuration', 'geofences'> } = $props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);

	let selectedId = $state<Id<'geofences'> | null>(null);
	let pane = $state<0 | 1>(0);

	const geofencesQuery = ctx.query.geofences({
		name: 'default',
		order_by: { code: 'asc' },
		// fuselage-check:allow page-read-limit -- the map draws every zone a trip is checked against, up to that ceiling
		limit: 1_000,
		omit: ['speed_limit_kmh', 'max_idle_minutes', 'alert_on_enter', 'alert_on_exit', 'notes']
	});

	const zones = $derived(geofencesQuery.current?.rows ?? []);
	const selectedZone = $derived(
		selectedId === null ? undefined : zones.find((z) => z.id === selectedId)
	);

	function zoneColor(zoneType: Row<'geofences'>['zone_type']): string {
		switch (zoneType) {
			case 'depot':
				return 'var(--brand)';
			case 'job_site':
				return 'var(--warning)';
			case 'customer':
				return 'var(--success)';
			case 'corridor':
				return 'var(--info)';
			case 'restricted':
				return 'var(--destructive)';
		}
	}

	function circleRing(center: GeoPoint, radiusM: number, segments = 24): readonly GeoPoint[] {
		const latRad = (center.lat * Math.PI) / 180;
		const dLat = radiusM / 111_320;
		const dLng = radiusM / (111_320 * Math.max(0.1, Math.cos(latRad)));
		const pts: GeoPoint[] = [];
		for (let i = 0; i <= segments; i++) {
			const angle = (2 * Math.PI * i) / segments;
			pts.push({
				lat: center.lat + dLat * Math.sin(angle),
				lng: center.lng + dLng * Math.cos(angle)
			});
		}
		return pts;
	}

	const mapRoutes = $derived.by((): readonly MapRoute[] => {
		const shown = selectedZone ? [selectedZone] : zones;
		return shown.flatMap((z): MapRoute[] => {
			const first = z.boundary?.[0];
			const pts: readonly GeoPoint[] =
				z.shape === 'polygon' && z.boundary != null && z.boundary.length >= 3 && first !== undefined
					? [...z.boundary, first]
					: circleRing(z.center, z.radius_m);
			if (pts.length < 2) return [];
			return [
				{
					id: z.id,
					label: z.name,
					color: zoneColor(z.zone_type),
					dashed: !z.active,
					points: pts
				}
			];
		});
	});

	const mapOverlays = $derived.by((): readonly MapOverlay[] =>
		selectedZone
			? [{ lat: selectedZone.center.lat, lng: selectedZone.center.lng, text: selectedZone.name }]
			: []
	);

	function toggle(id: Id<'geofences'>): void {
		selectedId = selectedId === id ? null : id;
	}

	function selectOnMap(id: string): void {
		const zone = zones.find((candidate) => candidate.id === id);
		if (zone !== undefined) toggle(zone.id);
	}
</script>

{#snippet geofenceTable()}
	<Table
		{ctx}
		landmark="zones"
		of="geofences"
		key="config-geofences"
		order_by={{ code: 'asc' }}
		on_open={(row) => toggle(row.id)}
		row_class={(row) => (selectedId === row.id ? 'bg-accent' : undefined)}
		actions={[
			{
				label: t('geofences.open_zone'),
				run: (row) => ctx.open('geofences', row.id)
			}
		]}
		toolbar={{ title: t('app.configuration.geofences_list_title') }}
		columns={[
			'code',
			'name',
			'zone_type',
			'shape',
			'radius_m',
			'speed_limit_kmh',
			'max_idle_minutes',
			'active'
		]}
	/>
{/snippet}

{#snippet geofenceMap()}
	<Map
		{ctx}
		of="geofences"
		at="center"
		label="name"
		status="zone_type"
		badge="radius_m"
		fields={['code', 'shape', 'speed_limit_kmh', 'active']}
		labels="always"
		plan={false}
		lasso={false}
		limit={1_000}
		routes={mapRoutes}
		overlays={mapOverlays}
		on_open={selectOnMap}
		{...selectedId !== null ? { where: { id: { eq: selectedId } } } : {}}
		toolbar={{
			title: t('app.configuration.geofences_map_title'),
			new: false
		}}
	/>
{/snippet}

<AppShell
	variant="full"
	icon="lucide:radar"
	title={t('app.configuration.page_geofences')}
	description={t('app.configuration.geofences_description')}
>
	<Stack gap="none" size="fill">
		{#if selectedZone !== undefined}
			<Bound inset class="py-1.5">
				<Surface tone="subtle" padding="xs" radius="control">
					<Cluster justify="between" align="center" gap="xs">
						<Badge variant="info" class="max-w-40 truncate">{selectedZone.name}</Badge>
						<Cluster gap="xs" align="center">
							<Button variant="outline" onclick={() => ctx.open('geofences', selectedZone.id)}>
								{t('geofences.open_zone')}
							</Button>
							<Button
								variant="outline"
								class="@[40rem]:hidden"
								onclick={() => (pane = pane === 0 ? 1 : 0)}
							>
								<Icon name={pane === 0 ? 'lucide:map-pin' : 'lucide:list'} class="size-3.5" />
								{pane === 0 ? t('geofences.show_on_map') : t('geofences.show_list')}
							</Button>
							<Button variant="ghost" onclick={() => (selectedId = null)}>
								{t('geofences.show_all')}
							</Button>
						</Cluster>
					</Cluster>
				</Surface>
			</Bound>
		{/if}
		<Split
			bind:active={pane}
			size="fill"
			ratio="wide"
			collapse="switch"
			start={geofenceTable}
			end={geofenceMap}
			switch_labels={[
				t('app.configuration.geofences_list_title'),
				t('app.configuration.geofences_map_title')
			]}
			switch_badges={[
				selectedZone !== undefined && pane === 1,
				selectedZone !== undefined && pane === 0
			]}
		/>
	</Stack>
</AppShell>
