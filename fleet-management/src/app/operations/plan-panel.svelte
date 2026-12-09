<script lang="ts">
	import { Instant } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Button,
		Editor,
		FieldControl,
		Icon,
		Sheet,
		Spinner,
		Table,
		Tabs,
		Textarea,
		open_record,
		photon_geocoder,
		use_act,
		type Point
	} from '@norbital-ai/ui';
	import { fork } from '@norbital-ai/ui/effect';
	import { Cluster, Inline, Stack } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import {
		QUEUE,
		route_color,
		select_route,
		select_stop,
		type BoardRoute,
		type BoardSelection,
		type BoardStop,
		type QueuedStop
	} from './board.js';
	import { readStopLines, type PastedLine } from './bulk-stops.js';

	let {
		ctx,
		routes,
		stops,
		queue,
		queued,
		selection = $bindable(),
		on_add,
		on_dispatched
	}: {
		ctx: PageContext;
		routes: readonly BoardRoute[];
		stops: readonly BoardStop[];
		/** The unrouted queue's first stops, and how many there are in all. */
		queue: readonly QueuedStop[];
		queued: number;
		selection: BoardSelection | null;
		on_add: () => void;
		on_dispatched: () => void;
	} = $props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const uid = $props.id();

	const drafts = $derived(routes.filter((route) => route.status === 'planned'));
	const toggle = (next: BoardSelection) => {
		selection = selection?.id === next.id ? null : next;
	};
	const rowClass = (row: { readonly id: string }) =>
		selection?.id === row.id ? 'bg-accent' : undefined;

	// planning
	let departure = $state<Instant | null>(null);
	const planning = use_act(ctx);
	const dispatching = use_act(ctx);
	let tab = $state('queue');
	let planned = $state<{
		readonly routes: number;
		readonly stops: number;
		readonly stops_left: number;
		readonly shortest_minutes: number;
		readonly longest_minutes: number;
	} | null>(null);
	/** Re-planning takes these drafts' stops back; a draft without any stays as it is. */
	const replannable = $derived(
		drafts.some((route) => stops.some((stop) => stop.route_id === route.id))
	);

	function plan(replan_planned: boolean): void {
		planning.run(
			ctx.run('plan_routes', {
				replan_planned,
				...(departure === null ? {} : { departure })
			}),
			{
				saved: t('board.routes_planned'),
				then: (answer) => {
					planned = answer;
					tab = 'drafts';
				}
			}
		);
	}

	const dispatch = (targets: readonly BoardRoute[]) =>
		ctx.act({
			'routes.update': targets.map(({ id, revision }) => ({
				target: { id, revision },
				set: { status: 'dispatched' as const }
			}))
		});

	// a pasted list of stops
	type Paste =
		| { readonly status: 'idle' }
		| { readonly status: 'locating'; readonly done: number; readonly total: number }
		| { readonly status: 'unplaced'; readonly count: number };
	let pasting = $state(false);
	let text = $state('');
	let paste = $state<Paste>({ status: 'idle' });
	const lines = $derived(readStopLines(text));
	const adding = use_act(ctx);

	/** Where an address is, the workspace's own country first; `null` when the lookup finds nothing. */
	const locate = (address: string): Effect.Effect<Point | null> => {
		const region = ctx.locale.split('-')[1]?.toUpperCase();
		const geocoder = ctx.ui.kinds.geocoder ?? photon_geocoder;
		const found: Effect.Effect<readonly { readonly point: Point }[], unknown> = geocoder.search(
			address,
			region === undefined ? undefined : { region }
		);
		return found.pipe(
			Effect.timeout('10 seconds'),
			Effect.map((hits) => hits[0]?.point ?? null),
			Effect.tapCause((cause) => Effect.logWarning('Address lookup failed', cause)),
			Effect.catch(() => Effect.succeed(null))
		);
	};

	/** Adds every line whose place is known; the rest stay in the box. */
	const addPasted = Effect.fnUntraced(function* (pasted: readonly PastedLine[]) {
		let done = 0;
		paste = { status: 'locating', done, total: pasted.length };
		const placed = yield* Effect.forEach(
			pasted,
			({ line, stop }) =>
				Effect.gen(function* () {
					const location = stop === null ? null : (stop.location ?? (yield* locate(stop.address)));
					paste = { status: 'locating', done: ++done, total: pasted.length };
					return { line, stop, location };
				}),
			{ concurrency: 4 }
		);
		const unplaced = placed.filter(({ location }) => location === null);
		text = unplaced.map(({ line }) => line).join('\n');
		paste =
			unplaced.length === 0 ? { status: 'idle' } : { status: 'unplaced', count: unplaced.length };
		const created = placed.flatMap(({ stop, location }) =>
			stop === null || location === null ? [] : [{ ...stop, location }]
		);
		if (created.length === 0) return;
		adding.run(ctx.act({ 'deliveries.create': created }), {
			saved: t('board.stops_added', { count: created.length }),
			then: () => {
				if (unplaced.length === 0) pasting = false;
			},
			// nothing was written: the whole list stays in the box
			catch: () => {
				text = pasted.map(({ line }) => line).join('\n');
				paste = { status: 'idle' };
			}
		});
	});
</script>

