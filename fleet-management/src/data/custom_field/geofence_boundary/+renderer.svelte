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

	let nextKey = 1;
	let rowKeys = $state<number[]>([]);
	$effect(() => {
		const targetLen = vertices.length;
		if (rowKeys.length < targetLen) {
			const extra = Array.from({ length: targetLen - rowKeys.length }, () => nextKey++);
			rowKeys = [...rowKeys, ...extra];
		} else if (rowKeys.length > targetLen) {
			rowKeys = rowKeys.slice(0, targetLen);
		}
	});

	const ring = $derived(vertices.length > 2 ? [...vertices, ...vertices.slice(0, 1)] : vertices);
	const corners = $derived(
		vertices.map(({ lat, lng }, index) => ({
			id: String(index),
			lat,
			lng,
			badge: String(index + 1)
		}))
	);

	function rowCenter(): Point | null {
		const candidate = view.row?.['center'];
		if (
			candidate !== null &&
			typeof candidate === 'object' &&
			'lat' in candidate &&
			'lng' in candidate &&
			typeof candidate.lat === 'number' &&
			typeof candidate.lng === 'number' &&
			Number.isFinite(candidate.lat) &&
			Number.isFinite(candidate.lng)
		) {
			return { lat: candidate.lat, lng: candidate.lng };
		}
		return null;
	}

	function updateVertex(index: number, patch: Partial<Vertex>): void {
		if (view.mode !== 'edit') return;
		view.on_change(vertices.map((v, i) => (i === index ? { ...v, ...patch } : v)));
	}

	function addVertex(point: Point): void {
		if (view.mode !== 'edit') return;
		rowKeys = [...rowKeys, nextKey++];
		view.on_change([...vertices, { lat: point.lat, lng: point.lng }]);
	}

	function addTyped(): void {
		const last = vertices[vertices.length - 1];
		const base = last ?? rowCenter() ?? { lat: 0, lng: 0 };
		addVertex({
			lat: last === undefined ? base.lat : Number(Math.min(90, base.lat + 0.002).toFixed(5)),
			lng: base.lng
		});
	}

	function removeVertex(index: number): void {
		if (view.mode !== 'edit') return;
		rowKeys = rowKeys.filter((_, i) => i !== index);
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
			{#each vertices as v, idx (rowKeys[idx] ?? idx)}
				<Surface tone="subtle" padding="sm" radius="control">
					<Grid minimum="compact" gap="sm">
						<FieldControl
							id={`${uid}-lat-${rowKeys[idx] ?? idx}`}
							label={t('boundary.vertex_lat', { index: idx + 1 })}
						>
							<Input
								id={`${uid}-lat-${rowKeys[idx] ?? idx}`}
								type="number"
								inputmode="decimal"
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
							id={`${uid}-lng-${rowKeys[idx] ?? idx}`}
							label={t('boundary.vertex_lng', { index: idx + 1 })}
						>
							<Input
								id={`${uid}-lng-${rowKeys[idx] ?? idx}`}
								type="number"
								inputmode="decimal"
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
								{t('boundary.remove_vertex')}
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
	<span class="text-sm tabular-nums">
		{t('boundary.vertex_count', { count: vertices.length })}
	</span>
{:else}
	<Stack gap="xs">
		<span class="text-meta tabular-nums">
			{t('boundary.vertex_count', { count: vertices.length })}
		</span>
		<PointMap {ctx} key="geofence-boundary" line={ring} pins={corners} />
	</Stack>
{/if}
