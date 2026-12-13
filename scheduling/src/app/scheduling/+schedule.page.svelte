<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { Id, ListRow, Row } from '@norbital-ai/fuselage';
	import { untrack } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import {
		Popover,
		Alert,
		Badge,
		Board,
		Button,
		EmptyState,
		FieldControl,
		Icon,
		Map,
		StateBadge,
		Table,
		Tabs,
		TimeInput,
		open_record,
		type MapPin,
		type MapRoute
	} from '@norbital-ai/ui';
	import { AppShell, Cluster, Split, Stack } from '@norbital-ai/ui/layout';
	import { DateTime } from 'effect';
	import Countdown from '../../lib/Countdown.svelte';
	import { epochMs, formatInstant, toInstant } from '../../lib/format.js';
	import { onRow, onSelection, type RowAct } from '../../lib/row-actions.js';

	let { ctx }: { ctx: PageContext } = $props();
	const uid = $props.id();
	const t = (...args: Parameters<PageContext['t']>) => ctx.t(...args);
	const zone = $derived(ctx.tz);
	const dayClock = $derived(ctx.clock('day'));
	const minuteClock = $derived(ctx.clock('minute'));
	const canUpdate = $derived(ctx.catalog?.appointments?.update !== undefined);
	const canCreateBooking = $derived(ctx.catalog?.bookings?.create !== undefined);

	type Appointment = Row<'appointments'>;
	const word = (
		key:
			| `status.${Appointment['status']}`
			| `shift_check.${Appointment['shift_check']}`
			| `attention.${Appointment['attention']}`
	) => ctx.t(`models.appointments.fields.${key}`);
	const clockTime = (iso: string) =>
		formatInstant(iso, zone, { hour: 'numeric', minute: '2-digit' }, ctx.locale);

	// ── What dispatch does to the selected appointments ──
	const recommend = $derived<RowAct<'appointments'>>({
		icon: 'lucide:sparkles',
		name: t('app.schedule.auto_reassign'),
		description: t('app.schedule.auto_reassign_description'),
		run: (targets) => ctx.run('appointments_recommend', { targets })
	});
	const accept = $derived<RowAct<'appointments'>>({
		icon: 'lucide:check',
		name: t('app.schedule.accept_proposal'),
		description: t('app.schedule.accept_proposal_description'),
		run: (targets) => ctx.run('appointments_accept_proposal', { targets })
	});
	const unavailable = $derived<RowAct<'appointments'>>({
		icon: 'lucide:user-x',
		name: t('app.recovery.report_absence'),
		description: t('app.recovery.report_absence_description'),
		run: (targets) => ctx.run('appointments_report_unavailable', { targets })
	});
	const cancel = $derived<RowAct<'appointments'>>({
		icon: 'lucide:x-circle',
		name: t('app.schedule.cancel_appointment'),
		description: t('app.schedule.cancel_appointment_description'),
		confirm: t('app.schedule.cancel_appointment_confirm'),
		run: (targets) => ctx.run('appointments_cancel', { targets })
	});
	const confirmShift = $derived<RowAct<'appointments'>>({
		icon: 'lucide:check-circle-2',
		name: t('app.schedule.mark_shift_confirmed'),
		description: t('app.schedule.mark_shift_confirmed_description'),
		run: (targets) => ctx.run('appointments_mark_shift_confirmed', { targets })
	});
	const recovery = $derived(canUpdate ? [recommend, accept, unavailable, cancel] : []);
	const shiftRecovery = $derived(canUpdate ? [confirmShift, unavailable] : []);

	// ── Schedule: one day by provider, or as a list ──
	let dayOverride = $state<string | null>(null);
	const day = $derived(dayOverride ?? dayClock.today);
	const span = $derived.by(() => {
		const start = DateTime.makeZonedUnsafe(day, { timeZone: zone, adjustForTimeZone: true });
		return { start: toInstant(start), end: toInstant(DateTime.add(start, { days: 1 })) };
	});
	const where = $derived({ slot: { overlaps: span }, status: { ne: 'cancelled' as const } });

	const providers = $derived(
		ctx.query({
			providers: {
				where: { status: { eq: 'active' } },
				fields: ['name', 'skills'],
				order_by: { name: 'asc' }
			}
		})
	);
	const lanes = $derived.by(() => {
		const rows = providers.current?.providers.rows ?? [];
		const names = new globalThis.Map<string, number>();
		for (const { name } of rows) names.set(name, (names.get(name) ?? 0) + 1);
		return [
			{ value: null, label: t('app.schedule.unassigned') },
			...rows.map(({ id, name, skills }) => ({
				value: id,
				label:
					names.get(name) === 1 ? name : [name, ...skills.slice(0, 2), id.slice(-6)].join(' · ')
			}))
		];
	});

	// the bookings the cards shown so far stand for: each card adds its own as it is shown
	const shownBookings = new SvelteSet<Id<'bookings'>>();
	const shown = (row: ListRow<'appointments'>) => () =>
		untrack(() => {
			shownBookings.add(row.booking);
		});
	const bookings = $derived(
		shownBookings.size === 0
			? null
			: ctx.query({
					bookings: {
						where: { id: { in: [...shownBookings] } },
						fields: [],
						limit: shownBookings.size,
						customer: { fields: ['name'] },
						service: { fields: ['name'] }
					}
				})
	);
	const forWhom = $derived(
		new globalThis.Map(
			(bookings?.current?.bookings.rows ?? []).map((b) => [
				b.id,
				`${b.customer?.name ?? '—'} · ${b.service?.name ?? '—'}`
			])
		)
	);

	// ── Live map: the appointments under way or starting soon, beside their providers on the map ──
	const soon = $derived(
		toInstant(DateTime.add(DateTime.makeUnsafe(minuteClock.now), { hours: 4 }))
	);
	const underWay = $derived({
		or: [
			{ status: { eq: 'in_progress' as const } },
			{
				status: { eq: 'scheduled' as const },
				slot: { overlaps: { start: minuteClock.now, end: soon } }
			}
		]
	});
	const live = $derived(
		ctx.query({
			appointments: {
				where: underWay,
				fields: ['number', 'slot', 'status', 'address', 'location', 'attention'],
				limit: 500,
				provider: { fields: ['name', 'last_location'] },
				booking: { fields: [], customer: { fields: ['name'] } }
			}
		})
	);

	/** What the list and the map both show: one appointment, one provider's, or everything (`null`). */
	type Focus =
		| { readonly kind: 'appointment'; readonly id: Id<'appointments'> }
		| { readonly kind: 'provider'; readonly id: Id<'providers'> };
	let focus = $state<Focus | null>(null);
	const toggle = (next: Focus) => {
		focus = focus?.kind === next.kind && focus.id === next.id ? null : next;
	};
	const focusedOn = (id: Id<'appointments'>, provider: Id<'providers'> | null) =>
		focus !== null && focus.id === (focus.kind === 'appointment' ? id : provider);

	const stops = $derived(
		(live.current?.appointments.rows ?? [])
			.filter((a) => focus === null || focusedOn(a.id, a.provider?.id ?? null))
			.sort((a, b) => epochMs(a.slot.start) - epochMs(b.slot.start))
	);
	const onMap = $derived([...new Set(stops.flatMap((a) => a.provider?.id ?? []))]);
	const positions = $derived({
		status: { eq: 'active' as const },
		last_location: { is_null: false as const },
		...(focus === null || onMap.length === 0 ? {} : { id: { in: onMap } })
	});
	const pins = $derived(
		stops.flatMap((a): MapPin[] =>
			a.location === null
				? []
				: [
						{
							id: a.id,
							lat: a.location.lat,
							lng: a.location.lng,
							label: `${a.number} · ${a.booking?.customer?.name ?? a.address}`,
							badge: clockTime(a.slot.start),
							color:
								a.attention !== 'none'
									? 'var(--warning)'
									: a.status === 'in_progress'
										? 'var(--brand)'
										: 'var(--muted-foreground)',
							on_click: () => toggle({ kind: 'appointment', id: a.id })
						}
					]
		)
	);
	// each provider's line: from where they are through their stops in order
	const routes = $derived(
		onMap.flatMap((id): MapRoute[] => {
			const theirs = stops.filter((a) => a.provider?.id === id);
			const points = [
				theirs[0]?.provider?.last_location ?? null,
				...theirs.map((a) => a.location)
			].filter((point) => point !== null);
			return points.length < 2 ? [] : [{ id, points }];
		})
	);
	const openProvider = (id: string) => {
		const under = onMap.find((provider) => provider === id);
		if (under === undefined) open_record('providers', id);
		else toggle({ kind: 'provider', id: under });
	};

	// ── What dispatch has to settle ──
	const attention = { status: { eq: 'scheduled' as const }, attention: { ne: 'none' as const } };
	const unanswered = {
		status: { eq: 'scheduled' as const },
		shift_check: { eq: 'asked' as const }
	};
	const attentionRead = ctx.query({
		appointments: { where: attention, aggregate: { count: true } }
	});
	const unansweredRead = ctx.query({
		appointments: { where: unanswered, aggregate: { count: true } }
	});
	const counted = (count: number | undefined) =>
		count === undefined || count === 0 ? {} : { count };
