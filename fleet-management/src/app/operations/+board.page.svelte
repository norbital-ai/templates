<script lang="ts">
	import type { ListRow } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		EmptyState,
		Map,
		RecordShell,
		SegmentedControl,
		Sheet,
		open_record,
		photon_geocoder,
		type MapPin,
		type MapRoute,
		type Point
	} from '@norbital-ai/ui';
	import { fork } from '@norbital-ai/ui/effect';
	import { AppShell, Inline, Split } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import {
		open_alerts,
		open_routes,
		open_stops,
		route_color,
		select_alert,
		select_route,
		select_stop,
		unrouted_stops,
		type BoardSelection
	} from './board.js';
	import LivePanel from './live-panel.svelte';
	import PlanPanel from './plan-panel.svelte';

	let { ctx }: { ctx: PageContext } = $props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);

	const may = $derived({
		plan:
			ctx.catalog?.deliveries?.create !== undefined && ctx.catalog?.routes?.create !== undefined,
		refresh: ctx.catalog?.routes?.update !== undefined,
		check: ctx.catalog?.vehicles?.update !== undefined
	});

	let mode = $state<'live' | 'plan'>('live');
	let liveTab = $state('routes');
	let selection = $state<BoardSelection | null>(null);

	const routesRead = $derived(open_routes(ctx));
	const stopsRead = $derived(open_stops(ctx));
	const queueRead = $derived(unrouted_stops(ctx));
	const alertsRead = $derived(open_alerts(ctx));
	const routes = $derived(routesRead.current?.rows ?? []);
	const stops = $derived(stopsRead.current?.rows ?? []);
	const queue = $derived(queueRead.current?.rows ?? []);
	const queued = $derived(queueRead.current?.total ?? 0);
	const alerts = $derived(alertsRead.current?.rows ?? []);

	// the stop being added: where the map was clicked, and its address once looked up
	let placed = $state<Point | null>(null);
	let adding = $state<{ readonly location?: Point; readonly address?: string } | null>(null);

	function place(point: Point): void {
		placed = point;
		const reverse = ctx.ui.kinds.geocoder?.reverse ?? photon_geocoder.reverse;
		const found: Effect.Effect<string | null, unknown> = reverse(point);
		fork(
			found.pipe(
				// a slow lookup never holds the stop up: its address can be typed
				Effect.timeout('2 seconds'),
				Effect.tapCause((cause) => Effect.logWarning('Address lookup failed', cause)),
				Effect.catch(() => Effect.succeed(null)),
				Effect.tap((address) =>
					Effect.sync(() => {
						adding = { location: point, ...(address === null ? {} : { address }) };
					})
				)
			)
		);
	}

	function stopAdding(): void {
		placed = null;
		adding = null;
	}

	/** A vehicle on an open route selects the route; any other opens its record. */
	function openVehicle(id: string): void {
		const route = routes.find((candidate) => candidate.vehicle_id?.id === id);
		if (route === undefined) open_record('vehicles', id);
		else {
			liveTab = 'routes';
			selection = select_route(route);
		}
	}

	const vehiclesShown = $derived(
		selection === null
			? { last_location: { is_null: false } }
			: {
					last_location: { is_null: false },
					id: { in: selection.vehicle_id === null ? [] : [selection.vehicle_id] }
				}
	);

	const lines = $derived(
		routes.flatMap((route): MapRoute[] => {
			if (selection !== null && selection.route_id !== route.id) return [];
			const left = stops.filter(
				(stop) =>
					stop.route_id?.id === route.id && ['pending', 'en_route', 'arrived'].includes(stop.status)
			);
			const from =
				(route.status === 'planned' ? null : route.vehicle_id?.last_location) ??
				route.origin_location;
			return [
				{
					id: route.id,
					label: route.route_number,
					color: route_color(routes, route),
					dashed: route.status === 'planned',
					points: [
						from,
						...(left.length > 0
							? left.map((stop) => ({
									...stop.location,
									label: stop.consignee_name,
									sequence: stop.stop_sequence
								}))
							: [{ ...route.destination_location, label: route.destination_name }])
					]
				}
			];
		})
	);

	const pins = $derived.by((): MapPin[] => {
		const shown = <R extends { readonly id: string }>(rows: readonly R[]) =>
			selection === null ? rows : rows.filter((row) => row.id === selection?.id);
		if (mode === 'plan')
			return [
				...shown(queue).map((stop) => ({
					id: stop.id,
					...stop.location,
					label: stop.consignee_name,
					color: 'var(--warning)',
					on_click: () => (selection = select_stop(stop, undefined))
				})),
				...(placed === null ? [] : [{ id: 'placed', ...placed, badge: '+' }])
			];
		return shown(alerts).flatMap((alert): MapPin[] =>
			alert.location === null
				? []
				: [
						{
							id: alert.id,
							...alert.location,
							badge: '!',
							label: t(`models.fleet_alerts.fields.alert_type.${alert.alert_type}`),
							color: alert.severity === 'critical' ? 'var(--destructive)' : 'var(--warning)',
							on_click: () => {
								liveTab = 'alerts';
								selection = select_alert(alert);
							}
						}
					]
		);
	});

	const overlays = $derived(
		selection?.location == null ? [] : [{ ...selection.location, text: selection.label }]
	);
