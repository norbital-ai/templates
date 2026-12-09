<script lang="ts">
	import type { CustomFieldView } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, FieldControl, Icon, Input, type Point, type UiContext } from '@norbital-ai/ui';
	import { Grid, Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import PointMap from '../../../lib/point-map.svelte';

	type Vertex = NonNullable<CustomFieldView<'geofence_boundary'>['value']>[number];

	let {
		ctx,
		view
	}: {
		ctx: UiContext & Partial<Pick<PageContext, 't'>>;
		view: CustomFieldView<'geofence_boundary'>;
	} = $props();

	const uid = $props.id();
	const t = (key: Parameters<PageContext['t']>[0], values?: Record<string, string | number>) =>
		ctx.t ? ctx.t(key, values) : key;
	const vertices = $derived<readonly Vertex[]>(view.value ?? []);
	const compact = $derived(view.mode === 'show' && view.dense === true);

	// the ring closes on its first corner
	const ring = $derived(vertices.length > 2 ? [...vertices, ...vertices.slice(0, 1)] : vertices);
	const corners = $derived(
		vertices.map(({ lat, lng }, index) => ({
			id: String(index),
			lat,
			lng,
			badge: String(index + 1)
		}))
	);

	function updateVertex(index: number, patch: Partial<Vertex>): void {
		if (view.mode !== 'edit') return;
		view.on_change(vertices.map((v, i) => (i === index ? { ...v, ...patch } : v)));
	}

	function addVertex(point: Point): void {
		if (view.mode !== 'edit') return;
		view.on_change([...vertices, { lat: point.lat, lng: point.lng }]);
	}

	/** A corner to type over, beside the last one. */
	function addTyped(): void {
		const last = vertices[vertices.length - 1];
		addVertex({
			lat: last === undefined ? 1.3206 : Number((last.lat + 0.002).toFixed(5)),
			lng: last?.lng ?? 103.6368
		});
	}

	function removeVertex(index: number): void {
		if (view.mode !== 'edit') return;
		view.on_change(vertices.filter((_, i) => i !== index));
	}
</script>

{#if view.mode === 'edit'}
	<Stack gap="sm">
		<PointMap
			{ctx}
			key="geofence-boundary"
			line={ring}
			pins={corners}
			on_place={view.disabled ? undefined : addVertex}
		/>
		{#if !view.disabled}<p class="text-meta">{t('boundary.place_hint')}</p>{/if}
		{#if vertices.length === 0}
			<p class="text-meta">{t('boundary.empty')}</p>
		{:else}
			{#each vertices as v, idx (idx)}
				<Surface tone="subtle" padding="sm" radius="control">
					<Grid minimum="compact" gap="sm">
						<FieldControl
							id={`${uid}-lat-${idx}`}
							label={t('boundary.vertex_lat', { index: idx + 1 })}
						>
							<Input
								id={`${uid}-lat-${idx}`}
								type="number"
								min="-90"
								max="90"
								step="0.0001"
								value={String(v.lat)}
								disabled={view.disabled}
								oninput={(e) => {
									const n = Number(e.currentTarget.value.trim());
									if (Number.isFinite(n) && n >= -90 && n <= 90) updateVertex(idx, { lat: n });
								}}
							/>
						</FieldControl>
						<FieldControl
							id={`${uid}-lng-${idx}`}
							label={t('boundary.vertex_lng', { index: idx + 1 })}
						>
							<Input
								id={`${uid}-lng-${idx}`}
								type="number"
								min="-180"
								max="180"
								step="0.0001"
								value={String(v.lng)}
								disabled={view.disabled}
								oninput={(e) => {
									const n = Number(e.currentTarget.value.trim());
									if (Number.isFinite(n) && n >= -180 && n <= 180) updateVertex(idx, { lng: n });
								}}
							/>
						</FieldControl>
						<Inline align="end">
							<Button variant="ghost" disabled={view.disabled} onclick={() => removeVertex(idx)}>
								<Icon name="lucide:trash-2" class="size-3.5" />
								{t('waypoints.remove')}
							</Button>
						</Inline>
					</Grid>
				</Surface>
			{/each}
		{/if}
		<Inline>
			<Button variant="outline" disabled={view.disabled} onclick={addTyped}>
				<Icon name="lucide:plus" class="size-3.5" />
				{t('boundary.add_vertex')}
			</Button>
		</Inline>
	</Stack>
{:else if vertices.length === 0}
	<span class="text-meta">{t('boundary.empty')}</span>
{:else if compact}
	<span class="text-label tabular-nums">
		{t('boundary.vertex_count', { count: vertices.length })}
	</span>
{:else}
	<Stack gap="xs">
		<span class="text-meta">{t('boundary.vertex_count', { count: vertices.length })}</span>
		<PointMap {ctx} key="geofence-boundary" line={ring} pins={corners} />
	</Stack>
{/if}
