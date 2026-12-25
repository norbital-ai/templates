<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		EmptyState,
		Icon,
		RecordShell,
		Sheet,
		StateBadge,
		Surface,
		Table,
		Tabs,
		open_record
	} from '@norbital-ai/ui';
	import { Cluster, Inline, Scroll, Stack } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import {
		route_color,
		route_label,
		select_alert,
		select_route,
		select_stop,
		type BoardAlert,
		type BoardRoute,
		type BoardSelection,
		type BoardStop
	} from './board.js';

	let {
		ctx,
		routes,
		stops,
		alerts,
		alertCount,
		on_plan,
		tab = $bindable(),
		selection = $bindable()
	}: {
		ctx: PageContext;
		routes: readonly BoardRoute[];
		stops: readonly BoardStop[];
		alerts: readonly BoardAlert[];
		/** Every open alert; `alerts` holds the latest. */
		alertCount: number;
		on_plan?: () => void;
		tab: string;
		selection: BoardSelection | null;
	} = $props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);

	const mayResolve = $derived(ctx.catalog?.fleet_alerts?.update !== undefined);
	const mayRequeue = $derived(mayResolve && ctx.catalog?.deliveries?.update !== undefined);
	const mayReport = $derived(ctx.catalog?.fleet_alerts?.create !== undefined);
	let reporting = $state(false);

	const SELECTED = 'ring-2 ring-inset ring-brand';
	/** Focuses a row, or clears the focus it had. */
	const toggle = (next: BoardSelection) => {
		selection = selection?.id === next.id ? null : next;
	};
	const rowClass = (row: { readonly id: string }) =>
		selection?.id === row.id ? 'bg-accent' : undefined;
	/** A row focused from the map comes into view. */
	const reveal = (element: Element) => element.scrollIntoView({ block: 'nearest' });

	/** Returns a failed delivery to the unrouted queue and closes the alerts it raised. */
	const requeue = (id: Id<'deliveries'> | null) =>
		Effect.gen(function* () {
			const found =
				id === null
					? null
					: yield* Effect.all(
							{
								deliveries: ctx.query.deliveries({
									name: 'row',
									where: { id: { eq: id }, status: { eq: 'failed' } },
									limit: 1
								}),
								fleet_alerts: ctx.query.fleet_alerts({
									name: 'row',
									where: {
										delivery_id: { eq: id },
										status: { in: ['open', 'acknowledged'] }
									},
									limit: 50,
									omit: ['summary', 'resolution_notes']
								})
							},
							{ concurrency: 'unbounded' }
						);
			const failed = found?.deliveries.rows[0];
			if (found === null || failed === undefined)
				return yield* Effect.fail(new Error(t('board.requeue_none')));
			return yield* ctx.transaction([
				ctx.update.deliveries([{ target: failed, set: { status: 'pending', route_id: null } }]),
				...(found.fleet_alerts.rows.length === 0
					? []
					: [
							ctx.update.fleet_alerts(
								found.fleet_alerts.rows.map((alert) => ({
									target: alert,
									set: {
										status: 'resolved' as const,
										resolution_notes: t('board.requeued_note')
									}
								}))
							)
						])
			]);
		});
</script>