</script>

{#snippet focus()}
	{#if selection !== null}
		<Badge variant="info">{selection.label}</Badge>
		<Button
			variant="outline"
			onclick={() => selection !== null && open_record(selection.model, selection.id)}
		>
			{t('board.open')}
		</Button>
		<Button variant="ghost" onclick={() => (selection = null)}>{t('board.show_all')}</Button>
	{/if}
{/snippet}

{#snippet vehicleCard({ row }: { row: ListRow<'vehicles'> })}
	{@const speed = Math.round(Number(row.current_speed_kmh))}
	{@const driver = routes.find((route) => route.vehicle_id?.id === row.id)?.driver_id?.full_name}
	<Inline gap="sm" justify="between">
		<span class="min-w-0 truncate text-label">{row.registration_no}</span>
		<Badge variant="outline">{t(`models.vehicles.fields.status.${row.status}`)}</Badge>
	</Inline>
	<span class="text-meta">{[row.vehicle_name, driver].filter(Boolean).join(' · ')}</span>
	<!-- a parked vehicle has no speed to tell, and one that has gone silent only its last -->
	{#if row.status === 'en_route' && speed > 0}
		<span class="text-sm tabular-nums">{t('board.speed', { speed })}</span>
	{/if}
{/snippet}

{#snippet map()}
	{@const failed = routesRead.error ?? stopsRead.error}
	{#if failed}
		<EmptyState variant="inset" tone="danger" title={t('board.load_error')} hint={failed.message} />
	{:else}
		<Map
			{ctx}
			landmark="map"
			of="vehicles"
			at="last_location"
			label="registration_no"
			card={vehicleCard}
			plan={false}
			lasso={false}
			draggable={false}
			where={vehiclesShown}
			routes={lines}
			{pins}
			{overlays}
			on_open={openVehicle}
			{...mode === 'plan' ? { on_place: place } : {}}
			toolbar={{
				title: mode === 'plan' ? t('board.map_plan_title') : t('board.map_live_title'),
				new: false,
				trailing: focus,
				actions: [
					...(may.refresh
						? [
								{
									icon: 'lucide:timer-reset',
									name: t('board.refresh_eta'),
									description: t('board.refresh_eta_desc'),
									run: () => ctx.run('refresh_route_eta', {})
								}
							]
						: []),
					...(may.check
						? [
								{
									icon: 'lucide:heart-pulse',
									name: t('board.check_health'),
									description: t('board.check_health_desc'),
									run: () => ctx.run('check_fleet_health', {})
								}
							]
						: [])
				]
			}}
		/>
	{/if}
{/snippet}

{#snippet panel()}
	{#if mode === 'plan'}
		<PlanPanel
			{ctx}
			{routes}
			{stops}
			{queue}
			{queued}
			bind:selection
			on_add={() => (adding = {})}
			on_dispatched={() => {
				mode = 'live';
				liveTab = 'routes';
				selection = null;
			}}
		/>
	{:else}
		<LivePanel
			{ctx}
			{...may.plan ? { on_plan: () => (mode = 'plan') } : {}}
			{routes}
			{stops}
			{alerts}
			alertCount={alertsRead.current?.total ?? 0}
			bind:tab={liveTab}
			bind:selection
		/>
	{/if}
{/snippet}

<AppShell
	icon="lucide:map-pinned"
	title={t('app.operations.page_board')}
	description={t('app.operations.board_description')}
>
	{#snippet actions()}
		{#if may.plan}
			<SegmentedControl
				label={t('board.mode_label')}
				options={[
					{ value: 'live', label: t('board.mode_live'), icon: 'lucide:eye' },
					{
						value: 'plan',
						label: t('board.mode_plan'),
						icon: 'lucide:pencil-ruler',
						...(queued > 0 ? { count: queued } : {})
					}
				]}
				value={mode}
				on_change={(next) => (mode = next)}
				{@attach ctx.ui.landmarks?.anchor('mode')}
			/>
		{/if}
	{/snippet}

	<Split
		size="fill"
		ratio="wide"
		collapse="switch"
		start={map}
		end={panel}
		switch_labels={[t('board.switch_map'), t(`board.switch_${mode}`)]}
	/>
</AppShell>

<Sheet open={adding !== null} on_open_change={(open) => !open && stopAdding()}>
	{#if adding !== null}
		<RecordShell {ctx} of="deliveries" mode="create" values={adding} on_done={stopAdding} />
	{/if}
</Sheet>