{#snippet queueTab()}
	<Table
		{ctx}
		of="deliveries"
		key="board-queue"
		landmark="stops"
		hidden_where={QUEUE}
		order_by={{ created_at: 'asc' }}
		page_size={100}
		on_open={({ id }) => {
			const stop = queue.find((candidate) => candidate.id === id);
			if (stop === undefined) open_record('deliveries', id);
			else toggle(select_stop(stop, undefined));
		}}
		row_class={rowClass}
		toolbar={{
			title: t('board.queue_title'),
			description: t('board.queue_desc'),
			new: on_add,
			actions: [
				{
					icon: 'lucide:clipboard-paste',
					landmark: 'paste',
					name: t('board.paste'),
					description: t('board.paste_desc'),
					run: () => {
						pasting = true;
					}
				}
			]
		}}
		columns={['consignee_name', 'address', 'ordered_qty', 'do_reference']}
	/>
{/snippet}

{#snippet draftTitle({ row }: { row: { readonly id: string; readonly title: string } })}
	{@const route = drafts.find((draft) => draft.id === row.id)}
	<Inline align="center" gap="xs">
		{#if route !== undefined}
			<span class="size-2.5 shrink-0 rounded-full" style:background={route_color(routes, route)}
			></span>
		{/if}
		<span class="truncate">{row.title}</span>
	</Inline>
{/snippet}

{#snippet draftsTab()}
	<Table
		{ctx}
		of="routes"
		key="board-drafts"
		hidden_where={{ status: { eq: 'planned' } }}
		order_by={{ planned_departure: 'asc' }}
		on_open={(draft) => {
			const route = drafts.find((candidate) => candidate.id === draft.id);
			if (route !== undefined) toggle(select_route(route));
		}}
		row_class={rowClass}
		actions={[
			{ label: t('board.open'), run: (draft) => open_record('routes', draft.id) },
			{
				label: t('board.dispatch'),
				run: (draft) => dispatch(drafts.filter((route) => route.id === draft.id))
			}
		]}
		toolbar={{ title: t('board.drafts_title'), new: false, trailing: dispatchAll }}
		columns={[
			{ field: 'title', cell: draftTitle },
			'planned_departure',
			'eta_minutes',
			'planned_distance_km'
		]}
	/>
{/snippet}

{#snippet dispatchAll()}
	{#if drafts.length > 0}
		<Button
			variant="outline"
			disabled={dispatching.pending}
			onclick={() =>
				dispatching.run(dispatch(drafts), {
					saved: t('board.dispatched', { count: drafts.length }),
					then: on_dispatched
				})}
		>
			<Icon name="lucide:send" class="size-3.5" />
			{t('board.dispatch_all')}
		</Button>
	{/if}
{/snippet}

<Stack size="fill" gap="sm">
	<Cluster align="end" gap="sm" {@attach ctx.ui.landmarks?.anchor('plan')}>
		<FieldControl
			id={`${uid}-departure`}
			label={t('models.routes.fields.planned_departure')}
			help={t('board.departure_help')}
		>
			<Editor
				{ctx}
				id={`${uid}-departure`}
				name="departure"
				kind={{ kind: 'instant' }}
				value={departure}
				on_change={(next) => (departure = typeof next === 'string' ? Instant.unsafe(next) : null)}
			/>
		</FieldControl>
		<Button variant="brand" disabled={queued === 0 || planning.pending} onclick={() => plan(false)}>
			{#if planning.pending}<Spinner />{:else}<Icon name="lucide:wand-sparkles" />{/if}
			{t('board.plan_queue', { count: queued })}
		</Button>
		{#if replannable}
			<Button variant="outline" disabled={planning.pending} onclick={() => plan(true)}>
				{t('board.replan')}
			</Button>
		{/if}
	</Cluster>
	{#if planned !== null}
		<p class="text-meta">
			{t('board.plan_summary', {
				routes: planned.routes,
				stops: planned.stops,
				min: planned.shortest_minutes,
				max: planned.longest_minutes
			})}
			{#if planned.stops_left > 0}
				{t('board.plan_left', { count: planned.stops_left })}
			{/if}
		</p>
	{/if}
	<Tabs
		bind:value={tab}
		tabs={[
			{
				name: 'queue',
				title: t('board.tab_queue'),
				icon: 'lucide:map-pin',
				count: queued,
				body: queueTab
			},
			{
				name: 'drafts',
				title: t('board.tab_drafts'),
				icon: 'lucide:route',
				count: drafts.length,
				body: draftsTab,
				keep_alive: true
			}
		]}
	/>
</Stack>

<Sheet open={pasting} on_open_change={(open) => (pasting = open)} title={t('board.paste')}>
	<Stack gap="md">
		<FieldControl id={`${uid}-paste`} label={t('board.paste_label')} help={t('board.paste_help')}>
			<Textarea
				id={`${uid}-paste`}
				rows={12}
				placeholder={t('board.paste_example')}
				value={text}
				disabled={paste.status === 'locating'}
				oninput={(event) => (text = event.currentTarget.value)}
			/>
		</FieldControl>
		<Cluster align="center" justify="between" gap="sm">
			<span class="text-meta" role="status">
				{#if paste.status === 'locating'}
					{t('board.paste_locating', { done: paste.done, total: paste.total })}
				{:else if paste.status === 'unplaced'}
					{t('board.paste_unplaced', { count: paste.count })}
				{/if}
			</span>
			<Button
				disabled={lines.length === 0 || paste.status === 'locating' || adding.pending}
				onclick={() => fork(addPasted(lines))}
			>
				{t('board.paste_add', { count: lines.length })}
			</Button>
		</Cluster>
	</Stack>
</Sheet>
