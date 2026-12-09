<script lang="ts">
	import type { CustomFieldView, PlainTime } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		FieldControl,
		Icon,
		Input,
		Table,
		TimeInput,
		type Point,
		type UiContext
	} from '@norbital-ai/ui';
	import { Grid, Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import { parsePlainTime } from '../../../lib/geo.js';
	import PointMap from '../../../lib/point-map.svelte';
	import WaypointStatus from './waypoint-status.svelte';

	type WaypointRow = NonNullable<CustomFieldView<'route_waypoints'>['value']>[number];
	type StopStatus = WaypointRow['status'];
	type DisplayStopRow = {
		readonly id: string;
		readonly index: number;
		readonly name: string;
		readonly coords: string;
		readonly eta: string;
		readonly arrived_at: string;
		readonly status: StopStatus;
	};

	let {
		ctx,
		view
	}: {
		ctx: UiContext & Partial<Pick<PageContext, 't'>>;
		view: CustomFieldView<'route_waypoints'>;
	} = $props();

	const uid = $props.id();
	const t = (key: Parameters<PageContext['t']>[0], values?: Record<string, string | number>) =>
		ctx.t ? ctx.t(key, values) : key;
	const stops = $derived<readonly WaypointRow[]>(view.value ?? []);
	const compact = $derived(view.mode === 'show' && view.dense === true);
	const arrivedCount = $derived(stops.filter((s) => s.status === 'arrived').length);
	const stopRows = $derived<readonly DisplayStopRow[]>(
		stops.map((stop, idx) => ({
			id: `stop-${idx}`,
			index: idx + 1,
			name: stop.name,
			coords: `${stop.lat.toFixed(4)}, ${stop.lng.toFixed(4)}`,
			eta: stop.eta ?? '—',
			arrived_at: stop.status === 'arrived' ? (stop.arrived_at ?? '—') : '—',
			status: stop.status
		}))
	);

	function badgeVariant(status: WaypointRow['status']): 'default' | 'outline' {
		if (status === 'arrived') return 'default';
		return 'outline';
	}

	function statusLabel(status: WaypointRow['status']): string {
		if (status === 'arrived') return t('waypoints.status.arrived');
		if (status === 'skipped') return t('waypoints.status.skipped');
		return t('waypoints.status.pending');
	}

	function updateStopBase(
		index: number,
		patch: {
			readonly name?: string;
			readonly lat?: number;
			readonly lng?: number;
			readonly eta?: PlainTime | null;
		}
	): void {
		if (view.mode !== 'edit') return;
		const next = stops.map((stop, i): WaypointRow => {
			if (i !== index) return stop;
			const base = {
				name: patch.name ?? stop.name,
				lat: patch.lat ?? stop.lat,
				lng: patch.lng ?? stop.lng,
				...(patch.eta !== undefined
					? patch.eta !== null
						? { eta: patch.eta }
						: {}
					: stop.eta != null
						? { eta: stop.eta }
						: {})
			};
			if (stop.status === 'arrived') {
				return {
					...base,
					status: 'arrived',
					...(stop.arrived_at != null ? { arrived_at: stop.arrived_at } : {})
				};
			}
			return { ...base, status: stop.status };
		});
		view.on_change(next);
	}

	function updateStopStatus(index: number, status: StopStatus): void {
		if (view.mode !== 'edit') return;
		const next = stops.map((stop, i): WaypointRow => {
			if (i !== index) return stop;
			const base = {
				name: stop.name,
				lat: stop.lat,
				lng: stop.lng,
				...(stop.eta != null ? { eta: stop.eta } : {})
			};
			if (status === 'arrived') {
				return {
					...base,
					status: 'arrived',
					...(stop.status === 'arrived' && stop.arrived_at != null
						? { arrived_at: stop.arrived_at }
						: {})
				};
			}
			return { ...base, status };
		});
		view.on_change(next);
	}

	function updateStopArrivedAt(index: number, arrivedAt: PlainTime | null): void {
		if (view.mode !== 'edit') return;
		const next = stops.map((stop, i): WaypointRow => {
			if (i !== index || stop.status !== 'arrived') return stop;
			return {
				name: stop.name,
				lat: stop.lat,
				lng: stop.lng,
				...(stop.eta != null ? { eta: stop.eta } : {}),
				status: 'arrived',
				...(arrivedAt !== null ? { arrived_at: arrivedAt } : {})
			};
		});
		view.on_change(next);
	}

	function addStop({ lat, lng }: Point): void {
		if (view.mode !== 'edit') return;
		view.on_change([...stops, { name: '', lat, lng, status: 'pending' as const }]);
	}

	function removeStop(index: number): void {
		if (view.mode !== 'edit') return;
		view.on_change(stops.filter((_, i) => i !== index));
	}
</script>

{#snippet statusCell({ row }: { row: DisplayStopRow })}
	<Badge variant={badgeVariant(row.status)}>
		{statusLabel(row.status)}
	</Badge>
{/snippet}

{#if view.mode === 'edit'}
	<Stack gap="sm">
		<PointMap
			{ctx}
			key="route-waypoints"
			line={stops}
			pins={stops.map(({ name, lat, lng }, index) => ({
				id: String(index),
				lat,
				lng,
				badge: String(index + 1),
				...(name === '' ? {} : { label: name })
			}))}
			on_place={view.disabled ? undefined : addStop}
		/>
		{#if !view.disabled}<p class="text-meta">{t('waypoints.place_hint')}</p>{/if}
		{#if stops.length === 0}
			<p class="text-meta">{t('waypoints.empty')}</p>
		{:else}
			{#each stops as stop, idx (idx)}
				<Surface tone="subtle" padding="sm" radius="control">
					<Stack gap="sm">
						<Inline justify="between" align="center" gap="sm">
							<span class="text-overline">{t('waypoints.stop_index', { index: idx + 1 })}</span>
							<Button variant="ghost" disabled={view.disabled} onclick={() => removeStop(idx)}>
								<Icon name="lucide:trash-2" class="size-3.5" />
								{t('waypoints.remove')}
							</Button>
						</Inline>
						<Grid minimum="compact" gap="sm">
							<FieldControl id={`${uid}-name-${idx}`} label={t('waypoints.col_stop')}>
								<Input
									id={`${uid}-name-${idx}`}
									value={stop.name}
									disabled={view.disabled}
									oninput={(e) => updateStopBase(idx, { name: e.currentTarget.value })}
								/>
							</FieldControl>
							<FieldControl id={`${uid}-lat-${idx}`} label={t('waypoints.col_lat')}>
								<Input
									id={`${uid}-lat-${idx}`}
									type="number"
									min="-90"
									max="90"
									step="0.0001"
									value={String(stop.lat)}
									disabled={view.disabled}
									oninput={(e) => {
										const raw = e.currentTarget.value.trim();
										if (raw === '') return;
										const n = Number(raw);
										if (Number.isFinite(n) && n >= -90 && n <= 90) updateStopBase(idx, { lat: n });
									}}
								/>
							</FieldControl>
							<FieldControl id={`${uid}-lng-${idx}`} label={t('waypoints.col_lng')}>
								<Input
									id={`${uid}-lng-${idx}`}
									type="number"
									min="-180"
									max="180"
									step="0.0001"
									value={String(stop.lng)}
									disabled={view.disabled}
									oninput={(e) => {
										const raw = e.currentTarget.value.trim();
										if (raw === '') return;
										const n = Number(raw);
										if (Number.isFinite(n) && n >= -180 && n <= 180)
											updateStopBase(idx, { lng: n });
									}}
								/>
							</FieldControl>
							<FieldControl id={`${uid}-eta-${idx}`} label={t('waypoints.col_eta')}>
								<TimeInput
									{ctx}
									of="time"
									id={`${uid}-eta-${idx}`}
									value={stop.eta ?? null}
									disabled={view.disabled}
									on_change={(next: string | null) =>
										updateStopBase(idx, { eta: parsePlainTime(next) })}
								/>
							</FieldControl>
							{#if stop.status === 'arrived'}
								<FieldControl id={`${uid}-arrived-${idx}`} label={t('waypoints.col_arrived_at')}>
									<TimeInput
										{ctx}
										of="time"
										id={`${uid}-arrived-${idx}`}
										value={stop.arrived_at ?? null}
										disabled={view.disabled}
										on_change={(next: string | null) =>
											updateStopArrivedAt(idx, parsePlainTime(next))}
									/>
								</FieldControl>
							{/if}
							<FieldControl id={`${uid}-status-${idx}`} label={t('waypoints.col_status')} readonly>
								<WaypointStatus
									value={stop.status}
									disabled={view.disabled}
									labelled_by={`${uid}-status-${idx}-label`}
									label_of={statusLabel}
									on_change={(status) => updateStopStatus(idx, status)}
								/>
							</FieldControl>
						</Grid>
					</Stack>
				</Surface>
			{/each}
		{/if}
		<Inline>
			<Button
				variant="outline"
				disabled={view.disabled}
				onclick={() => addStop({ lat: 1.3521, lng: 103.8198 })}
			>
				<Icon name="lucide:plus" class="size-3.5" />
				{t('waypoints.add')}
			</Button>
		</Inline>
	</Stack>
{:else if stops.length === 0}
	<span class="text-meta">{t('waypoints.empty')}</span>
{:else if compact}
	<span class="text-label">
		{t('waypoints.compact_summary', { arrived: arrivedCount, total: stops.length })}
	</span>
{:else}
	<Table
		{ctx}
		of={stopRows}
		key="route-waypoints"
		controlled
		embedded
		toolbar={false}
		columns={[
			{ field: 'index', label: '#', kind: { kind: 'int' }, align: 'end' },
			{ field: 'name', label: t('waypoints.col_stop'), kind: { kind: 'text' } },
			{ field: 'coords', label: t('waypoints.col_coords'), kind: { kind: 'text' } },
			{ field: 'eta', label: t('waypoints.col_eta'), kind: { kind: 'text' } },
			{ field: 'arrived_at', label: t('waypoints.col_arrived_at'), kind: { kind: 'text' } },
			{
				field: 'status',
				label: t('waypoints.col_status'),
				kind: { kind: 'text' },
				cell: statusCell
			}
		]}
	/>
{/if}
