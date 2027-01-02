<script lang="ts">
	import type { CustomFieldView } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Accordion,
		Button,
		FieldControl,
		Icon,
		Input,
		type Point,
		type UiContext
	} from '@norbital-ai/ui';
	import { Cluster, Grid, Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import { SvelteMap } from 'svelte/reactivity';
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
	const drafts = new SvelteMap<string, string>();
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

	function draftKey(rowKey: number, axis: 'lat' | 'lng'): string {
		return `${rowKey}:${axis}`;
	}

	function coordValue(rowKey: number, axis: 'lat' | 'lng', numeric: number): string {
		return drafts.get(draftKey(rowKey, axis)) ?? String(numeric);
	}

	function handleCoordInput(
		index: number,
		rowKey: number,
		axis: 'lat' | 'lng',
		raw: string,
		min: number,
		max: number
	): void {
		drafts.set(draftKey(rowKey, axis), raw);
		const normalized = raw.trim().replace(',', '.');
		if (normalized === '' || normalized === '-' || normalized === '.' || normalized === '-.') {
			return;
		}
		const n = Number(normalized);
		if (Number.isFinite(n) && n >= min && n <= max) {
			updateVertex(index, axis === 'lat' ? { lat: n } : { lng: n });
		}
	}

	function clearCoordDraft(rowKey: number, axis: 'lat' | 'lng'): void {
		drafts.delete(draftKey(rowKey, axis));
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
		const key = rowKeys[index];
		if (key !== undefined) {
			drafts.delete(draftKey(key, 'lat'));
			drafts.delete(draftKey(key, 'lng'));
		}
		rowKeys = rowKeys.filter((_, i) => i !== index);
		view.on_change(vertices.filter((_, i) => i !== index));
	}

	function undoVertex(): void {
		if (vertices.length === 0) return;
		removeVertex(vertices.length - 1);
	}

	function clearVertices(): void {
		if (view.mode !== 'edit' || vertices.length === 0) return;
		drafts.clear();
		rowKeys = [];
		view.on_change([]);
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
		<Cluster justify="between" align="center" gap="xs">
			<span class="text-meta tabular-nums">
				{vertices.length === 0
					? t('boundary.empty')
					: t('boundary.vertex_count', { count: vertices.length })}
				{#if !view.disabled}
					· {t('boundary.place_hint')}
				{/if}
			</span>
			{#if !view.disabled}
				<Cluster gap="xs" align="center">
					<Button variant="outline" disabled={vertices.length === 0} onclick={undoVertex}>
						<Icon name="lucide:undo-2" class="size-3.5" />
						{t('boundary.undo_vertex')}
					</Button>
					<Button variant="ghost" disabled={vertices.length === 0} onclick={clearVertices}>
						<Icon name="lucide:trash-2" class="size-3.5" />
						{t('boundary.clear_vertices')}
					</Button>
				</Cluster>
			{/if}
		</Cluster>

		<Accordion.Root type="single">
			<Accordion.Item value="manual">
				<Accordion.Trigger>
					<Inline gap="xs" align="center">
						<span>{t('boundary.edit_manually')}</span>
						{#if vertices.length > 0}
							<span class="text-meta tabular-nums">
								({t('boundary.vertex_count', { count: vertices.length })})
							</span>
						{/if}
					</Inline>
				</Accordion.Trigger>
				<Accordion.Content>
					<Stack gap="sm">
						{#if vertices.length === 0}
							<p class="text-meta">{t('boundary.empty')}</p>
						{:else}
							{#each vertices as v, idx (rowKeys[idx] ?? idx)}
								{@const rk = rowKeys[idx] ?? idx}
								<Surface tone="subtle" padding="sm" radius="control">
									<Grid minimum="compact" gap="sm">
										<FieldControl
											id={`${uid}-lat-${rk}`}
											label={t('boundary.vertex_lat', { index: idx + 1 })}
										>
											<Input
												id={`${uid}-lat-${rk}`}
												type="text"
												inputmode="text"
												autocapitalize="none"
												autocorrect="off"
												spellcheck={false}
												enterkeyhint="next"
												value={coordValue(rk, 'lat', v.lat)}
												disabled={view.disabled}
												oninput={(e) =>
													handleCoordInput(idx, rk, 'lat', e.currentTarget.value, -90, 90)}
												onblur={() => clearCoordDraft(rk, 'lat')}
											/>
										</FieldControl>
										<FieldControl
											id={`${uid}-lng-${rk}`}
											label={t('boundary.vertex_lng', { index: idx + 1 })}
										>
											<Input
												id={`${uid}-lng-${rk}`}
												type="text"
												inputmode="text"
												autocapitalize="none"
												autocorrect="off"
												spellcheck={false}
												enterkeyhint="done"
												value={coordValue(rk, 'lng', v.lng)}
												disabled={view.disabled}
												oninput={(e) =>
													handleCoordInput(idx, rk, 'lng', e.currentTarget.value, -180, 180)}
												onblur={() => clearCoordDraft(rk, 'lng')}
											/>
										</FieldControl>
										<Inline align="end">
											<Button
												variant="ghost"
												disabled={view.disabled}
												onclick={() => removeVertex(idx)}
											>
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
				</Accordion.Content>
			</Accordion.Item>
		</Accordion.Root>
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
