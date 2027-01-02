<script lang="ts">
	import { Instant, type ListRow } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Button,
		Editor,
		FieldControl,
		format,
		Icon,
		Popover,
		Sheet,
		Spinner,
		SteadyLabel,
		Table,
		Tabs,
		Textarea,
		photon_geocoder,
		toast,
		use_act,
		type Point
	} from '@norbital-ai/ui';
	import { async_action } from '@norbital-ai/ui/effect';
	import { Cluster, Inline, Stack } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import {
		QUEUE,
		route_color,
		select_route,
		select_stop,
		type BoardRoute,
		type BoardSelection,
		type BoardStop
	} from '../../lib/board.ts';
	import { readStopLines, type PastedLine } from '../../service/planner/+service.ts';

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
		ctx: PageContext<'fleet_operations' | 'fleet_configuration'>;
		routes: readonly BoardRoute[];
		stops: readonly BoardStop[];
		queue: readonly BoardStop[];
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

	let departure = $state<Instant | null>(null);
	const planning = use_act(ctx);
	const dispatching = use_act(ctx);
	let tab = $state('queue');
	const replannable = $derived(
		drafts.some((route) => stops.some((stop) => stop.route_id?.id === route.id))
	);

	function plan(replan_planned: boolean): void {
		planning.run(
			ctx.run('plan_routes', {
				replan_planned,
				...(departure === null ? {} : { departure })
			}),
			{
				then: (answer) => {
					const summary = t('board.plan_summary', {
						routes: answer.routes,
						stops: answer.stops,
						min: answer.shortest_minutes,
						max: answer.longest_minutes
					});
					const left =
						answer.stops_left > 0
							? ` ${t(answer.stops_left === 1 ? 'board.plan_left_one' : 'board.plan_left', { count: answer.stops_left })}`
							: '';
					toast.success(`${summary}${left}`);
					tab = 'drafts';
				}
			}
		);
	}

	const dispatch = (targets: readonly BoardRoute[]) =>
		ctx.update.routes(
			targets.map(({ id, revision }) => ({
				target: { id, revision },
				set: { status: 'dispatched' as const }
			}))
		);

	type Paste =
		| { readonly status: 'idle' }
		| { readonly status: 'locating'; readonly done: number; readonly total: number }
		| { readonly status: 'unplaced'; readonly count: number };
	let pasting = $state(false);
	let text = $state('');
	let paste = $state<Paste>({ status: 'idle' });
	const lines = $derived(readStopLines(text));
	const adding = use_act(ctx);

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

	const locating = async_action((pasted: readonly PastedLine[]) =>
		Effect.gen(function* () {
			let done = 0;
			paste = { status: 'locating', done, total: pasted.length };
			const placed = yield* Effect.forEach(
				pasted,
				({ line, stop }) =>
					Effect.gen(function* () {
						const location =
							stop === null ? null : (stop.location ?? (yield* locate(stop.address)));
						paste = { status: 'locating', done: ++done, total: pasted.length };
						return { line, stop, location };
					}),
				{ concurrency: 4 }
			);

			const unplaced = placed.filter(({ location }) => location === null);
			const created = placed.flatMap(({ stop, location }) =>
				stop === null || location === null ? [] : [{ ...stop, location }]
			);
			if (created.length === 0) {
				paste =
					unplaced.length === 0
						? { status: 'idle' }
						: { status: 'unplaced', count: unplaced.length };
				return;
			}
			adding.run(ctx.create.deliveries(created), {
				then: (outcome) => {
					const added = outcome.kind === 'pending_approval' ? 0 : created.length;
					if (added > 0) {
						toast.success(
							t(added === 1 ? 'board.stops_added_one' : 'board.stops_added', { count: added })
						);
						text = unplaced.map(({ line }) => line).join('\n');
					}
					paste =
						unplaced.length === 0
							? { status: 'idle' }
							: { status: 'unplaced', count: unplaced.length };
					if (added > 0 && unplaced.length === 0) {
						pasting = false;
					}
				},
				catch: () => {
					text = pasted.map(({ line }) => line).join('\n');
					paste = { status: 'idle' };
				}
			});
		})
	);

	function closePaste(): void {
		locating.cancel();
		pasting = false;
		paste = { status: 'idle' };
	}

	function submitPasted(pasted: readonly PastedLine[]): void {
		locating.run(pasted);
	}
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
			if (stop === undefined) ctx.open('deliveries', id);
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

