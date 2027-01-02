<script lang="ts">
	import type { Id, Instant } from '@norbital-ai/fuselage';
	import type { AppPageContext, PageContext } from '@norbital-ai/fuselage/page';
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
		Tabs
	} from '@norbital-ai/ui';
	import { Cluster, Inline, Scroll, Stack } from '@norbital-ai/ui/layout';
	import { SvelteSet } from 'svelte/reactivity';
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
	} from '../../lib/board.ts';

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
		ctx: AppPageContext<'operations', 'board'>;
		routes: readonly BoardRoute[];
		stops: readonly BoardStop[];
		alerts: readonly BoardAlert[];
		alertCount: number;
		on_plan?: () => void;
		tab: string;
		selection: BoardSelection | null;
	} = $props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const opsCtx = $derived(ctx.for('fleet_operations', 'fleet_configuration'));
	let reportingAt = $state<Instant | null>(null);
	const expandedRoutes = new SvelteSet<string>();

	function toggleExpanded(routeId: string): void {
		if (expandedRoutes.has(routeId)) expandedRoutes.delete(routeId);
		else expandedRoutes.add(routeId);
	}

	const SELECTED = 'ring-2 ring-inset ring-brand';
	const toggle = (next: BoardSelection) => {
		selection = selection?.id === next.id ? null : next;
	};
	const rowClass = (row: { readonly id: string }) =>
		selection?.id === row.id ? 'bg-accent' : undefined;
	const reveal = (element: Element) => element.scrollIntoView({ block: 'nearest' });

	function openReportSheet(): void {
		reportingAt = ctx.clock('minute').now;
	}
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
					{@const isExpanded =
						expandedRoutes.has(route.id) ||
						(selection?.model === 'deliveries' && selection.route_id === route.id)}
					<Surface padding="sm" class={focused ? SELECTED : undefined}>
						<Stack gap="xs" {@attach focused ? reveal : undefined}>
							<Inline align="center" justify="between" gap="xs">
								<Button
									variant="ghost"
									class="min-w-0 flex-1 justify-start"
									aria-pressed={focused}
									onclick={() => toggle(select_route(route))}
								>
									<span
										class="size-2.5 shrink-0 rounded-full"
										style:background={route_color(routes, route)}
									></span>
									<span class="min-w-0 truncate">{route_label(route)}</span>
								</Button>
								<Inline align="center" gap="xs" class="shrink-0">
									<StateBadge
										{ctx}
										state={route.status}
										label={t(`models.routes.fields.status.${route.status}`)}
									/>
									<Button
										variant="ghost"
										size="icon"
										aria-label={t('board.open')}
										onclick={() => ctx.open('routes', route.id)}
									>
										<Icon name="lucide:external-link" class="size-3.5" />
									</Button>
								</Inline>
							</Inline>
							<Cluster align="center" justify="between" gap="xs" class="text-meta">
								<Cluster align="center" gap="xs" class="min-w-0">
									<span class="min-w-0 truncate">
										{route.vehicle_id?.registration_no} · {route.route_number}
									</span>
									{#if route.eta_minutes !== null && route.status !== 'planned'}
										<Badge variant="info" class="tabular-nums">
											{t('app.live.overlay_eta', { minutes: route.eta_minutes })}
										</Badge>
									{/if}
								</Cluster>
								{#if own.length > 0}
									<Button
										variant="ghost"
										aria-expanded={isExpanded}
										onclick={() => toggleExpanded(route.id)}
									>
										<Icon
											name={isExpanded ? 'lucide:chevron-down' : 'lucide:chevron-right'}
											class="size-3.5 shrink-0"
										/>
										<span class="tabular-nums">
											{t('board.stops_progress', {
												done: own.filter((stop) => stop.status === 'delivered').length,
												total: own.length
											})}
										</span>
									</Button>
								{/if}
							</Cluster>
							{#if isExpanded}
								{#each own as stop (stop.id)}
									{@const stopFocused = selection?.id === stop.id}
									<Stack
										gap="xs"
										class={['rounded-control py-0.5', stopFocused && SELECTED]}
										{@attach stopFocused ? reveal : undefined}
									>
										<Inline align="center" justify="between" gap="xs">
											<Button
												variant="ghost"
												class="min-w-0 flex-1 justify-start"
												aria-pressed={stopFocused}
												onclick={() => toggle(select_stop(stop, route))}
											>
												<span class="min-w-0 truncate tabular-nums">
													{stop.stop_sequence}. {stop.consignee_name}
												</span>
											</Button>
											<Button
												variant="ghost"
												size="icon"
												class="shrink-0"
												aria-label={t('board.open')}
												onclick={() => ctx.open('deliveries', stop.id)}
											>
												<Icon name="lucide:external-link" class="size-3.5" />
											</Button>
										</Inline>
										<Cluster align="center" gap="xs" class="px-2">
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
											{#if stop.eta_minutes != null && !['delivered', 'failed'].includes(stop.status)}
												<Badge variant="outline" class="tabular-nums">
													{t('app.live.overlay_eta', { minutes: stop.eta_minutes })}
												</Badge>
											{/if}
										</Cluster>
									</Stack>
								{/each}
							{/if}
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
			if (stop === undefined) ctx.open('deliveries', id);
			else
				toggle(
					select_stop(
						stop,
						routes.find((route) => route.id === stop.route_id?.id)
					)
				);
		}}
		row_class={rowClass}
		actions={[{ label: t('board.open'), run: ({ id }) => ctx.open('deliveries', id) }]}
		toolbar={{ title: false }}
		columns={[
			'consignee_name',
			'status',
			'eta_minutes',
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
			if (alert === undefined) ctx.open('fleet_alerts', id);
			else toggle(select_alert(alert));
		}}
		row_class={rowClass}
		actions={[
			{ label: t('board.open'), run: (alert) => ctx.open('fleet_alerts', alert.id) },
			...(opsCtx !== null
				? [
						{
							label: t('board.acknowledge'),
							run: (alert: { readonly id: Id<'fleet_alerts'>; readonly revision: number }) =>
								opsCtx.update.fleet_alerts([{ target: alert, set: { status: 'acknowledged' } }])
						},
						{
							label: t('board.resolve'),
							run: (alert: { readonly id: Id<'fleet_alerts'>; readonly revision: number }) =>
								opsCtx.update.fleet_alerts([{ target: alert, set: { status: 'resolved' } }])
						}
					]
				: [])
		]}
		toolbar={{ title: false, new: opsCtx !== null ? openReportSheet : false }}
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

<Sheet open={reportingAt !== null} on_open_change={(open) => !open && (reportingAt = null)}>
	{#if reportingAt !== null && opsCtx !== null}
		<RecordShell
			ctx={opsCtx}
			of="fleet_alerts"
			mode="create"
			values={{ recorded_at: reportingAt }}
			on_done={() => (reportingAt = null)}
		/>
	{/if}
</Sheet>