</script>

{#snippet dayAndNew()}
	<FieldControl
		id={`${uid}-day`}
		label={t('app.schedule.date')}
		dense
		{@attach ctx.ui.landmarks?.anchor('day')}
	>
		<TimeInput
			id={`${uid}-day`}
			{ctx}
			value={day}
			on_change={(next: string | null) => (dayOverride = next ?? dayClock.today)}
		/>
	</FieldControl>
	{#if canCreateBooking}
		<Button
			variant="brand"
			onclick={() => open_record('bookings', 'new')}
			{@attach ctx.ui.landmarks?.anchor('new_booking')}
		>
			<Icon name="lucide:plus" />
			{t('app.schedule.new_booking')}
		</Button>
	{/if}
{/snippet}

{#snippet card({ row }: { row: ListRow<'appointments'> })}
	<Stack gap="xs" {@attach shown(row)}>
		<p class="text-sm font-medium tabular-nums">
			{clockTime(row.slot.start)} – {row.slot.end === null ? '—' : clockTime(row.slot.end)}
		</p>
		<p class="line-clamp-1 text-sm">{forWhom.get(row.booking) ?? '—'}</p>
		<p class="line-clamp-1 text-meta">{row.address}</p>
		<Cluster gap="xs">
			{#if row.status !== 'scheduled'}
				<StateBadge {ctx} state={row.status} label={word(`status.${row.status}`)} />
			{:else if row.shift_check !== undefined && row.shift_check !== 'not_due'}
				<Badge variant="outline">{word(`shift_check.${row.shift_check}`)}</Badge>
			{/if}
			{#if row.attention !== undefined && row.attention !== 'none'}
				<Badge variant="warning">{word(`attention.${row.attention}`)}</Badge>
			{/if}
			{#if row.status === 'scheduled' && row.eta_minutes != null}
				<Badge variant="outline">{t('component.eta', { minutes: row.eta_minutes })}</Badge>
			{/if}
		</Cluster>
	</Stack>
{/snippet}

{#snippet byProvider()}
	{#if providers.error || bookings?.error}
		<Alert.Root variant="destructive">
			<Alert.Title>{(providers.error ?? bookings?.error)?.message}</Alert.Title>
		</Alert.Root>
	{:else}
		<Board
			{ctx}
			landmark="board"
			of="appointments"
			key="by-provider"
			by="provider"
			{lanes}
			{where}
			{card}
			order_by={{ number: 'asc' }}
			toolbar={{
				title: t('app.schedule.by_provider'),
				new: false,
				trailing: dayAndNew,
				actions: onSelection(recovery)
			}}
		/>
	{/if}
{/snippet}

{#snippet list()}
	<Table
		{ctx}
		of="appointments"
		key="list"
		{where}
		order_by={{ number: 'asc' }}
		toolbar={{
			title: t('app.schedule.list'),
			new: false,
			trailing: dayAndNew,
			actions: onSelection(recovery)
		}}
		columns={['number', 'slot', 'provider', 'address', 'status', 'shift_check', 'eta_minutes']}
		actions={onRow(recovery)}
	/>
{/snippet}

{#snippet showAll()}
	<span class="inline-flex size-8 shrink-0 pointer-coarse:size-11" aria-live="polite">
		{#if live.error}
			<Popover.Root>
				<Popover.Trigger
					class="inline-flex size-full items-center justify-center rounded-sm hover:bg-accent text-destructive"
					aria-label={live.error?.message ?? t('app.schedule.live_map')}
					title={live.error?.message ?? t('app.schedule.live_map')}
				>
					<Icon name="lucide:triangle-alert" class="size-4" />
				</Popover.Trigger>
				<Popover.Content align="end" max_width={384} class="wrap-anywhere text-sm">
					{live.error?.message}
				</Popover.Content>
			</Popover.Root>
		{/if}
	</span>
	{#if focus !== null}
		<Button variant="outline" onclick={() => (focus = null)}>
			<Icon name="lucide:x" />
			{t('app.schedule.show_all')}
		</Button>
	{/if}
{/snippet}

{#snippet quiet()}
	<EmptyState variant="inset" title={t('app.schedule.nothing_under_way')} />
{/snippet}

{#snippet liveList()}
	<Table
		{ctx}
		empty={quiet}
		of="appointments"
		key="live"
		toolbar={{ title: t('app.schedule.under_way'), new: false, select: false }}
		where={underWay}
		order_by={{ number: 'asc' }}
		columns={['number', 'provider', 'slot', 'status', 'eta_minutes', 'attention']}
		row_class={(row) =>
			focusedOn(row.id, row.provider) ? 'bg-accent/40 [&>td]:bg-accent' : undefined}
		on_open={(row) => toggle({ kind: 'appointment', id: row.id })}
		actions={[{ label: t('app.schedule.open'), run: (row) => open_record('appointments', row.id) }]}
	/>
{/snippet}

{#snippet liveMap()}
	<Stack size="fill" gap="sm">
		<Map
			{ctx}
			of="providers"
			at="last_location"
			label="name"
			labels="always"
			plan={false}
			lasso={false}
			draggable={false}
			{routes}
			{pins}
			on_open={openProvider}
			where={positions}
			toolbar={{ title: t('app.schedule.provider_positions'), new: false, trailing: showAll }}
		/>
	</Stack>
{/snippet}

{#snippet liveView()}
	<Split
		size="fill"
		ratio="half"
		collapse="switch"
		start={liveList}
		end={liveMap}
		switch_labels={[t('app.schedule.under_way'), t('app.schedule.provider_positions')]}
	/>
{/snippet}

{#snippet noAttention()}
	<EmptyState variant="inset" title={t('app.schedule.all_clear')} />
{/snippet}
{#snippet noShifts()}
	<EmptyState variant="inset" title={t('app.schedule.no_open_shift_checks')} />
{/snippet}

{#snippet timerCell({ row }: { row: ListRow<'appointments'> })}
	<Stack gap="xs">
		<span>
			{formatInstant(
				row.slot.start,
				zone,
				{ day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' },
				ctx.locale
			)}
		</span>
		<Countdown {ctx} start={row.slot.start} />
	</Stack>
{/snippet}

{#snippet attentionList()}
	<Table
		{ctx}
		empty={noAttention}
		of="appointments"
		key="attention"
		toolbar={{
			title: t('app.schedule.needs_attention'),
			new: false,
			actions: onSelection(recovery)
		}}
		where={attention}
		order_by={{ number: 'asc' }}
		columns={[
			'number',
			'attention',
			'provider',
			'proposed_provider',
			{ field: 'slot', label: t('models.appointments.fields.slot'), cell: timerCell }
		]}
		actions={onRow(recovery)}
	/>
{/snippet}

{#snippet shiftList()}
	<Table
		{ctx}
		empty={noShifts}
		of="appointments"
		key="shifts"
		toolbar={{
			title: t('app.schedule.open_shift_checks'),
			new: false,
			actions: onSelection(shiftRecovery)
		}}
		where={unanswered}
		order_by={{ number: 'asc' }}
		columns={[
			'number',
			{ field: 'slot', label: t('models.appointments.fields.slot'), cell: timerCell },
			'provider',
			'shift_asked_at'
		]}
		actions={onRow(shiftRecovery)}
	/>
{/snippet}

<AppShell
	icon="lucide:kanban"
	title={t('app.schedule.board_title')}
	description={t('app.schedule.board_description')}
	variant="full"
>
	<Tabs
		landmark="views"
		tabs={[
			{
				name: 'by_provider',
				title: t('app.schedule.by_provider'),
				icon: 'lucide:kanban',
				body: byProvider
			},
			{ name: 'list', title: t('app.schedule.list'), icon: 'lucide:list', body: list },
			{
				name: 'live',
				title: t('app.schedule.live_map'),
				icon: 'lucide:map-pinned',
				body: liveView
			},
			{
				name: 'attention',
				title: t('app.schedule.needs_attention'),
				icon: 'lucide:siren',
				body: attentionList,
				...counted(attentionRead.current?.appointments.count)
			},
			{
				name: 'shifts',
				title: t('app.schedule.open_shift_checks'),
				icon: 'lucide:user-check',
				body: shiftList,
				...counted(unansweredRead.current?.appointments.count)
			}
		]}
	/>
</AppShell>
