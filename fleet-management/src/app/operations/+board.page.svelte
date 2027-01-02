<script lang="ts">
	import type { Instant, ListRow } from '@norbital-ai/fuselage';
	import type { AppPageContext, PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		EmptyState,
		Icon,
		Map,
		RecordShell,
		SegmentedControl,
		Sheet,
		Show,
		Surface,
		photon_geocoder,
		toast,
		type MapPin,
		type MapRoute,
		type Point
	} from '@norbital-ai/ui';
	import { async_action } from '@norbital-ai/ui/effect';
	import { AppShell, Bound, Cluster, Inline, Split, Stack } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import {
		open_alerts,
		open_routes,
		open_stops,
		queued_count,
		route_color,
		select_alert,
		select_route,
		select_stop,
		unrouted_stops,
		type BoardSelection
	} from '../../lib/board.ts';
	import LivePanel from './live-panel.svelte';
	import PlanPanel from './plan-panel.svelte';

	let { ctx }: { ctx: AppPageContext<'operations', 'board'> } = $props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const opsCtx = $derived(ctx.for('fleet_operations', 'fleet_configuration'));

	let mode = $state<'live' | 'plan'>('live');
	let pane = $state<0 | 1>(0);
	let liveTab = $state('routes');
	let selection = $state<BoardSelection | null>(null);
	let lastEtaRefresh = $state<{
		readonly at: Instant;
		readonly usedGoogle: boolean;
	} | null>(null);

	const routesRead = $derived(open_routes(ctx));
	const stopsRead = $derived(open_stops(ctx));
	const queueRead = $derived(mode === 'plan' ? unrouted_stops(ctx) : null);
	const queueCountRead = $derived(mode === 'live' && opsCtx !== null ? queued_count(ctx) : null);
	const alertsRead = $derived(mode === 'live' ? open_alerts(ctx) : null);

	const routes = $derived(routesRead.current?.rows ?? []);
	const stops = $derived(stopsRead.current?.rows ?? []);
	const queue = $derived(queueRead?.current?.rows ?? []);
	const queued = $derived(
		mode === 'plan' ? (queueRead?.current?.total ?? 0) : (queueCountRead?.current?.count ?? 0)
	);
	const alerts = $derived(alertsRead?.current?.rows ?? []);
	const activeError = $derived(
		routesRead.error ??
			stopsRead.error ??
			(mode === 'plan' ? queueRead?.error : alertsRead?.error) ??
			null
	);

	let manualAdd = $state(false);
	let placed = $state<Point | null>(null);
	const reversePlace = async_action((point: Point) => {
		const reverse = ctx.ui.kinds.geocoder?.reverse ?? photon_geocoder.reverse;
		const found: Effect.Effect<string | null, unknown> = reverse(point);
		return found.pipe(
			Effect.timeout('2 seconds'),
			Effect.tapCause((cause) => Effect.logWarning('Address lookup failed', cause)),
			Effect.catch(() => Effect.succeed(null)),
			Effect.map((address) => ({ location: point, ...(address === null ? {} : { address }) }))
		);
	});
	const adding = $derived<{ readonly location?: Point; readonly address?: string } | null>(
		manualAdd ? {} : reversePlace.phase.status === 'succeeded' ? reversePlace.phase.value : null
	);

	function place(point: Point): void {
		manualAdd = false;
		placed = point;
		reversePlace.run(point);
	}

	function startManualAdd(): void {
		reversePlace.cancel();
		placed = null;
		manualAdd = true;
	}

	function stopAdding(): void {
		reversePlace.cancel();
		placed = null;
		manualAdd = false;
	}

	function openVehicle(id: string): void {
		const route = routes.find((candidate) => candidate.vehicle_id?.id === id);
		if (route === undefined) ctx.open('vehicles', id);
		else {
			liveTab = 'routes';
			selection = select_route(route);
		}
	}

	function runRefreshEta(ops: PageContext<'fleet_operations' | 'fleet_configuration'>) {
		return ops.run('refresh_route_eta', {}).pipe(
			Effect.tap((res) =>
				Effect.sync(() => {
					const observedAt = ops.clock('minute').now;
					lastEtaRefresh = { at: observedAt, usedGoogle: res.used_google_routes };
					toast.info(
						res.used_google_routes
							? t('board.eta_refreshed_google', { count: res.updated_routes })
							: t('board.eta_refreshed_estimate', { count: res.updated_routes })
					);
				})
			)
		);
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

{#snippet etaBadge()}
	{#if mode === 'live' && lastEtaRefresh !== null}
		<Badge variant="outline" class="tabular-nums">
			{lastEtaRefresh.usedGoogle ? t('board.eta_source_google') : t('board.eta_source_estimate')} ·
			<Show {ctx} kind={{ kind: 'instant' }} value={lastEtaRefresh.at} dense />
		</Badge>
	{/if}
{/snippet}

{#snippet vehicleCard({ row }: { row: ListRow<'vehicles'> })}
	{@const speed = Math.round(Number(row.current_speed_kmh))}
	{@const driver = routes.find((route) => route.vehicle_id?.id === row.id)?.driver_id?.full_name}
	<Inline gap="sm" justify="between">
		<span class="min-w-0 truncate text-label">{row.registration_no}</span>
		{#if row.status !== undefined}
			<Badge variant="outline" class="shrink-0">
				{t(`models.vehicles.fields.status.${row.status}`)}
			</Badge>
		{/if}
	</Inline>
	<span class="min-w-0 truncate text-meta">
		{[row.vehicle_name, driver].filter(Boolean).join(' · ')}
	</span>
	{#if row.status === 'en_route' && speed > 0}
		<span class="text-sm tabular-nums">{t('board.speed', { speed })}</span>
	{/if}
{/snippet}

{#snippet map()}
	{#if activeError !== null}
		<EmptyState
			variant="inset"
			tone="danger"
			title={t('board.load_error')}
			hint={activeError.message}
		/>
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
				...(mode === 'live' && lastEtaRefresh !== null ? { trailing: etaBadge } : {}),
				actions:
					opsCtx !== null
						? [
								{
									icon: 'lucide:timer-reset',
									name: t('board.refresh_eta'),
									description: t('board.refresh_eta_desc'),
									run: () => runRefreshEta(opsCtx)
								},
								{
									icon: 'lucide:heart-pulse',
									name: t('board.check_health'),
									description: t('board.check_health_desc'),
									run: () => opsCtx.run('check_fleet_health', {})
								}
							]
						: []
			}}
		/>
	{/if}
{/snippet}

{#snippet panel()}
	{#if mode === 'plan' && opsCtx !== null}
		<PlanPanel
			ctx={opsCtx}
			{routes}
			{stops}
			{queue}
			{queued}
			bind:selection
			on_add={startManualAdd}
			on_dispatched={() => {
				mode = 'live';
				liveTab = 'routes';
				selection = null;
			}}
		/>
	{:else}
		<LivePanel
			{ctx}
			{...opsCtx !== null ? { on_plan: () => (mode = 'plan') } : {}}
			{routes}
			{stops}
			{alerts}
			alertCount={alertsRead?.current?.total ?? 0}
			bind:tab={liveTab}
			bind:selection
		/>
	{/if}
{/snippet}

<AppShell
	variant="full"
	icon="lucide:map-pinned"
	title={t('app.operations.page_board')}
	description={t('app.operations.board_description')}
>
	{#snippet actions()}
		{#if opsCtx !== null}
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
				on_change={(next) => {
					mode = next;
					selection = null;
				}}
				{@attach ctx.ui.landmarks?.anchor('mode')}
			/>
		{/if}
	{/snippet}

	<Stack gap="none" size="fill">
		{#if selection !== null}
			<Bound inset class="py-1.5">
				<Surface tone="subtle" padding="xs" radius="control">
					<Cluster justify="between" align="center" gap="xs">
						<Badge variant="info" class="max-w-40 truncate">{selection.label}</Badge>
						<Cluster gap="xs" align="center">
							<Button
								variant="outline"
								onclick={() => selection !== null && ctx.open(selection.model, selection.id)}
							>
								{t('board.open')}
							</Button>
							<Button
								variant="outline"
								class="@[40rem]:hidden"
								onclick={() => (pane = pane === 0 ? 1 : 0)}
							>
								<Icon name={pane === 0 ? 'lucide:list' : 'lucide:map-pin'} class="size-3.5" />
								{pane === 0 ? t('board.show_list') : t('board.show_on_map')}
							</Button>
							<Button variant="ghost" onclick={() => (selection = null)}>
								{t('board.show_all')}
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
			start={map}
			end={panel}
			switch_labels={[t('board.switch_map'), t(`board.switch_${mode}`)]}
			switch_badges={[selection !== null && pane === 1, selection !== null && pane === 0]}
		/>
	</Stack>
</AppShell>

<Sheet open={adding !== null} on_open_change={(open) => !open && stopAdding()}>
	{#if adding !== null && opsCtx !== null}
		<RecordShell ctx={opsCtx} of="deliveries" mode="create" values={adding} on_done={stopAdding} />
	{/if}
</Sheet>