{#snippet routesTab()}
	{#if routes.length === 0}
		<Stack gap="sm" align="center">
			<EmptyState variant="inset" title={t('board.no_routes_title')} />
			{#if on_plan}
				<Button variant="outline" onclick={on_plan}>{t('board.no_routes_hint')}</Button>
			{/if}
		</Stack>
	{:else}
		<Scroll name={t('board.tab_routes')} size="fill">
			<Stack gap="sm">
				{#each routes as route (route.id)}
					{@const own = stops.filter((stop) => stop.route_id?.id === route.id)}
					{@const focused = selection?.id === route.id}
					<Surface padding="sm" class={focused ? SELECTED : undefined}>
						<Stack gap="xs" {@attach focused ? reveal : undefined}>
							<Cluster align="center" justify="between" gap="xs">
								<Button
									variant="ghost"
									aria-pressed={focused}
									onclick={() => toggle(select_route(route))}
								>
									<span class="size-2.5 rounded-full" style:background={route_color(routes, route)}
									></span>
									{route_label(route)}
								</Button>
								<Inline align="center" gap="xs">
									{#if route.eta_minutes !== null && route.status !== 'planned'}
										<Badge variant="info">
											{t('app.live.overlay_eta', { minutes: route.eta_minutes })}
										</Badge>
									{/if}
									<StateBadge
										{ctx}
										state={route.status}
										label={t(`models.routes.fields.status.${route.status}`)}
									/>
									<Button
										variant="ghost"
										size="icon"
										aria-label={t('board.open')}
										onclick={() => open_record('routes', route.id)}
									>
										<Icon name="lucide:external-link" class="size-3.5" />
									</Button>
								</Inline>
							</Cluster>
							<Cluster align="center" justify="between" gap="xs" class="text-meta">
								<span>{route.vehicle_id?.registration_no} · {route.route_number}</span>
								{#if own.length > 0}
									<span class="tabular-nums">
										{t('board.stops_progress', {
											done: own.filter((stop) => stop.status === 'delivered').length,
											total: own.length
										})}
									</span>
								{/if}
							</Cluster>
							{#each own as stop (stop.id)}
								{@const stopFocused = selection?.id === stop.id}
								<Cluster
									align="center"
									justify="between"
									gap="xs"
									class={['rounded-control', stopFocused && SELECTED]}
									{@attach stopFocused ? reveal : undefined}
								>
									<Button
										variant="ghost"
										aria-pressed={stopFocused}
										onclick={() => toggle(select_stop(stop, route))}
									>
										{stop.stop_sequence}. {stop.consignee_name}
									</Button>
									<Inline align="center" gap="xs">
										{#if stop.pod_verification_status !== 'pending'}
											<Badge
												variant={stop.pod_verification_status === 'verified'
													? 'success'
													: 'warning'}
											>
												{t(
													`models.deliveries.fields.pod_verification_status.${stop.pod_verification_status}`
												)}
											</Badge>
										{:else}
											<StateBadge
												{ctx}
												state={stop.status}
												label={t(`models.deliveries.fields.status.${stop.status}`)}
											/>
										{/if}
										<Button
											variant="ghost"
											size="icon"
											aria-label={t('board.open')}
											onclick={() => open_record('deliveries', stop.id)}
										>
											<Icon name="lucide:external-link" class="size-3.5" />
										</Button>
									</Inline>
								</Cluster>
							{/each}
						</Stack>
					</Surface>
				{/each}
			</Stack>
		</Scroll>
	{/if}
{/snippet}

{#snippet deliveriesTab()}
	<Table
		{ctx}
		of="deliveries"
		key="board-deliveries"
		initial_filter={{ status: { in: ['pending', 'en_route', 'arrived', 'partial', 'failed'] } }}
		order_by={{ created_at: 'desc' }}
		on_open={({ id }) => {
			const stop = stops.find((candidate) => candidate.id === id);
			// only an open route's stops are on the map
			if (stop === undefined) open_record('deliveries', id);
			else
				toggle(
					select_stop(
						stop,
						routes.find((route) => route.id === stop.route_id?.id)
					)
				);
		}}
		row_class={rowClass}
		actions={[
			{ label: t('board.open'), run: ({ id }) => open_record('deliveries', id) },
			...(mayRequeue
				? [
						{
							label: t('board.requeue_stop'),
							run: ({ id }: { readonly id: Id<'deliveries'> }) => requeue(id)
						}
					]
				: [])
		]}
		toolbar={{ title: false }}
		columns={[
			'consignee_name',
			'status',
			'pod_verification_status',
			'do_reference',
			'route_id',
			'pod_captured_at'
		]}
	/>
{/snippet}

{#snippet alertsTab()}
	<Table
		{ctx}
		of="fleet_alerts"
		key="board-alerts"
		initial_filter={{ status: { in: ['open', 'acknowledged'] } }}
		order_by={{ recorded_at: 'desc' }}
		on_open={({ id }) => {
			const alert = alerts.find((candidate) => candidate.id === id);
			if (alert === undefined) open_record('fleet_alerts', id);
			else toggle(select_alert(alert));
		}}
		row_class={rowClass}
		actions={[
			{ label: t('board.open'), run: (alert) => open_record('fleet_alerts', alert.id) },
			...(mayResolve
				? [
						{
							label: t('board.acknowledge'),
							run: (alert: { readonly id: Id<'fleet_alerts'>; readonly revision: number }) =>
								ctx.update.fleet_alerts([{ target: alert, set: { status: 'acknowledged' } }])
						},
						{
							label: t('board.resolve'),
							run: (alert: { readonly id: Id<'fleet_alerts'>; readonly revision: number }) =>
								ctx.update.fleet_alerts([{ target: alert, set: { status: 'resolved' } }])
						},
						{
							label: t('board.requeue_stop'),
							run: (alert: { readonly delivery_id: Id<'deliveries'> | null }) =>
								requeue(alert.delivery_id)
						}
					]
				: [])
		]}
		toolbar={{ title: false, new: mayReport ? () => (reporting = true) : false }}
		columns={['severity', 'summary', 'status', 'alert_type', 'vehicle_id', 'recorded_at']}
	/>
{/snippet}

<Tabs
	landmark="live"
	bind:value={tab}
	tabs={[
		{
			name: 'routes',
			title: t('board.tab_routes'),
			icon: 'lucide:route',
			count: routes.length,
			body: routesTab
		},
		{
			name: 'deliveries',
			title: t('board.tab_deliveries'),
			icon: 'lucide:package-check',
			body: deliveriesTab
		},
		{
			name: 'alerts',
			title: t('board.tab_alerts'),
			icon: 'lucide:siren',
			count: alertCount,
			body: alertsTab
		}
	]}
/>

<Sheet open={reporting} on_open_change={(open) => (reporting = open)}>
	{#if reporting}
		<RecordShell
			{ctx}
			of="fleet_alerts"
			mode="create"
			values={{ recorded_at: ctx.clock('minute').now }}
			on_done={() => (reporting = false)}
		/>
	{/if}
</Sheet>