{#snippet draftTitle({ row }: { row: ListRow<'routes'> })}
	{@const route = drafts.find((draft) => draft.id === row.id)}
	<Inline align="center" gap="xs">
		{#if route !== undefined}
			<span class="size-2.5 shrink-0 rounded-full" style:background={route_color(routes, route)}
			></span>
		{/if}
		<span class="min-w-0 truncate">{row.title}</span>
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
			if (route === undefined) ctx.open('routes', draft.id);
			else toggle(select_route(route));
		}}
		row_class={rowClass}
		actions={[
			{ label: t('board.open'), run: (draft) => ctx.open('routes', draft.id) },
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
					saved: t(drafts.length === 1 ? 'board.dispatched_one' : 'board.dispatched', {
						count: drafts.length
					}),
					then: on_dispatched
				})}
		>
			<Icon name="lucide:send" class="size-3.5" />
			{t('board.dispatch_all')}
		</Button>
	{/if}
{/snippet}

{#snippet pasteFooter()}
	<Cluster align="center" justify="between" gap="sm" class="w-full">
		<span class="min-w-0 text-meta tabular-nums" role="status">
			{#if paste.status === 'locating'}
				{t('board.paste_locating', { done: paste.done, total: paste.total })}
			{:else if paste.status === 'unplaced'}
				{t(paste.count === 1 ? 'board.paste_unplaced_one' : 'board.paste_unplaced', {
					count: paste.count
				})}
			{/if}
		</span>
		<Button
			class="tabular-nums"
			disabled={lines.length === 0 || locating.phase.status === 'running' || adding.pending}
			onclick={() => submitPasted(lines)}
		>
			{t(lines.length === 1 ? 'board.paste_add_one' : 'board.paste_add', { count: lines.length })}
		</Button>
	</Cluster>
{/snippet}

<Stack size="fill" gap="sm">
	<Cluster align="center" justify="between" gap="xs" {@attach ctx.ui.landmarks?.anchor('plan')}>
		<Popover.Root>
			<Popover.Trigger>
				{#snippet child({ props })}
					<Button {...props} variant="outline" class="max-w-full">
						<Icon name="lucide:clock" class="size-3.5 shrink-0" />
						<span class="truncate">
							{departure === null
								? t('board.depart_now')
								: format({ kind: 'instant' }, departure, {
										locale: ctx.locale,
										zone: ctx.tz
									}) || String(departure)}
						</span>
					</Button>
				{/snippet}
			</Popover.Trigger>
			<Popover.Content align="start" max_width={340}>
				<Stack gap="sm">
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
							on_change={(next) =>
								(departure = typeof next === 'string' ? Instant.unsafe(next) : null)}
						/>
					</FieldControl>
					{#if departure !== null}
						<Cluster justify="end">
							<Button variant="ghost" onclick={() => (departure = null)}>
								{t('board.departure_clear')}
							</Button>
						</Cluster>
					{/if}
				</Stack>
			</Popover.Content>
		</Popover.Root>
		<Cluster align="center" gap="xs">
			<Button
				variant="brand"
				class="tabular-nums"
				disabled={queued === 0 || planning.pending}
				onclick={() => plan(false)}
			>
				{#if planning.pending}
					<Spinner class="size-4 shrink-0" />
				{:else}
					<Icon name="lucide:wand-sparkles" class="size-4 shrink-0" />
				{/if}
				<SteadyLabel
					text={t('board.plan_queue', { count: queued })}
					other={t('board.plan_queue', { count: Math.max(queued, 99) })}
				/>
			</Button>
			{#if replannable}
				<Button variant="outline" disabled={planning.pending} onclick={() => plan(true)}>
					{t('board.replan')}
				</Button>
			{/if}
		</Cluster>
	</Cluster>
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

<Sheet
	open={pasting}
	on_open_change={(open) => !open && closePaste()}
	title={t('board.paste')}
	footer={pasteFooter}
>
	<Stack gap="md">
		<FieldControl id={`${uid}-paste`} label={t('board.paste_label')} help={t('board.paste_help')}>
			<Textarea
				id={`${uid}-paste`}
				rows={6}
				placeholder={t('board.paste_example')}
				value={text}
				disabled={locating.phase.status === 'running' || adding.pending}
				oninput={(event) => (text = event.currentTarget.value)}
			/>
		</FieldControl>
	</Stack>
</Sheet>
